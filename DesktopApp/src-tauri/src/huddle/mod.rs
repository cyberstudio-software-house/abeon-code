pub mod geometry;
mod hooks;
pub mod permissions;
mod process;
pub mod window;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::db::settings_repo;
use crate::domain::huddle::{
    HuddleCard, HuddleDetail, HuddleMessage, HuddleOpenSession, HuddleResult, HuddleSession,
    HuddleSnapshot, HuddleStatus,
};
use crate::domain::{ActiveSession, Provider, SessionActivity, SupervisorLevel};
use crate::state::AppState;
use crate::supervisor::settings::SupervisorSettings;
use permissions::{HuddleHookInput, PermissionBook, ASK_USER_QUESTION};

pub const ENABLED_KEY: &str = "huddleEnabled";
const OPEN_SESSION_EVENT: &str = "huddle:open-session";
const HUDDLE_DIR: &str = "huddle";

pub struct Huddle {
    app: AppHandle,
    book: Arc<PermissionBook>,
    wake: Arc<Notify>,
    exe: Option<PathBuf>,
    hooks_write: Mutex<()>,
    enabled: AtomicBool,
    generation: AtomicU64,
    looping: AtomicBool,
    status: Mutex<HuddleStatus>,
    sessions_by_pty: Mutex<HashMap<String, String>>,
}

fn is_answer_key(bytes: &[u8]) -> bool {
    bytes.contains(&b'\r') || matches!(bytes, [key] if key.is_ascii_digit())
}

fn live_sessions(
    by_pty: &HashMap<String, String>,
    bound: impl Iterator<Item = (String, String)>,
) -> HashSet<String> {
    let replaced = |pty_id: &str, session_id: &str| {
        by_pty.get(pty_id).is_some_and(|current| current != session_id)
    };
    let mut live: HashSet<String> = bound
        .filter(|(session_id, pty_id)| !replaced(pty_id, session_id))
        .map(|(session_id, _)| session_id)
        .collect();
    live.extend(by_pty.values().cloned());
    live
}

fn build_sessions(
    active: Vec<ActiveSession>,
    live: &HashSet<String>,
    cards: &[HuddleCard],
) -> Vec<HuddleSession> {
    let mut sessions: Vec<HuddleSession> = active
        .into_iter()
        .filter(|session| session.provider == Provider::Claude && live.contains(&session.session_id))
        .map(|session| HuddleSession {
            session_id: session.session_id,
            project_name: session.project_name,
            title: session.title,
            activity: session.activity,
        })
        .collect();
    for card in cards {
        let waiting = match card.detail {
            HuddleDetail::Question { .. } | HuddleDetail::InSession { .. } => SessionActivity::WaitingUser,
            _ => SessionActivity::WaitingTool,
        };
        match sessions.iter_mut().find(|session| session.session_id == card.session_id) {
            Some(session) => session.activity = waiting,
            None => sessions.push(HuddleSession {
                session_id: card.session_id.clone(),
                project_name: card.folder.clone(),
                title: "Nowa sesja".into(),
                activity: waiting,
            }),
        }
    }
    sessions
}

impl Huddle {
    fn running(&self) -> bool {
        *self.status.lock() == HuddleStatus::Running
    }

    fn set_status(&self, status: HuddleStatus) {
        *self.status.lock() = status;
    }

    fn supervised(&self) -> bool {
        self.app
            .state::<AppState>()
            .db
            .get()
            .is_ok_and(|conn| SupervisorSettings::load(&conn).level != SupervisorLevel::Off)
    }

    fn dir(&self) -> Option<PathBuf> {
        Some(self.app.path().app_data_dir().ok()?.join(HUDDLE_DIR))
    }

