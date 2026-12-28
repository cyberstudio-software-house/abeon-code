use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::domain::huddle::{HuddleCard, HuddleDecision, HuddleDetail, HuddleLine, HuddleLineKind};

const HOLD_TIMEOUT: Duration = Duration::from_secs(570);
const DENY_MESSAGE: &str = "Odrzucone przez użytkownika w widżecie AbeonCode.";
pub const ASK_USER_QUESTION: &str = "AskUserQuestion";
const EXIT_PLAN_MODE: &str = "ExitPlanMode";

#[derive(Deserialize, Debug, Clone, Default)]
pub struct HuddleHookInput {
    pub session_id: String,
    pub hook_event_name: String,
    pub cwd: Option<String>,
    pub tool_name: Option<String>,
    #[serde(default)]
    pub tool_input: Value,
    pub permission_suggestions: Option<Vec<Value>>,
    #[serde(skip)]
    pub pty_id: Option<String>,
    #[serde(skip)]
    pub has_supervisor_hooks: bool,
}

struct Held {
    card: HuddleCard,
    pty_id: Option<String>,
    input: Value,
    suggestions: Vec<Value>,
    reply: oneshot::Sender<Option<String>>,
}

type Changed = Box<dyn Fn() + Send + Sync>;

pub struct PermissionBook {
    held: Mutex<Vec<Held>>,
    changed: Changed,
}

struct HeldGuard {
    book: Arc<PermissionBook>,
    id: String,
}

impl Drop for HeldGuard {
    fn drop(&mut self) {
        self.book.release_where(|held| held.card.id == self.id);
    }
}

fn is_deceptive(c: char) -> bool {
    (c.is_control() && c != '\n' && c != '\t')
        || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

fn visible(text: &str) -> String {
    text.chars()
        .flat_map(|c| {
            let shown: Vec<char> = if is_deceptive(c) {
                c.escape_unicode().collect()
            } else {
                vec![c]
            };
            shown
        })
        .collect()
}

fn text_field<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn lines(rows: &[&str], kind: HuddleLineKind) -> Vec<HuddleLine> {
    rows.iter().map(|line| HuddleLine { kind, text: visible(line) }).collect()
}

fn note(text: &str) -> HuddleLine {
    HuddleLine { kind: HuddleLineKind::Note, text: text.into() }
}

fn written_lines(content: &str) -> Vec<HuddleLine> {
    let rows: Vec<&str> = content.strip_suffix('\n').unwrap_or(content).split('\n').collect();
    lines(&rows, HuddleLineKind::Added)
}

fn command_notes(input: &Value) -> Vec<String> {
    let Some(fields) = input.as_object() else { return Vec::new() };
    fields
        .iter()
        .filter(|(key, value)| {
            !matches!(key.as_str(), "command" | "description" | "timeout")
                && !matches!(value, Value::Null | Value::Bool(false))
        })
        .map(|(key, value)| match (key.as_str(), value) {
            ("dangerouslyDisableSandbox", Value::Bool(true)) => "Uruchomi się poza piaskownicą".to_string(),
            ("run_in_background", Value::Bool(true)) => "Będzie działać w tle".to_string(),
            _ => visible(&format!("{key}: {value}")),
        })
        .collect()
}

fn changed_lines(input: &Value) -> Vec<HuddleLine> {
    let old: Vec<&str> = text_field(input, "old_string").split('\n').collect();
    let new: Vec<&str> = text_field(input, "new_string").split('\n').collect();
    let start = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let end = old[start..]
        .iter()
        .rev()
        .zip(new[start..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let mut out = lines(&old[start..old.len() - end], HuddleLineKind::Removed);
    out.extend(lines(&new[start..new.len() - end], HuddleLineKind::Added));
    if !out.is_empty() && out.iter().all(|line| line.text.trim().is_empty()) {
        out.push(note("Zmiana dotyczy tylko pustych linii lub końca pliku."));
    }
    if input.get("replace_all").and_then(Value::as_bool) == Some(true) {
        out.push(note("Zmiana dotyczy wszystkich wystąpień w pliku."));
    }
    out
}

fn single_question(input: &Value) -> Option<(&str, Vec<&str>)> {
    let [question] = input.get("questions")?.as_array()?.as_slice() else {
        return None;
    };
    if question.get("multiSelect").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let options: Vec<&str> = question
        .get("options")?
        .as_array()?
        .iter()
        .filter_map(|option| option.get("label").and_then(Value::as_str))
        .collect();
    let text = question.get("question")?.as_str()?;
    (!options.is_empty()).then_some((text, options))
}

fn shown_path<'a>(path: &'a str, cwd: &str) -> &'a str {
    path.strip_prefix(cwd)
        .and_then(|rest| rest.strip_prefix('/'))
        .filter(|rest| !cwd.is_empty() && !rest.split('/').any(|part| part == ".."))
        .unwrap_or(path)
}

fn describe(tool: &str, input: &Value, cwd: &str) -> HuddleDetail {
    let path = visible(shown_path(text_field(input, "file_path"), cwd));
    let edit = |lines| HuddleDetail::Edit { path: path.clone(), lines };
    match tool {
        "Bash" => HuddleDetail::Command {
            command: visible(text_field(input, "command")),
            notes: command_notes(input),
        },
        "Edit" => edit(changed_lines(input)),
        "MultiEdit" => edit(
            input
                .get("edits")
                .and_then(Value::as_array)
                .map(|edits| edits.iter().flat_map(changed_lines).collect())
                .unwrap_or_default(),
        ),
        "Write" => edit(written_lines(text_field(input, "content"))),
        ASK_USER_QUESTION => match single_question(input) {
            Some((question, options)) => HuddleDetail::Question {
                question: visible(question),
                options: options.into_iter().map(visible).collect(),
            },
            None => HuddleDetail::InSession { text: "Claude ma kilka pytań.".into() },
        },
        EXIT_PLAN_MODE => HuddleDetail::InSession { text: "Claude przedstawił plan.".into() },
        _ => HuddleDetail::Tool {
            name: visible(tool),
            input: visible(&serde_json::to_string_pretty(input).unwrap_or_default()),
        },
    }
}

fn scope(suggestion: &Value) -> Option<&'static str> {
    match text_field(suggestion, "destination") {
        "session" => Some("w tej sesji"),
        "localSettings" => Some("na stałe w tym projekcie"),
        "projectSettings" => Some("na stałe w tym projekcie, dla całego zespołu"),
        "userSettings" => Some("na stałe we wszystkich projektach"),
        _ => None,
    }
}

