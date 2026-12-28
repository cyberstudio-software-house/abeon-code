use serde::Deserialize;
use ts_rs::TS;
use tauri::{AppHandle, State};
use base64::Engine;
use uuid::Uuid;
use crate::domain::Provider;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::db::{projects_repo, actions_repo};
use crate::pty::session_registry::{session_to_bind, SessionPtyRegistry, PTY_ID_ENV};
use crate::pty::output_gate::OutputDelivery;
use crate::validation::validate_session_id;

const OPENCODE_DISCOVERY_GRACE_PERIOD: std::time::Duration = std::time::Duration::from_secs(15);

#[derive(Deserialize, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PtyKind {
    Agent {
        provider: Provider,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        skip_permissions: bool,
        #[serde(default)]
        fresh: bool,
        #[serde(default)]
        initial_prompt: Option<String>,
    },
    Action {
        #[ts(type = "number")]
        action_id: i64,
    },
    Shell,
}

const MAX_EFFORT_LEN: usize = 16;

pub const MAX_INITIAL_PROMPT_BYTES: usize = 100_000;

const MAX_SHELL_COMMAND_BYTES: usize = 131_072;

fn check_shell_command_len(cmd: &str) -> AppResult<()> {
    if cmd.len() >= MAX_SHELL_COMMAND_BYTES {
        return Err(AppError::InvalidInput(format!(
            "agent command exceeds {MAX_SHELL_COMMAND_BYTES} bytes after shell quoting"
        )));
    }
    Ok(())
}

pub(crate) fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn append_initial_prompt(cmd: String, prompt: Option<&str>) -> String {
    match prompt {
        Some(p) => format!("{cmd} -- {}", shell_single_quote(p)),
        None => cmd,
    }
}

fn validate_initial_prompt(provider: Provider, fresh: bool, prompt: &str) -> AppResult<()> {
    if provider != Provider::Claude || !fresh {
        return Err(AppError::InvalidInput("initial prompt is only supported for new Claude sessions".into()));
    }
    if prompt.trim().is_empty() {
        return Err(AppError::InvalidInput("initial prompt is empty".into()));
    }
    if prompt.contains('\0') {
        return Err(AppError::InvalidInput("initial prompt contains a NUL byte".into()));
    }
    if prompt.len() > MAX_INITIAL_PROMPT_BYTES {
        return Err(AppError::InvalidInput(format!(
            "initial prompt exceeds {MAX_INITIAL_PROMPT_BYTES} bytes"
        )));
    }
    Ok(())
}

fn is_valid_effort(effort: &str) -> bool {
    !effort.is_empty() && effort.len() <= MAX_EFFORT_LEN && effort.chars().all(|c| c.is_ascii_lowercase())
}

fn push_claude_model_flags(cmd: &mut String, model: Option<&str>, effort: Option<&str>) {
    if let Some(m) = model {
        cmd.push_str(&format!(" --model {m}"));
    }
    if let Some(e) = effort.filter(|e| is_valid_effort(e)) {
        cmd.push_str(&format!(" --effort {e}"));
    }
}

// A fresh session forces its id up-front via `--session-id` so the tab's id equals the
// real session id from the start (no placeholder linking). Resuming uses `--resume`.
fn build_claude_command(
    session_id: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    skip_permissions: bool,
    fresh: bool,
    hooks_settings: Option<&str>,
) -> String {
    let mut cmd = String::from("claude");
    match session_id {
        Some(id) if fresh => {
            cmd.push_str(&format!(" --session-id {id}"));
            push_claude_model_flags(&mut cmd, model, effort);
        }
        Some(id) => cmd.push_str(&format!(" --resume {id}")),
        None => push_claude_model_flags(&mut cmd, model, effort),
    }
    if let Some(path) = hooks_settings {
        cmd.push_str(&format!(" --settings {}", shell_single_quote(path)));
    }
    if skip_permissions {
        cmd.push_str(" --dangerously-skip-permissions");
    }
    cmd
}

fn build_codex_command(
    session_id: Option<&str>,
    model: Option<&str>,
    skip_permissions: bool,
    fresh: bool,
) -> String {
    let mut cmd = String::from("codex");
    match session_id {
        Some(id) if !fresh => cmd.push_str(&format!(" resume {id}")),
        _ => {
            if let Some(m) = model {
                cmd.push_str(&format!(" -m {m}"));
            }
        }
    }
    if skip_permissions {
        cmd.push_str(" --dangerously-bypass-approvals-and-sandbox");
    }
    cmd
}

fn build_opencode_command(
    session_id: Option<&str>,
    model: Option<&str>,
    skip_permissions: bool,
    fresh: bool,
) -> String {
    let mut cmd = String::from("opencode");
    if let Some(id) = session_id.filter(|_| !fresh) {
        cmd.push_str(&format!(" --session {id}"));
    } else if let Some(model) = model {
        cmd.push_str(&format!(" --model {model}"));
    }
    if skip_permissions {
        cmd.push_str(" --auto");
    }
    cmd
}

