use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::domain::SessionActivity;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub enum HuddleLineKind {
    Added,
    Removed,
    Note,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleLine {
    pub kind: HuddleLineKind,
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HuddleDetail {
    Command { command: String, notes: Vec<String> },
    Edit { path: String, lines: Vec<HuddleLine> },
    Question { question: String, options: Vec<String> },
    Tool { name: String, input: String },
    InSession { text: String },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleCard {
    pub id: String,
    pub session_id: String,
    pub folder: String,
    pub detail: HuddleDetail,
    pub suggestions: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleSession {
    pub session_id: String,
    pub project_name: String,
    pub title: String,
    pub activity: SessionActivity,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleSnapshot {
    pub sessions: Vec<HuddleSession>,
    pub cards: Vec<HuddleCard>,
    pub theme: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleResult {
    pub id: String,
    pub applied: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HuddleUpdate {
    Snapshot(HuddleSnapshot),
    Result(HuddleResult),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(rename_all = "camelCase")]
pub struct HuddleOpenSession {
    pub session_id: String,
    pub pty_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HuddleDecision {
    Allow,
    Deny,
    Always { index: usize },
    Answer { index: usize },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum HuddleMessage {
    Answer { id: String, decision: HuddleDecision },
    OpenSession { session_id: String },
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, TS)]
#[ts(export, export_to = "../../src/types/")]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum HuddleStatus {
    #[default]
    Off,
    Running,
    Failed {
        reason: String,
    },
}