    fn snapshot(&self) -> HuddleSnapshot {
        let state = self.app.state::<AppState>();
        self.book.settle_closed(|pty_id| state.session_pty.is_hooked(pty_id));
        let by_pty = {
            let mut by_pty = self.sessions_by_pty.lock();
            by_pty.retain(|pty_id, _| state.session_pty.is_hooked(pty_id));
            by_pty.clone()
        };
        let cards = self.book.cards();
        let Ok(conn) = state.db.get() else {
            return HuddleSnapshot {
                sessions: build_sessions(Vec::new(), &HashSet::new(), &cards),
                cards,
                theme: "dark".into(),
            };
        };
        let active = crate::commands::sessions::active_sessions_snapshot(&conn).unwrap_or_default();
        let live = live_sessions(
            &by_pty,
            active.iter().filter_map(|session| {
                let pty_id = state.session_pty.pty_for(&session.session_id)?;
                Some((session.session_id.clone(), pty_id))
            }),
        );
        HuddleSnapshot {
            sessions: build_sessions(active, &live, &cards),
            cards,
            theme: settings_repo::get(&conn, "theme").ok().flatten().unwrap_or_else(|| "dark".into()),
        }
    }

    fn pty_of(&self, session_id: &str) -> Option<String> {
        let known = self
            .sessions_by_pty
            .lock()
            .iter()
            .find(|(_, session)| session.as_str() == session_id)
            .map(|(pty_id, _)| pty_id.clone());
        known.or_else(|| self.app.state::<AppState>().session_pty.pty_for(session_id))
    }

    fn handle(&self, message: HuddleMessage) -> Option<HuddleResult> {
        match message {
            HuddleMessage::Answer { id, decision } => {
                let outcome = self.book.answer(&id, &decision);
                if let Err(error) = &outcome {
                    eprintln!("huddle: answer ignored: {error}");
                }
                Some(HuddleResult { id, applied: outcome.is_ok() })
            }
            HuddleMessage::OpenSession { session_id } => {
                let target = HuddleOpenSession { pty_id: self.pty_of(&session_id), session_id };
                if let Err(error) = self.app.emit(OPEN_SESSION_EVENT, target) {
                    eprintln!("huddle: open session event failed: {error}");
                }
                None
            }
        }
    }