fn build_agent_command(
    provider: Provider,
    session_id: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    skip_permissions: bool,
    fresh: bool,
    hooks_settings: Option<&str>,
) -> String {
    match provider {
        Provider::Claude => build_claude_command(session_id, model, effort, skip_permissions, fresh, hooks_settings),
        Provider::Codex => build_codex_command(session_id, model, skip_permissions, fresh),
        Provider::Opencode => build_opencode_command(session_id, model, skip_permissions, fresh),
    }
}

fn resolve_agent_model(
    connection: &rusqlite::Connection,
    provider: Provider,
    requested_model: Option<&str>,
    fresh: bool,
) -> AppResult<Option<String>> {
    if let Some(model) = requested_model {
        return Ok((!model.trim().is_empty()).then(|| model.to_string()));
    }
    if provider != Provider::Opencode || !fresh {
        return Ok(None);
    }
    Ok(crate::db::settings_repo::get(connection, "opencodeModelId")?
        .filter(|model| !model.trim().is_empty()))
}

/// Spawn `claude --resume <session_id>` for a project, outside a Tauri command
/// (used by the remote bridge actuator). Mirrors spawn_pty's Claude path:
/// `bash -c "claude --resume <id>"` with env pre-loaded from the chosen shell.
pub(crate) fn spawn_claude_resume(
    app: &tauri::AppHandle,
    project_id: i64,
    session_id: &str,
) -> crate::error::AppResult<String> {
    use tauri::Manager;
    crate::validation::validate_session_id(session_id)?;
    let state = app.state::<AppState>();
    let c = state.db.get()?;
    let proj = crate::db::projects_repo::get(&c, project_id)?;
    let cwd = std::path::PathBuf::from(&proj.path);
    let cmd = build_claude_command(Some(session_id), None, None, false, false, None);
    let shell = crate::commands::settings::resolve_shell(&c);
    let env = crate::commands::settings::ensure_shell_env(&state, &shell);
    state.pty.spawn(app.clone(), "bash", &["-c", &cmd], &cwd, 80, 24, &env, OutputDelivery::Immediate)
}

fn claude_hooks_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    #[cfg(unix)]
    if let Some(path) = crate::huddle::hooks_path(app) {
        return Some(path);
    }
    crate::supervisor::runtime::session_hooks_path(app)
}

fn assign_hooked_pty_id(
    env: &mut std::collections::HashMap<String, String>,
    session_hooks: bool,
    registry: &SessionPtyRegistry,
) -> Option<String> {
    if !session_hooks {
        return None;
    }
    let id = Uuid::new_v4().to_string();
    env.insert(PTY_ID_ENV.to_string(), id.clone());
    registry.register_hooked_pty(&id);
    Some(id)
}

