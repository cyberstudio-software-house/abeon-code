pub mod error;
pub mod db;
pub mod deploy;
pub mod domain;
pub mod sessions;
pub mod notifications;
pub mod pty;
pub mod state;
pub mod commands;
pub mod cli;
pub mod clickup;
pub mod detectors;
pub mod diagnostics;
pub mod files;
pub mod git;
#[cfg(unix)]
pub mod huddle;
pub mod remote;
pub mod validation;
pub mod supervisor;

use state::AppState;
use tauri::Manager;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

fn app_context() -> tauri::Context {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(code) = cli::notes::try_run(&std::env::args().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    if let Some(code) = cli::flow::try_run(&std::env::args().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    if let Some(code) = cli::deploy::try_run(&std::env::args().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    #[cfg(unix)]
    if let Some(code) = supervisor::entry::try_run_subcommand(&std::env::args().collect::<Vec<_>>()) {
        std::process::exit(code);
    }
    #[cfg(unix)]
    if let Some(code) = huddle::window::try_run(&std::env::args().collect::<Vec<_>>(), app_context) {
        std::process::exit(code);
    }
    diagnostics::init();
    let db_path = db::db_path().expect("db path");
    let pool = db::init_pool(&db_path).expect("init pool");
    let app_state = AppState::new(pool);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            crate::cli::scan_args_into_pending(app, &argv, Some(&cwd));
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(app_state)
        .manage(deploy::proposals::ProposalNotices::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let file_watches = window.state::<AppState>().file_watches.clone();
                let label = window.label().to_string();
                let generation = file_watches.retire_window(&label);
                tauri::async_runtime::spawn_blocking(move || {
                    file_watches.drop_window(&label, generation)
                });
            }
        })
        .setup(|app| {
            #[cfg(unix)]
            crate::diagnostics::watch_termination_signals();
            crate::remote::startup::init_remote_bridge(app.handle().clone());
            crate::supervisor::runtime::start(app.handle().clone());
            #[cfg(unix)]
            crate::huddle::start(app.handle());
            let tracker = crate::deploy::tracker::DeployTracker::start(
                app.handle().clone(),
                app.state::<AppState>().db.clone(),
            );
            app.manage(tracker);
            if let Ok(dir) = crate::commands::notifications::markers_dir(app.handle()) {
                let watcher = crate::notifications::marker::AttentionWatcher::new(
                    dir,
                    Some(crate::supervisor::runtime::attention_filter(app.handle())),
                );
                watcher.start(app.handle().clone());
                app.manage(watcher);
            }
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        if let Some(path) = crate::cli::open_input::parse_open_input(url.as_str(), None) {
                            crate::cli::dispatch_open(&handle, crate::cli::request::OpenRequest::path_only(path));
                        }
                    }
                });
            }
            let cwd = std::env::current_dir().ok().map(|p| p.to_string_lossy().to_string());
            let args: Vec<String> = std::env::args().collect();
            crate::cli::scan_args_into_pending(app.handle(), &args, cwd.as_deref());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            commands::projects::list_projects,
            commands::projects::add_project,
            commands::projects::create_project,
            commands::projects::update_project,
            commands::projects::remove_project,
            commands::projects::reorder_projects,
            commands::projects::find_or_create_project,
            commands::notes::list_notes,
            commands::notes::get_note,
            commands::notes::create_note,
            commands::notes::update_note,
            commands::notes::delete_note,
            commands::files::list_project_dir,
            commands::files::search_project_files,
            commands::files::read_project_file,
            commands::files::read_preview_file,
            commands::files::open_file_in_system_viewer,
            commands::files::file_link_exists,
            commands::files::project_file_version,
            commands::files::write_project_file,
            commands::files::watch_project_dir,
            commands::files::unwatch_project_dir,
            commands::files::set_dirty_file_count,
            commands::files::dirty_files_in_other_windows,
            commands::deploy::deploy_list_repo_flows,
            commands::deploy::deploy_detect_flow,
            commands::deploy::deploy_save_flow,
            commands::deploy::deploy_delete_flow,
            commands::deploy::deploy_list_trackings,
            commands::deploy::deploy_tracking_history,
            commands::deploy::deploy_retry,
            commands::deploy::deploy_dismiss,
            commands::deploy::deploy_list_proposals,
            commands::deploy::deploy_resolve_proposal,
            commands::deploy::deploy_tools_status,
            commands::deploy::deploy_get_settings,
            commands::deploy::deploy_set_vpn_connection,
            commands::cli::take_pending_open_paths,
            commands::cli::install_cli_command,
            commands::cli::install_claude_skill,
            commands::sessions::list_sessions,
            commands::sessions::list_active_sessions,
            commands::sessions::list_all_sessions,
            commands::sessions::read_session_history,
            commands::sessions::list_subagents,
            commands::sessions::read_subagent_history,
            commands::sessions::open_session_watch,
            commands::sessions::close_session_watch,
            commands::pty::spawn_pty,
            commands::pty::pty_write,
            commands::pty::pty_resize,
            commands::pty::pty_attach,
            commands::pty::pty_kill,
            commands::pty::resolve_opencode_start,
            commands::pty::save_clipboard_image,
            commands::pty::read_clipboard_image,
            commands::pty::read_clipboard_text,
            commands::pty::write_clipboard_text,
            commands::actions::list_actions,
            commands::actions::detect_scripts,
            commands::actions::add_action,
            commands::actions::update_action,
            commands::actions::remove_action,
            commands::git::git_status,
            commands::git::git_diff_file,
            commands::git::git_branches,
            commands::git::git_log,
            commands::git::git_commit_detail,
            commands::git::git_diff_commit_file,
            commands::settings::get_git_user,
            commands::settings::get_setting,
            commands::settings::get_all_settings,
            commands::settings::set_setting,
            commands::settings::delete_setting,
            commands::settings::detect_default_shell,
            commands::settings::list_available_shells,
            commands::activity::get_projects_activity,
            commands::sessions::count_sessions,
            commands::sessions::export_session,
            commands::sessions::rename_session,
            commands::sessions::generate_session_title,
            commands::usage::session_usage,
            commands::usage::project_usage,
            commands::usage::provider_limits,
            commands::models::detect_claude_options,
            commands::providers::detect_providers,
            commands::providers::detect_codex_models,
            commands::providers::detect_opencode_models,
            commands::settings::open_in_editor,
            commands::settings::list_available_editors,
            commands::settings::open_project_in_editor,
            commands::remote::remote_pair_start,
            commands::clickup::clickup_set_token,
            commands::clickup::clickup_clear_token,
            commands::clickup::clickup_connection_status,
            commands::clickup::clickup_list_workspaces,
            commands::clickup::clickup_list_spaces,
            commands::clickup::clickup_list_lists,
            commands::clickup::clickup_get_config,
            commands::clickup::clickup_set_config,
            commands::clickup::clickup_list_links,
            commands::clickup::clickup_unlink_task,
            commands::clickup::clickup_get_task,
            commands::clickup::clickup_search_tasks,
            commands::clickup::clickup_link_task,
            commands::clickup::clickup_write_task_file,
            commands::clickup::clickup_generate_summary,
            commands::clickup::clickup_post_comment,
            commands::clickup::clickup_estimate_time,
            commands::clickup::clickup_log_time,
            commands::notifications::install_attention_hook,
            commands::notifications::uninstall_attention_hook,
            commands::notifications::attention_hook_status,
            commands::notifications::show_attention_notification,
            commands::settings::huddle_status,
            commands::settings::raise_window,
            commands::supervisor::supervisor_snapshot,
            commands::supervisor::supervisor_new_conversation,
            commands::supervisor::supervisor_restart,
            commands::supervisor::supervisor_report_activity,
            commands::supervisor::supervisor_set_away,
            commands::supervisor::supervisor_answer_card,
            commands::supervisor::supervisor_release_card,
            commands::supervisor::supervisor_extend_card,
            commands::supervisor::supervisor_resolve_approval,
            commands::supervisor::supervisor_dismiss_escalation,
            commands::supervisor::supervisor_list_decisions,
            commands::supervisor::supervisor_discord_status,
            commands::supervisor::supervisor_discord_save_token,
            commands::supervisor::supervisor_discord_pair,
            commands::supervisor::supervisor_discord_disable_global_plugin,
        ])
        .build(app_context())
        .expect("error while building tauri application")
        .run(|_app, event| diagnostics::log_run_event(&event));
}