fn rule_label(rule: &Value) -> Option<String> {
    let tool = rule.get("toolName")?.as_str()?;
    Some(match rule.get("ruleContent").and_then(Value::as_str) {
        Some(content) => format!("{tool}({content})"),
        None => tool.to_string(),
    })
}

fn suggestion_label(suggestion: &Value) -> Option<String> {
    let scope = scope(suggestion)?;
    let list = |key: &str| suggestion.get(key).and_then(Value::as_array);
    let subject = match text_field(suggestion, "type") {
        "addRules" if text_field(suggestion, "behavior") == "allow" => {
            let rules: Option<Vec<String>> = list("rules")?.iter().map(rule_label).collect();
            rules.filter(|rules| !rules.is_empty())?.join(", ")
        }
        "addDirectories" => {
            let paths: Option<Vec<&str>> = list("directories")?.iter().map(Value::as_str).collect();
            format!("dostęp do {}", paths.filter(|paths| !paths.is_empty())?.join(", "))
        }
        "setMode" if text_field(suggestion, "mode") == "acceptEdits" => "edycje plików".to_string(),
        _ => return None,
    };
    Some(visible(&format!("Zezwalaj {scope}: {subject}")))
}

fn permission_reply(decision: Value) -> String {
    json!({
        "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision }
    })
    .to_string()
}

fn build_reply(held: &Held, decision: &HuddleDecision) -> Result<String, String> {
    let approvable = !matches!(
        held.card.detail,
        HuddleDetail::Question { .. } | HuddleDetail::InSession { .. }
    );
    let decision = match decision {
        HuddleDecision::Deny => json!({ "behavior": "deny", "message": DENY_MESSAGE }),
        HuddleDecision::Allow if approvable => json!({ "behavior": "allow" }),
        HuddleDecision::Always { index } if approvable => {
            let suggestion = held.suggestions.get(*index).ok_or("nieznana opcja zgody")?;
            json!({ "behavior": "allow", "updatedPermissions": [suggestion] })
        }
        HuddleDecision::Answer { index } => {
            let (question, options) = single_question(&held.input)
                .filter(|_| matches!(held.card.detail, HuddleDetail::Question { .. }))
                .ok_or("ta prośba nie jest pytaniem")?;
            let answer = options.get(*index).ok_or("nieznana odpowiedź")?;
            let mut input = held.input.clone();
            input["answers"] = json!({ question: answer });
            json!({ "behavior": "allow", "updatedInput": input })
        }
        _ => return Err("na tę prośbę trzeba odpowiedzieć w sesji".into()),
    };
    Ok(permission_reply(decision))
}