#[tauri::command(async)]
pub fn spawn_pty(
    app: AppHandle,
    state: State<AppState>,
    project_id: i64,
    kind: PtyKind,
    cols: u16,
    rows: u16,
) -> AppResult<String> {
    let c = state.db.get()?;
    let proj = projects_repo::get(&c, project_id)?;
    let mut cwd = std::path::PathBuf::from(&proj.path);

    let (program, args_owned, session_hooks) = match &kind {
        PtyKind::Agent { provider, session_id, model, effort, skip_permissions, fresh, initial_prompt } => {
            // Untrusted in the remote-bridge path (session_id can originate from a
            // mobile `resumeSession`). Validate before it reaches `bash -c` so the
            // shell can never reinterpret it; the allowlist also blocks flag smuggling.
            if let Some(id) = session_id {
                crate::validation::validate_session_id(id)?;
            }
            if let Some(p) = initial_prompt.as_deref() {
                validate_initial_prompt(*provider, *fresh, p)?;
            }
            let effective_model = resolve_agent_model(
                &c,
                *provider,
                model.as_deref(),
                *fresh,
            )?;
            if let Some(m) = effective_model.as_deref() {
                crate::validation::validate_model(m)?;
            }
            let hooks_settings = match provider {
                Provider::Claude => claude_hooks_path(&app),
                _ => None,
            };
            let cmd = append_initial_prompt(
                build_agent_command(
                    *provider,
                    session_id.as_deref(),
                    effective_model.as_deref(),
                    effort.as_deref(),
                    *skip_permissions,
                    *fresh,
                    hooks_settings.as_deref().and_then(std::path::Path::to_str),
                ),
                initial_prompt.as_deref(),
            );
            check_shell_command_len(&cmd)?;
            (
                "bash".to_string(),
                vec!["-c".to_string(), cmd],
                hooks_settings.is_some(),
            )
        }
        PtyKind::Action { action_id } => {
            let action = actions_repo::get(&c, *action_id)?;
            if let Some(ref wd) = action.working_dir {
                let resolved = cwd.join(wd);
                if resolved.is_dir() {
                    cwd = resolved;
                }
            }
            let pre = action.pre_command.as_deref().unwrap_or("")
                .trim_end_matches(|c: char| c == '&' || c == ';' || c.is_whitespace())
                .trim();
            if pre.is_empty() {
                (
                    "bash".to_string(),
                    vec!["-c".to_string(), action.command.clone()],
                    false,
                )
            } else {
                // pre_command often uses shell functions (nvm/fnm) defined only in the
                // user's interactive rcfile (~/.zshrc, ~/.bashrc). Run in the chosen shell
                // with -i so that rcfile is sourced and the function is available.
                (
                    crate::commands::settings::resolve_shell(&c),
                    vec!["-ic".to_string(), format!("{} && {}", pre, action.command)],
                    false,
                )
            }
        }
        PtyKind::Shell => (
            crate::commands::settings::resolve_shell(&c),
            vec!["-l".to_string()],
            false,
        ),
    };

    let args_ref: Vec<&str> = args_owned.iter().map(|s| s.as_str()).collect();
    let shell = crate::commands::settings::resolve_shell(&c);
    let mut env = crate::commands::settings::ensure_shell_env(&state, &shell);
    if matches!(&kind, PtyKind::Agent { provider: Provider::Opencode, .. }) {
        if let Some(parent) = crate::commands::models::locate_binary(&state, "opencode")
            .and_then(|path| path.parent().map(std::path::Path::to_path_buf))
        {
            let current = env.get("PATH").map(String::as_str).unwrap_or("");
            env.insert("PATH".into(), format!("{}:{current}", parent.display()));
        }
    }
    let hooked_pty_id = assign_hooked_pty_id(&mut env, session_hooks, &state.session_pty);
    let is_fresh_opencode = matches!(
        &kind,
        PtyKind::Agent { provider: Provider::Opencode, fresh: true, .. }
    );
    let start_token = if is_fresh_opencode {
        Some(state.opencode_starts.claim(project_id)?)
    } else {
        None
    };
    let spawn_result = if let Some(token) = start_token.as_ref() {
        let registry = state.opencode_starts.clone();
        let release_token = token.clone();
        state.pty.spawn_with_exit_hook(
            app,
            &program,
            &args_ref,
            &cwd,
            cols,
            rows,
            &env,
            Some(std::sync::Arc::new(move |_| {
                registry.clone().release_after(
                    project_id,
                    release_token.clone(),
                    OPENCODE_DISCOVERY_GRACE_PERIOD,
                );
            })),
            OutputDelivery::OnAttach,
        )
    } else if let Some(id) = hooked_pty_id {
        let spawned = state.pty.spawn_as(id.clone(), app, &program, &args_ref, &cwd, cols, rows, &env, None, OutputDelivery::OnAttach);
        if spawned.is_err() {
            state.session_pty.unbind_pty(&id);
        }
        spawned
    } else {
        state.pty.spawn(app, &program, &args_ref, &cwd, cols, rows, &env, OutputDelivery::OnAttach)
    };
    let pty_id = match spawn_result {
        Ok(pty_id) => pty_id,
        Err(error) => {
            if let Some(token) = start_token.as_deref() {
                state.opencode_starts.release(project_id, token);
            }
            return Err(error);
        }
    };
    if let Some(token) = start_token.as_deref() {
        state.opencode_starts.bind(project_id, token, &pty_id);
    }
    if let Some(session_id) = session_to_bind(&kind) {
        state.session_pty.bind(&session_id, &pty_id);
    }
    if let PtyKind::Agent { session_id: Some(session_id), initial_prompt: Some(prompt), .. } = &kind {
        let supervisor = state.supervisor.lock().clone();
        if let Some(core) = supervisor {
            core.expect_cli_prompt(session_id, prompt);
        }
    }
    Ok(pty_id)
}

#[tauri::command(async)]
pub fn resolve_opencode_start(
    state: State<AppState>,
    project_id: i64,
    session_id: String,
    created_at: i64,
    eligible_pty_ids: Vec<String>,
) -> AppResult<Option<String>> {
    validate_session_id(&session_id)?;
    Ok(state
        .opencode_starts
        .resolve_session(project_id, &session_id, created_at, &eligible_pty_ids))
}

#[tauri::command]
pub fn pty_write(app: AppHandle, state: State<AppState>, pty_id: String, data: String) -> AppResult<()> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| AppError::Other(format!("base64: {e}")))?;
    state.input_activity.observe(&pty_id, &bytes);
    #[cfg(unix)]
    crate::huddle::on_pty_input(&app, &pty_id, &bytes);
    state.pty.write(&pty_id, &bytes)
}

#[tauri::command]
pub fn pty_resize(state: State<AppState>, pty_id: String, cols: u16, rows: u16) -> AppResult<()> {
    state.pty.resize(&pty_id, cols, rows)
}

