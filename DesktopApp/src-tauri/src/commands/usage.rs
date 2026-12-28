use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use tauri::State;
use crate::domain::{Provider, ProviderLimits, UsageSummary};
use crate::error::{AppError, AppResult};
use crate::sessions::usage::UsageAccumulator;
use crate::state::AppState;
use crate::db::projects_repo;

fn claude_root() -> AppResult<PathBuf> {
    let home = dirs::home_dir().ok_or_else(|| AppError::Other("no home".into()))?;
    Ok(home.join(".claude").join("projects"))
}

fn mtime_ms(path: &Path) -> i64 {
    path.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn add_file(acc: &mut UsageAccumulator, path: &Path) {
    if let Ok(file) = fs::File::open(path) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            if line.trim().is_empty() { continue; }
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                acc.add_line(&v);
            }
        }
    }
}

/// Aggregates usage from one session file. A missing/unreadable file yields a
/// zero summary by design — a freshly opened session may not have written its
/// JSONL yet, so callers treat "no file" as "no usage", not an error.
fn scan_file(path: &Path) -> UsageSummary {
    let mut acc = UsageAccumulator::default();
    add_file(&mut acc, path);
    acc.finalize()
}

#[tauri::command(async)]
pub fn session_usage(
    state: State<AppState>,
    project_id: i64,
    session_id: String,
) -> AppResult<UsageSummary> {
    let c = state.db.get()?;
    let proj = projects_repo::get(&c, project_id)?;
    let dir = claude_root()?.join(&proj.claude_dir);
    let path = dir.join(format!("{session_id}.jsonl"));
    Ok(scan_file(&path))
}

#[tauri::command(async)]
pub fn project_usage(
    state: State<AppState>,
    project_id: i64,
) -> AppResult<UsageSummary> {
    let c = state.db.get()?;
    let proj = projects_repo::get(&c, project_id)?;
    let dir = claude_root()?.join(&proj.claude_dir);

    if !dir.exists() {
        return Ok(UsageAccumulator::default().finalize());
    }

    let files: Vec<PathBuf> = fs::read_dir(&dir)?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "jsonl").unwrap_or(false))
        .collect();

    let max_mtime = files.iter().map(|p| mtime_ms(p)).max().unwrap_or(0);

    {
        let cache = state.project_usage_cache.lock();
        if let Some((cached_mtime, summary)) = cache.get(&project_id) {
            if *cached_mtime == max_mtime {
                return Ok(summary.clone());
            }
        }
    }

    let mut acc = UsageAccumulator::default();
    for path in &files {
        add_file(&mut acc, path);
    }
    let summary = acc.finalize();

    state.project_usage_cache.lock().insert(project_id, (max_mtime, summary.clone()));
    Ok(summary)
}

fn limits_probe_dir() -> Option<PathBuf> {
    let dir = dirs::data_local_dir()?
        .join("pl.cyberstudio.abeoncode")
        .join("limits-probe");
    fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

async fn probe_limits(state: &AppState) -> Option<ProviderLimits> {
    let binary = crate::commands::models::locate_command(state, "claude")?;
    let env = crate::commands::models::shell_env(state);
    let workdir = limits_probe_dir()?;
    crate::sessions::limits::probe_claude_limits(&binary, env, &workdir).await
}

async fn claude_limits(state: &AppState) -> ProviderLimits {
    let mut cache = state.claude_limits.lock().await;
    if let Some(limits) = cache.fresh(std::time::Instant::now()) {
        return limits;
    }
    let probed = probe_limits(state).await;
    cache.record(probed, std::time::Instant::now(), chrono::Utc::now().timestamp())
}

#[tauri::command]
pub async fn provider_limits(
    state: State<'_, AppState>,
    provider: Provider,
) -> AppResult<ProviderLimits> {
    if provider == Provider::Claude {
        return Ok(claude_limits(&state).await);
    }
    let home = dirs::home_dir().ok_or_else(|| AppError::Other("no home".into()))?;
    Ok(crate::sessions::limits::read_provider_limits(&home, provider))
}