impl PermissionBook {
    pub fn new(changed: Changed) -> Arc<PermissionBook> {
        Arc::new(PermissionBook { held: Mutex::new(Vec::new()), changed })
    }

    pub async fn hold(self: &Arc<Self>, input: HuddleHookInput) -> Option<String> {
        let (reply, receiver) = oneshot::channel();
        let (labels, suggestions) = input
            .permission_suggestions
            .unwrap_or_default()
            .into_iter()
            .filter_map(|suggestion| Some((suggestion_label(&suggestion)?, suggestion)))
            .unzip();
        let card = HuddleCard {
            id: Uuid::new_v4().to_string(),
            session_id: input.session_id,
            folder: input
                .cwd
                .as_deref()
                .and_then(|cwd| Path::new(cwd).file_name())
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            detail: describe(
                input.tool_name.as_deref().unwrap_or_default(),
                &input.tool_input,
                input.cwd.as_deref().unwrap_or_default(),
            ),
            suggestions: labels,
        };
        let _guard = HeldGuard { book: Arc::clone(self), id: card.id.clone() };
        self.held.lock().push(Held {
            card,
            pty_id: input.pty_id,
            input: input.tool_input,
            suggestions,
            reply,
        });
        (self.changed)();
        tokio::time::timeout(HOLD_TIMEOUT, receiver).await.ok()?.ok()?
    }

    pub fn answer(&self, id: &str, decision: &HuddleDecision) -> Result<(), String> {
        let (held, reply) = {
            let mut all = self.held.lock();
            let index = all
                .iter()
                .position(|held| held.card.id == id)
                .ok_or("ta prośba jest już nieaktualna")?;
            let reply = build_reply(&all[index], decision)?;
            (all.remove(index), reply)
        };
        let sent = held.reply.send(Some(reply));
        (self.changed)();
        sent.map_err(|_| "sesja już nie czeka na odpowiedź".to_string())
    }

    fn release_where(&self, selected: impl Fn(&Held) -> bool) {
        let released: Vec<Held> = {
            let mut all = self.held.lock();
            let (out, kept) = std::mem::take(&mut *all).into_iter().partition(selected);
            *all = kept;
            out
        };
        if released.is_empty() {
            return;
        }
        for held in released {
            let _ = held.reply.send(None);
        }
        (self.changed)();
    }

    pub fn settle_session(&self, session_id: &str) {
        self.release_where(|held| held.card.session_id == session_id);
    }

    pub fn settle_pty(&self, pty_id: &str) {
        self.release_where(|held| held.pty_id.as_deref() == Some(pty_id));
    }

    pub fn settle_closed(&self, is_open: impl Fn(&str) -> bool) {
        self.release_where(|held| held.pty_id.as_deref().is_some_and(|pty_id| !is_open(pty_id)));
    }

    pub fn release_all(&self) {
        self.release_where(|_| true);
    }