fn cleanup_clipboard_images(state: &AppState, pty_id: &str) {
    if let Some(paths) = state.clipboard_images.lock().remove(pty_id) {
        for path in paths {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub fn pty_attach(state: State<AppState>, pty_id: String) -> AppResult<()> {
    state.pty.attach(&pty_id)
}

#[tauri::command]
pub fn pty_kill(state: State<AppState>, pty_id: String) -> AppResult<()> {
    cleanup_clipboard_images(&state, &pty_id);
    state.session_pty.unbind_pty(&pty_id);
    state.pty.kill(&pty_id)
}

fn save_clipboard_image_inner(
    state: &AppState,
    pty_id: String,
    data: String,
) -> AppResult<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| AppError::Other(format!("base64: {e}")))?;

    let dir = std::env::temp_dir().join("abeoncode-images");
    std::fs::create_dir_all(&dir)?;

    let filename = format!("{}.png", Uuid::new_v4());
    let path = dir.join(&filename);
    std::fs::write(&path, &bytes)?;

    let path_str = path.to_string_lossy().to_string();
    state
        .clipboard_images
        .lock()
        .entry(pty_id)
        .or_default()
        .push(path.clone());

    Ok(path_str)
}

#[tauri::command(async)]
pub fn save_clipboard_image(
    state: State<AppState>,
    pty_id: String,
    data: String,
) -> AppResult<String> {
    save_clipboard_image_inner(&state, pty_id, data)
}

fn try_clipboard_image_subprocess() -> Option<Vec<u8>> {
    use std::process::Command;

    // Wayland: wl-paste
    if let Ok(types_out) = Command::new("wl-paste").args(["--list-types"]).output() {
        if types_out.status.success() {
            let types = String::from_utf8_lossy(&types_out.stdout);
            if types.lines().any(|t| t.starts_with("image/")) {
                if let Ok(img_out) = Command::new("wl-paste")
                    .args(["--type", "image/png", "--no-newline"])
                    .output()
                {
                    if img_out.status.success() && img_out.stdout.starts_with(&[0x89, b'P', b'N', b'G']) {
                        return Some(img_out.stdout);
                    }
                }
            }
        }
    }

    // X11: xclip
    if let Ok(types_out) = Command::new("xclip")
        .args(["-selection", "clipboard", "-t", "TARGETS", "-o"])
        .output()
    {
        if types_out.status.success() {
            let types = String::from_utf8_lossy(&types_out.stdout);
            if types.lines().any(|t| t.starts_with("image/")) {
                if let Ok(img_out) = Command::new("xclip")
                    .args(["-selection", "clipboard", "-t", "image/png", "-o"])
                    .output()
                {
                    if img_out.status.success() && img_out.stdout.starts_with(&[0x89, b'P', b'N', b'G']) {
                        return Some(img_out.stdout);
                    }
                }
            }
        }
    }

    None
}

fn read_clipboard_image_inner(state: &AppState, pty_id: String) -> AppResult<Option<String>> {
    let dir = std::env::temp_dir().join("abeoncode-images");
    std::fs::create_dir_all(&dir)?;
    let filename = format!("{}.png", Uuid::new_v4());
    let path = dir.join(&filename);

    if let Some(png_bytes) = try_clipboard_image_subprocess() {
        std::fs::write(&path, &png_bytes)?;
    } else {
        // Fallback: arboard (works on macOS/Windows, unreliable for images on Linux)
        let mut clipboard = arboard::Clipboard::new()
            .map_err(|e| AppError::Other(format!("clipboard: {e}")))?;
        let img = match clipboard.get_image() {
            Ok(img) => img,
            Err(_) => return Ok(None),
        };
        let file = std::fs::File::create(&path)?;
        let w = std::io::BufWriter::new(file);
        let mut encoder = png::Encoder::new(w, img.width as u32, img.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| AppError::Other(format!("png header: {e}")))?;
        writer
            .write_image_data(&img.bytes)
            .map_err(|e| AppError::Other(format!("png write: {e}")))?;
        drop(writer);
    }

    let path_str = path.to_string_lossy().to_string();
    state
        .clipboard_images
        .lock()
        .entry(pty_id)
        .or_default()
        .push(path.clone());

    Ok(Some(path_str))
}

#[tauri::command(async)]
pub fn read_clipboard_image(
    state: State<AppState>,
    pty_id: String,
) -> AppResult<Option<String>> {
    read_clipboard_image_inner(&state, pty_id)
}

#[cfg(target_os = "linux")]
fn write_clipboard_text_subprocess(text: &str) -> bool {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let feed = |mut cmd: Command| -> bool {
        let mut child = match cmd.stdin(Stdio::piped()).spawn() {
            Ok(child) => child,
            Err(_) => return false,
        };
        if let Some(mut stdin) = child.stdin.take() {
            if stdin.write_all(text.as_bytes()).is_err() {
                return false;
            }
        }
        child.wait().map(|s| s.success()).unwrap_or(false)
    };

    if std::env::var_os("WAYLAND_DISPLAY").is_some() && feed(Command::new("wl-copy")) {
        return true;
    }

    let mut xclip = Command::new("xclip");
    xclip.args(["-selection", "clipboard"]);
    feed(xclip)
}

fn write_clipboard_text_inner(text: &str) -> AppResult<()> {
    #[cfg(target_os = "linux")]
    {
        if write_clipboard_text_subprocess(text) {
            return Ok(());
        }
    }
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| AppError::Other(format!("clipboard: {e}")))?;
    clipboard.set_text(text.to_owned())
        .map_err(|e| AppError::Other(format!("clipboard: {e}")))?;
    Ok(())
}