    fn apply_setting(self: &Arc<Self>) {
        let enabled = self
            .app
            .state::<AppState>()
            .db
            .get()
            .ok()
            .and_then(|conn| settings_repo::get(&conn, ENABLED_KEY).ok().flatten())
            .is_some_and(|value| value == "true");
        let was_enabled = self.enabled.swap(enabled, Ordering::SeqCst);
        if was_enabled != enabled {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        self.wake.notify_one();
        if !enabled {
            self.book.release_all();
            self.set_status(HuddleStatus::Off);
        } else if !self.looping.swap(true, Ordering::SeqCst) {
            tauri::async_runtime::spawn(process::run(Arc::clone(self)));
        }
    }
}

fn huddle(app: &AppHandle) -> Option<Arc<Huddle>> {
    app.try_state::<Arc<Huddle>>().map(|huddle| huddle.inner().clone())
}

pub fn start(app: &AppHandle) {
    let wake = Arc::new(Notify::new());
    let changed = Arc::clone(&wake);
    let huddle = Arc::new(Huddle {
        app: app.clone(),
        book: PermissionBook::new(Box::new(move || changed.notify_one())),
        wake,
        exe: std::env::current_exe().ok(),
        hooks_write: Mutex::new(()),
        enabled: AtomicBool::new(false),
        generation: AtomicU64::new(0),
        looping: AtomicBool::new(false),
        status: Mutex::new(HuddleStatus::Off),
        sessions_by_pty: Mutex::new(HashMap::new()),
    });
    app.manage(Arc::clone(&huddle));
    huddle.apply_setting();
}

pub fn settings_changed(app: &AppHandle) {
    if let Some(huddle) = huddle(app) {
        huddle.apply_setting();
    }
}

pub fn status(app: &AppHandle) -> HuddleStatus {
    huddle(app).map(|huddle| huddle.status.lock().clone()).unwrap_or_default()
}

pub fn hooks_path(app: &AppHandle) -> Option<PathBuf> {
    let huddle = huddle(app)?;
    if !huddle.enabled.load(Ordering::SeqCst) || !crate::supervisor::runtime::hooks_served(app) {
        return None;
    }
    let _writing = huddle.hooks_write.lock();
    hooks::write_huddle_hooks(&huddle.dir()?, huddle.exe.as_ref()?, huddle.supervised())
        .map_err(|error| eprintln!("huddle: cannot write hooks: {error}"))
        .ok()
}

pub fn on_pty_input(app: &AppHandle, pty_id: &str, bytes: &[u8]) {
    if is_answer_key(bytes) {
        if let Some(huddle) = huddle(app) {
            huddle.book.settle_pty(pty_id);
        }
    }
}

pub async fn on_hook(app: &AppHandle, input: HuddleHookInput) -> Option<String> {
    let huddle = huddle(app)?;
    if let Some(pty_id) = &input.pty_id {
        huddle.sessions_by_pty.lock().insert(pty_id.clone(), input.session_id.clone());
    }
    if input.hook_event_name != "PermissionRequest" {
        huddle.book.settle_session(&input.session_id);
        return None;
    }
    let handled_by_app = input.has_supervisor_hooks
        && input.tool_name.as_deref() == Some(ASK_USER_QUESTION)
        && huddle.supervised();
    if handled_by_app || !huddle.running() {
        return None;
    }
    huddle.book.hold(input).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn active(id: &str, provider: Provider) -> ActiveSession {
        ActiveSession {
            session_id: id.into(),
            project_id: 1,
            project_name: "sklep-api".into(),
            title: format!("title-{id}"),
            activity: SessionActivity::Running,
            last_modified: 0,
            provider,
            running_agents: 0,
            total_agents: 0,
        }
    }

    fn card(session: &str, detail: HuddleDetail) -> HuddleCard {
        HuddleCard {
            id: format!("card-{session}"),
            session_id: session.into(),
            folder: "panel".into(),
            detail,
            suggestions: Vec::new(),
        }
    }

    #[test]
    fn only_live_claude_sessions_are_listed_and_a_card_sets_their_state() {
        let live = ["a", "b", "x"].map(String::from).into();
        let sessions = build_sessions(
            vec![
                active("a", Provider::Claude),
                active("b", Provider::Claude),
                active("closed", Provider::Claude),
                active("x", Provider::Codex),
            ],
            &live,
            &[
                card("b", HuddleDetail::Command { command: "ls".into(), notes: Vec::new() }),
                card("new", HuddleDetail::InSession { text: "plan".into() }),
            ],
        );
        let shown: Vec<_> = sessions
            .iter()
            .map(|s| (s.session_id.as_str(), s.project_name.as_str(), s.activity))
            .collect();
        assert_eq!(
            shown,
            vec![
                ("a", "sklep-api", SessionActivity::Running),
                ("b", "sklep-api", SessionActivity::WaitingTool),
                ("new", "panel", SessionActivity::WaitingUser),
            ]
        );
    }

    #[test]
    fn a_session_replaced_in_its_terminal_is_no_longer_live() {
        let by_pty = HashMap::from([("p1".to_string(), "new".to_string())]);
        let bound = [("old", "p1"), ("other", "p2")]
            .map(|(session, pty)| (session.to_string(), pty.to_string()));
        let live = live_sessions(&by_pty, bound.into_iter());
        assert_eq!(live, HashSet::from(["new".to_string(), "other".to_string()]));
    }

    #[test]
    fn only_enter_and_menu_digits_count_as_an_answer() {
        assert!(is_answer_key(b"\r"));
        assert!(is_answer_key(b"\x1b[B\r"));
        assert!(is_answer_key(b"2"));
        assert!(!is_answer_key(b"a"));
        assert!(!is_answer_key(b"\x1b[<35;12;5M"));
        assert!(!is_answer_key(b"\x1b[24;80R"));
        assert!(!is_answer_key(b""));
    }
}