    pub fn cards(&self) -> Vec<HuddleCard> {
        self.held.lock().iter().map(|held| held.card.clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> Arc<PermissionBook> {
        PermissionBook::new(Box::new(|| {}))
    }

    fn input(session: &str, tool: &str, tool_input: Value) -> HuddleHookInput {
        HuddleHookInput {
            session_id: session.into(),
            hook_event_name: "PermissionRequest".into(),
            cwd: Some("/work/sklep-api".into()),
            tool_name: Some(tool.into()),
            tool_input,
            permission_suggestions: None,
            pty_id: Some(format!("pty-{session}")),
            has_supervisor_hooks: false,
        }
    }

    fn bash(session: &str) -> HuddleHookInput {
        input(session, "Bash", json!({ "command": "npm test" }))
    }

    fn question() -> Value {
        json!({ "questions": [{
            "question": "Który kolor?", "header": "Kolor", "multiSelect": false,
            "options": [{ "label": "Czerwony" }, { "label": "Zielony" }]
        }] })
    }

    async fn start(
        book: &Arc<PermissionBook>,
        input: HuddleHookInput,
    ) -> (HuddleCard, tokio::task::JoinHandle<Option<String>>) {
        let before = book.cards().len();
        let holder = Arc::clone(book);
        let task = tokio::spawn(async move { holder.hold(input).await });
        while book.cards().len() == before {
            tokio::task::yield_now().await;
        }
        (book.cards().pop().unwrap(), task)
    }

    async fn decide(input: HuddleHookInput, decision: HuddleDecision) -> Value {
        let book = book();
        let (card, task) = start(&book, input).await;
        book.answer(&card.id, &decision).unwrap();
        assert!(book.cards().is_empty());
        let reply: Value = serde_json::from_str(&task.await.unwrap().unwrap()).unwrap();
        assert_eq!(reply["hookSpecificOutput"]["hookEventName"], "PermissionRequest");
        reply["hookSpecificOutput"]["decision"].clone()
    }

    #[tokio::test]
    async fn allow_and_deny_reach_the_hook() {
        assert_eq!(decide(bash("s"), HuddleDecision::Allow).await, json!({ "behavior": "allow" }));
        let denied = decide(bash("s"), HuddleDecision::Deny).await;
        assert_eq!(denied["behavior"], "deny");
        assert_eq!(denied["message"], DENY_MESSAGE);
    }

    #[tokio::test]
    async fn only_understood_allow_suggestions_are_offered_and_echoed() {
        let mode = json!({ "type": "setMode", "mode": "acceptEdits", "destination": "session" });
        let rules = json!({ "type": "addRules", "behavior": "allow", "destination": "localSettings",
            "rules": [{ "toolName": "Bash", "ruleContent": "npm test:*" }] });
        let mut request = bash("s");
        request.permission_suggestions = Some(vec![
            json!({ "type": "addRules", "behavior": "deny", "destination": "session", "rules": [{ "toolName": "Bash" }] }),
            json!({ "type": "setMode", "mode": "bypassPermissions", "destination": "session" }),
            mode,
            json!({ "type": "addDirectories", "directories": ["/x"], "destination": "elsewhere" }),
            rules.clone(),
        ]);
        let shared = book();
        let (card, _task) = start(&shared, request.clone()).await;
        assert_eq!(
            card.suggestions,
            vec![
                "Zezwalaj w tej sesji: edycje plików",
                "Zezwalaj na stałe w tym projekcie: Bash(npm test:*)",
            ]
        );
        let decision = decide(request, HuddleDecision::Always { index: 1 }).await;
        assert_eq!(decision["updatedPermissions"], json!([rules]));
    }

    #[tokio::test]
    async fn a_question_is_answered_with_its_original_input() {
        let decision = decide(input("s", ASK_USER_QUESTION, question()), HuddleDecision::Answer { index: 1 }).await;
        assert_eq!(decision["updatedInput"]["answers"]["Który kolor?"], "Zielony");
        assert_eq!(decision["updatedInput"]["questions"], question()["questions"]);
    }

    #[tokio::test]
    async fn invalid_decisions_change_nothing() {
        let book = book();
        let (command, _first) = start(&book, bash("a")).await;
        let (asked, _second) = start(&book, input("b", ASK_USER_QUESTION, question())).await;
        let (plan, _third) = start(&book, input("c", EXIT_PLAN_MODE, json!({ "plan": "x" }))).await;
        assert!(book.answer("ghost", &HuddleDecision::Allow).is_err());
        assert!(book.answer(&command.id, &HuddleDecision::Always { index: 0 }).is_err());
        assert!(book.answer(&command.id, &HuddleDecision::Answer { index: 0 }).is_err());
        assert!(book.answer(&asked.id, &HuddleDecision::Allow).is_err());
        assert!(book.answer(&asked.id, &HuddleDecision::Answer { index: 2 }).is_err());
        assert!(book.answer(&plan.id, &HuddleDecision::Allow).is_err());
        assert_eq!(book.cards().len(), 3);
    }

    #[tokio::test]
    async fn settling_releases_only_the_matching_session() {
        let book = book();
        let (_, first) = start(&book, bash("a")).await;
        let (_, second) = start(&book, bash("b")).await;
        let (_, third) = start(&book, bash("c")).await;
        book.settle_pty("pty-a");
        assert_eq!(first.await.unwrap(), None);
        book.settle_session("b");
        assert_eq!(second.await.unwrap(), None);
        assert_eq!(book.cards().len(), 1);
        book.release_all();
        assert_eq!(third.await.unwrap(), None);
    }

    #[tokio::test]
    async fn an_abandoned_hook_removes_its_card() {
        let book = book();
        let (_, task) = start(&book, bash("a")).await;
        task.abort();
        let _ = task.await;
        assert!(book.cards().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_prompt_nobody_answers_goes_back_to_the_terminal() {
        let book = book();
        assert_eq!(book.hold(bash("a")).await, None);
        assert!(book.cards().is_empty());
    }

    #[test]
    fn edits_show_only_the_changed_lines() {
        let detail = describe("Edit", &json!({
            "file_path": "/w/a.ts", "old_string": "a\nb\nc", "new_string": "a\nx\ny\nc", "replace_all": true
        }), "/w");
        let HuddleDetail::Edit { path, lines } = detail else { panic!("expected an edit") };
        assert_eq!(path, "a.ts");
        let shown: Vec<(HuddleLineKind, &str)> = lines.iter().map(|line| (line.kind, line.text.as_str())).collect();
        assert_eq!(shown[..3], [
            (HuddleLineKind::Removed, "b"),
            (HuddleLineKind::Added, "x"),
            (HuddleLineKind::Added, "y"),
        ]);
        assert_eq!(shown[3].0, HuddleLineKind::Note);
    }

    #[test]
    fn only_paths_inside_the_working_directory_are_shortened() {
        assert_eq!(shown_path("/w/src/a.ts", "/w"), "src/a.ts");
        assert_eq!(shown_path("/work/a.ts", "/w"), "/work/a.ts");
        assert_eq!(shown_path("/w/../etc/x", "/w"), "/w/../etc/x");
        assert_eq!(shown_path("/etc/x", ""), "/etc/x");
    }

    #[test]
    fn command_flags_are_shown() {
        let detail = describe("Bash", &json!({
            "command": "npm install", "description": "Install", "timeout": 1000,
            "dangerouslyDisableSandbox": true, "run_in_background": false, "shell": "zsh"
        }), "");
        let HuddleDetail::Command { notes, .. } = detail else { panic!("expected a command") };
        assert_eq!(notes, vec!["Uruchomi się poza piaskownicą", "shell: \"zsh\""]);
    }

    #[test]
    fn line_ending_changes_are_never_shown_as_nothing() {
        let shown = |old: &str, new: &str| {
            changed_lines(&json!({ "old_string": old, "new_string": new }))
                .into_iter()
                .map(|line| (line.kind, line.text))
                .collect::<Vec<_>>()
        };
        assert_eq!(shown("a\r\n", "a\n"), vec![
            (HuddleLineKind::Removed, "a\\u{d}".to_string()),
            (HuddleLineKind::Added, "a".to_string()),
        ]);
        let trailing = shown("a\n", "a");
        assert_eq!(trailing[0], (HuddleLineKind::Removed, String::new()));
        assert_eq!(trailing[1].0, HuddleLineKind::Note);
    }

    #[tokio::test]
    async fn cards_of_closed_terminals_are_released() {
        let book = book();
        let (_, closed) = start(&book, bash("a")).await;
        let (_, _open) = start(&book, bash("b")).await;
        book.settle_closed(|pty_id| pty_id == "pty-b");
        assert_eq!(closed.await.unwrap(), None);
        assert_eq!(book.cards().len(), 1);
    }

    #[test]
    fn hidden_characters_in_a_command_are_shown() {
        let detail = describe("Bash", &json!({ "command": "ls \u{202e}x\r\necho \u{200b}ż" }), "");
        assert_eq!(
            detail,
            HuddleDetail::Command {
                command: "ls \\u{202e}x\\u{d}\necho \\u{200b}ż".into(),
                notes: Vec::new(),
            }
        );
    }

    #[test]
    fn questions_the_widget_cannot_answer_open_the_session() {
        let mut several = question();
        several["questions"][0]["multiSelect"] = json!(true);
        assert!(matches!(describe(ASK_USER_QUESTION, &several, ""), HuddleDetail::InSession { .. }));
        assert!(matches!(describe("mcp__db__run", &json!({ "sql": "x" }), ""), HuddleDetail::Tool { .. }));
    }
}