#[tauri::command]
pub fn write_clipboard_text(text: String) -> AppResult<()> {
    write_clipboard_text_inner(&text)
}

#[tauri::command(async)]
pub fn read_clipboard_text() -> AppResult<Option<String>> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| AppError::Other(format!("clipboard: {e}")))?;
    match clipboard.get_text() {
        Ok(text) if !text.is_empty() => Ok(Some(text)),
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn hooked_sessions_learn_their_pty_id_from_the_environment() {
        let registry = SessionPtyRegistry::new();
        let mut env = std::collections::HashMap::from([("PATH".to_string(), "/bin".to_string())]);
        let id = assign_hooked_pty_id(&mut env, true, &registry).expect("pty id");
        assert_eq!(env.get("ABEONCODE_PTY_ID"), Some(&id));
        assert!(Uuid::parse_str(&id).is_ok());
        assert_ne!(assign_hooked_pty_id(&mut env.clone(), true, &registry), Some(id));
        let mut plain = std::collections::HashMap::new();
        assert_eq!(assign_hooked_pty_id(&mut plain, false, &registry), None);
        assert!(plain.is_empty());
    }

    #[test]
    fn only_hooked_session_ptys_accept_session_claims() {
        use crate::pty::session_registry::SessionClaim;
        let registry = SessionPtyRegistry::new();
        let mut env = std::collections::HashMap::new();
        let id = assign_hooked_pty_id(&mut env, true, &registry).expect("pty id");
        assert_eq!(
            registry.claim("s1", &id, false),
            SessionClaim::Rebound { displaced: Vec::new() }
        );
        let mut shell_env = std::collections::HashMap::new();
        assert_eq!(assign_hooked_pty_id(&mut shell_env, false, &registry), None);
        assert_eq!(registry.claim("s2", "shell-pty", true), SessionClaim::Refused);
    }

    #[test]
    fn codex_command_fresh_plain() {
        assert_eq!(
            build_agent_command(Provider::Codex, None, None, None, false, true, None),
            "codex"
        );
    }

    #[test]
    fn codex_command_resume() {
        assert_eq!(
            build_agent_command(Provider::Codex, Some("uuid-1"), None, None, false, false, None),
            "codex resume uuid-1"
        );
    }

    #[test]
    fn codex_command_skip_permissions() {
        assert_eq!(
            build_agent_command(Provider::Codex, None, None, None, true, true, None),
            "codex --dangerously-bypass-approvals-and-sandbox"
        );
    }

    #[test]
    fn codex_command_resume_ignores_model() {
        assert_eq!(
            build_agent_command(Provider::Codex, Some("uuid-1"), Some("gpt-x"), None, false, false, None),
            "codex resume uuid-1"
        );
    }

    #[test]
    fn claude_command_via_agent_dispatch() {
        assert_eq!(
            build_agent_command(Provider::Claude, Some("uuid-1"), None, None, false, true, None),
            "claude --session-id uuid-1"
        );
    }

    #[test]
    fn claude_command_fresh_uses_session_id() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, None, false, true, None),
            "claude --session-id uuid-1"
        );
    }

    #[test]
    fn claude_command_fresh_with_model() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), Some("opus"), None, false, true, None),
            "claude --session-id uuid-1 --model opus"
        );
    }

    #[test]
    fn claude_command_resume_ignores_model() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), Some("opus"), None, false, false, None),
            "claude --resume uuid-1"
        );
    }

    #[test]
    fn claude_command_no_id_with_model() {
        assert_eq!(
            build_claude_command(None, Some("opus"), None, false, false, None),
            "claude --model opus"
        );
    }

    #[test]
    fn claude_command_skip_permissions_appended_last() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, None, true, true, None),
            "claude --session-id uuid-1 --dangerously-skip-permissions"
        );
    }

    #[test]
    fn claude_command_fresh_with_model_and_effort() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), Some("opus"), Some("high"), false, true, None),
            "claude --session-id uuid-1 --model opus --effort high"
        );
    }

    #[test]
    fn claude_command_effort_without_model() {
        assert_eq!(
            build_claude_command(None, None, Some("max"), false, false, None),
            "claude --effort max"
        );
    }

    #[test]
    fn claude_command_resume_ignores_effort() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), Some("opus"), Some("high"), false, false, None),
            "claude --resume uuid-1"
        );
    }

    #[test]
    fn claude_command_drops_invalid_effort() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("high; rm -rf ~"), false, true, None),
            "claude --session-id uuid-1"
        );
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some(""), false, true, None),
            "claude --session-id uuid-1"
        );
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("aaaaaaaaaaaaaaaaa"), false, true, None),
            "claude --session-id uuid-1"
        );
    }

    #[test]
    fn claude_command_accepts_effort_at_max_length() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("aaaaaaaaaaaaaaaa"), false, true, None),
            "claude --session-id uuid-1 --effort aaaaaaaaaaaaaaaa"
        );
    }

    #[test]
    fn claude_command_drops_effort_with_uppercase_or_hyphen() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("High"), false, true, None),
            "claude --session-id uuid-1"
        );
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("x-high"), false, true, None),
            "claude --session-id uuid-1"
        );
    }

    #[test]
    fn claude_command_with_hooks_settings() {
        let cmd = build_claude_command(Some("id"), None, None, true, true, Some("/a b/h.json"));
        assert!(cmd.contains("--settings '/a b/h.json'"), "{cmd}");
        assert_eq!(
            cmd,
            "claude --session-id id --settings '/a b/h.json' --dangerously-skip-permissions"
        );
        assert_eq!(
            build_claude_command(Some("id"), Some("opus"), None, false, false, Some("/h.json")),
            "claude --resume id --settings '/h.json'"
        );
        assert_eq!(
            build_agent_command(Provider::Claude, Some("id"), None, None, false, true, Some("/h.json")),
            "claude --session-id id --settings '/h.json'"
        );
        assert_eq!(
            build_agent_command(Provider::Codex, None, None, None, false, true, Some("/h.json")),
            "codex"
        );
    }

    #[test]
    fn claude_command_skip_permissions_after_effort() {
        assert_eq!(
            build_claude_command(Some("uuid-1"), None, Some("low"), true, true, None),
            "claude --session-id uuid-1 --effort low --dangerously-skip-permissions"
        );
    }

    #[test]
    fn agent_command_ignores_effort_for_codex() {
        assert_eq!(
            build_agent_command(Provider::Codex, None, Some("gpt-x"), Some("high"), false, true, None),
            "codex -m gpt-x"
        );
    }

    #[test]
    fn pty_kind_deserializes_effort() {
        let kind: PtyKind =
            serde_json::from_str(r#"{"kind":"agent","provider":"claude","effort":"high"}"#).unwrap();
        assert!(matches!(kind, PtyKind::Agent { effort: Some(ref e), .. } if e == "high"));
    }

    #[test]
    fn save_clipboard_image_creates_file() {
        let state = crate::state::AppState::new(
            crate::db::init_pool(&std::path::PathBuf::from(":memory:")).expect("in-memory db"),
        );
        let pty_id = "test-pty-img".to_string();

        // 1x1 red PNG as base64
        let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

        let result = save_clipboard_image_inner(&state, pty_id.clone(), png_b64.to_string());
        assert!(result.is_ok(), "save failed: {:?}", result.err());

        let path_str = result.unwrap();
        let path = Path::new(&path_str);
        assert!(path.exists(), "file should exist at {path_str}");
        assert!(path_str.contains("abeoncode-images"));
        assert!(path_str.ends_with(".png"));

        // Verify tracked in state
        let map = state.clipboard_images.lock();
        let tracked = map.get(&pty_id).unwrap();
        assert_eq!(tracked.len(), 1);
        assert_eq!(tracked[0].to_string_lossy(), path_str);

        // Cleanup
        drop(map);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn save_clipboard_image_invalid_base64() {
        let state = crate::state::AppState::new(
            crate::db::init_pool(&std::path::PathBuf::from(":memory:")).expect("in-memory db"),
        );
        let result = save_clipboard_image_inner(&state, "pty".into(), "not-valid-b64!!!".into());
        assert!(result.is_err());
    }

    #[test]
    fn cleanup_removes_tracked_files() {
        let state = crate::state::AppState::new(
            crate::db::init_pool(&std::path::PathBuf::from(":memory:")).expect("in-memory db"),
        );
        let pty_id = "cleanup-test".to_string();

        let dir = std::env::temp_dir().join("abeoncode-images");
        std::fs::create_dir_all(&dir).unwrap();
        let file1 = dir.join("cleanup1.png");
        let file2 = dir.join("cleanup2.png");
        std::fs::write(&file1, b"fake1").unwrap();
        std::fs::write(&file2, b"fake2").unwrap();

        {
            let mut map = state.clipboard_images.lock();
            map.insert(pty_id.clone(), vec![file1.clone(), file2.clone()]);
        }

        cleanup_clipboard_images(&state, &pty_id);

        assert!(!file1.exists(), "file1 should be deleted");
        assert!(!file2.exists(), "file2 should be deleted");
        assert!(state.clipboard_images.lock().get(&pty_id).is_none());
    }

    #[test]
    fn full_flow_save_then_cleanup() {
        let state = crate::state::AppState::new(
            crate::db::init_pool(&std::path::PathBuf::from(":memory:")).expect("in-memory db"),
        );
        let pty_id = "flow-test".to_string();

        // 1x1 red PNG
        let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

        // Save two images
        let path1 = save_clipboard_image_inner(&state, pty_id.clone(), png_b64.to_string()).unwrap();
        let path2 = save_clipboard_image_inner(&state, pty_id.clone(), png_b64.to_string()).unwrap();
        assert_ne!(path1, path2, "UUIDs should differ");
        assert!(Path::new(&path1).exists());
        assert!(Path::new(&path2).exists());

        // Verify both tracked
        assert_eq!(state.clipboard_images.lock().get(&pty_id).unwrap().len(), 2);

        // Cleanup
        cleanup_clipboard_images(&state, &pty_id);
        assert!(!Path::new(&path1).exists());
        assert!(!Path::new(&path2).exists());
        assert!(state.clipboard_images.lock().get(&pty_id).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn write_clipboard_text_roundtrips_via_subprocess() {
        if std::env::var_os("ABEON_CLIPBOARD_IT").is_none() {
            return;
        }

        let sentinel = format!("abeon-clip-{}", Uuid::new_v4());
        write_clipboard_text_inner(&sentinel).expect("write_clipboard_text_inner");

        let read_back = || -> Option<String> {
            use std::process::Command;
            if std::env::var_os("WAYLAND_DISPLAY").is_some() {
                if let Ok(o) = Command::new("wl-paste").arg("--no-newline").output() {
                    if o.status.success() {
                        return Some(String::from_utf8_lossy(&o.stdout).into_owned());
                    }
                }
            }
            Command::new("xclip")
                .args(["-selection", "clipboard", "-o"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        };

        let mut got = None;
        for _ in 0..20 {
            got = read_back();
            if got.as_deref() == Some(sentinel.as_str()) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(got.as_deref(), Some(sentinel.as_str()));
    }

    #[test]
    fn codex_command_resume_with_skip_permissions() {
        assert_eq!(
            build_agent_command(Provider::Codex, Some("uuid-1"), None, None, true, false, None),
            "codex resume uuid-1 --dangerously-bypass-approvals-and-sandbox"
        );
    }

    #[test]
    fn codex_command_fresh_with_session_id_ignores_id() {
        assert_eq!(
            build_agent_command(Provider::Codex, Some("uuid-1"), Some("gpt-x"), None, false, true, None),
            "codex -m gpt-x"
        );
    }

    #[test]
    fn opencode_commands_cover_fresh_resume_model_and_permissions() {
        assert_eq!(
            build_agent_command(Provider::Opencode, None, None, None, false, true, None),
            "opencode"
        );
        assert_eq!(
            build_agent_command(Provider::Opencode, Some("ses_123"), None, None, false, false, None),
            "opencode --session ses_123"
        );
        assert_eq!(
            build_agent_command(
                Provider::Opencode,
                None,
                Some("anthropic/claude-sonnet-4-5"),
                None,
                true,
                true,
                None,
            ),
            "opencode --model anthropic/claude-sonnet-4-5 --auto"
        );
    }

    #[test]
    fn opencode_uses_persisted_model_when_request_has_none() {
        let pool = crate::db::init_pool(&std::path::PathBuf::from(":memory:"))
            .expect("in-memory db");
        let connection = pool.get().unwrap();
        crate::db::settings_repo::set(
            &connection,
            "opencodeModelId",
            "openai/gpt-5.6-sol",
        )
        .unwrap();

        let model = resolve_agent_model(
            &connection,
            Provider::Opencode,
            None,
            true,
        )
        .unwrap();

        assert_eq!(model.as_deref(), Some("openai/gpt-5.6-sol"));
    }

    #[test]
    fn opencode_requested_model_overrides_persisted_model() {
        let pool = crate::db::init_pool(&std::path::PathBuf::from(":memory:"))
            .expect("in-memory db");
        let connection = pool.get().unwrap();
        crate::db::settings_repo::set(
            &connection,
            "opencodeModelId",
            "openai/gpt-5.6-sol",
        )
        .unwrap();

        let model = resolve_agent_model(
            &connection,
            Provider::Opencode,
            Some("ollama/gemma4:e2b"),
            true,
        )
        .unwrap();

        assert_eq!(model.as_deref(), Some("ollama/gemma4:e2b"));
    }

    #[test]
    fn opencode_empty_persisted_model_keeps_auto_selection() {
        let pool = crate::db::init_pool(&std::path::PathBuf::from(":memory:"))
            .expect("in-memory db");
        let connection = pool.get().unwrap();
        crate::db::settings_repo::set(&connection, "opencodeModelId", "").unwrap();

        let model = resolve_agent_model(
            &connection,
            Provider::Opencode,
            None,
            true,
        )
        .unwrap();

        assert_eq!(model, None);
    }

    #[test]
    fn opencode_explicit_empty_model_keeps_auto_selection() {
        let pool = crate::db::init_pool(&std::path::PathBuf::from(":memory:"))
            .expect("in-memory db");
        let connection = pool.get().unwrap();
        crate::db::settings_repo::set(
            &connection,
            "opencodeModelId",
            "openai/gpt-5.6-sol",
        )
        .unwrap();

        let model = resolve_agent_model(
            &connection,
            Provider::Opencode,
            Some("  "),
            true,
        )
        .unwrap();

        assert_eq!(model, None);
    }

    fn bash_echo(quoted: &str) -> String {
        let out = std::process::Command::new("bash")
            .arg("-c")
            .arg(format!("printf %s {quoted}"))
            .output()
            .expect("bash");
        String::from_utf8(out.stdout).expect("utf8")
    }

    #[test]
    fn shell_single_quote_round_trips_hostile_input() {
        let inputs = [
            "plain",
            "it's",
            "'''",
            "$(id) `whoami` $HOME",
            "back\\slash \\' mix",
            "line one\nline two\n\nline four",
            "-starts-with-dash",
            "--help",
            "zażółć gęślą jaźń 🚀",
            "\"double\" and 'single'",
            "",
        ];
        for input in inputs {
            assert_eq!(bash_echo(&shell_single_quote(input)), input, "input: {input:?}");
        }
    }

    #[test]
    fn append_initial_prompt_none_is_noop() {
        assert_eq!(
            append_initial_prompt("claude --session-id u1".into(), None),
            "claude --session-id u1"
        );
    }

    #[test]
    fn append_initial_prompt_goes_last_after_separator() {
        assert_eq!(
            append_initial_prompt("claude --session-id u1 --dangerously-skip-permissions".into(), Some("fix it's bug")),
            "claude --session-id u1 --dangerously-skip-permissions -- 'fix it'\\''s bug'"
        );
    }

    #[test]
    fn validate_initial_prompt_accepts_fresh_claude() {
        assert!(validate_initial_prompt(Provider::Claude, true, "do things").is_ok());
    }

    #[test]
    fn validate_initial_prompt_rejects_resume() {
        assert!(matches!(
            validate_initial_prompt(Provider::Claude, false, "x"),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn validate_initial_prompt_rejects_other_providers() {
        assert!(validate_initial_prompt(Provider::Codex, true, "x").is_err());
        assert!(validate_initial_prompt(Provider::Opencode, true, "x").is_err());
    }

    #[test]
    fn validate_initial_prompt_rejects_nul_and_oversize() {
        assert!(validate_initial_prompt(Provider::Claude, true, "a\0b").is_err());
        let big = "a".repeat(MAX_INITIAL_PROMPT_BYTES + 1);
        assert!(validate_initial_prompt(Provider::Claude, true, &big).is_err());
        let max = "a".repeat(MAX_INITIAL_PROMPT_BYTES);
        assert!(validate_initial_prompt(Provider::Claude, true, &max).is_ok());
    }

    #[test]
    fn shell_command_len_rejects_prompt_that_expands_past_arg_limit() {
        let prompt = "'".repeat(40_000);
        validate_initial_prompt(Provider::Claude, true, &prompt).unwrap();
        let cmd = append_initial_prompt("claude".to_string(), Some(&prompt));
        assert!(check_shell_command_len(&cmd).is_err());
        let ok = append_initial_prompt("claude".to_string(), Some("hello"));
        assert!(check_shell_command_len(&ok).is_ok());
    }

    #[test]
    fn validate_initial_prompt_rejects_blank() {
        assert!(validate_initial_prompt(Provider::Claude, true, "  \n\t").is_err());
    }

    #[test]
    fn pty_kind_deserializes_initial_prompt() {
        let kind: PtyKind = serde_json::from_str(
            r#"{"kind":"agent","provider":"claude","fresh":true,"initial_prompt":"hello"}"#,
        ).unwrap();
        assert!(matches!(kind, PtyKind::Agent { initial_prompt: Some(ref p), .. } if p == "hello"));
    }

    #[test]
    fn pty_kind_initial_prompt_defaults_to_none() {
        let kind: PtyKind = serde_json::from_str(r#"{"kind":"agent","provider":"claude"}"#).unwrap();
        assert!(matches!(kind, PtyKind::Agent { initial_prompt: None, .. }));
    }
}
