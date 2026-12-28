use crate::domain::{Provider, ProviderLimits, RateLimitWindow};
use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::BufRead;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};

const SHORT_WINDOW_MINUTES: u64 = 300;
const WEEKLY_WINDOW_MINUTES: u64 = 7 * 24 * 60;
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const INIT_REQUEST: &str =
    r#"{"type":"control_request","request_id":"init","request":{"subtype":"initialize"}}"#;
const USAGE_REQUEST: &str =
    r#"{"type":"control_request","request_id":"usage","request":{"subtype":"get_usage"}}"#;

#[derive(Deserialize)]
struct ClaudeUsageResponse {
    rate_limits: Option<ClaudeLimits>,
}

#[derive(Deserialize)]
struct ClaudeLimits {
    five_hour: Option<ClaudeWindow>,
    seven_day: Option<ClaudeWindow>,
}

#[derive(Deserialize)]
struct ClaudeWindow {
    utilization: Option<f64>,
    utilization_precise: Option<f64>,
    resets_at: Option<String>,
}

fn parse_iso_timestamp(value: Option<&str>) -> Option<i64> {
    value
        .and_then(|timestamp| DateTime::parse_from_rfc3339(timestamp).ok())
        .map(|timestamp| timestamp.timestamp())
}

fn claude_window(value: Option<ClaudeWindow>, window_minutes: u64) -> Option<RateLimitWindow> {
    let window = value?;
    Some(RateLimitWindow {
        used_percent: window.utilization_precise.or(window.utilization)?,
        window_minutes,
        resets_at: parse_iso_timestamp(window.resets_at.as_deref()),
    })
}

pub fn parse_claude_usage(response: &Value) -> ProviderLimits {
    let Some(limits) = serde_json::from_value::<ClaudeUsageResponse>(response.clone())
        .ok()
        .and_then(|parsed| parsed.rate_limits)
    else {
        return ProviderLimits::default();
    };
    ProviderLimits {
        short_window: claude_window(limits.five_hour, SHORT_WINDOW_MINUTES),
        weekly: claude_window(limits.seven_day, WEEKLY_WINDOW_MINUTES),
    }
}

#[derive(Debug)]
enum ProbeStep {
    Send(&'static str),
    Done(ProviderLimits),
    Continue,
}

fn probe_step(line: &str) -> ProbeStep {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return ProbeStep::Continue;
    };
    if value.get("type").and_then(Value::as_str) != Some("control_response") {
        return ProbeStep::Continue;
    }
    let Some(response) = value.get("response") else {
        return ProbeStep::Continue;
    };
    let success = response.get("subtype").and_then(Value::as_str) == Some("success");
    match response.get("request_id").and_then(Value::as_str) {
        Some("init") if success => ProbeStep::Send(USAGE_REQUEST),
        Some("init") => ProbeStep::Done(ProviderLimits::default()),
        Some("usage") => ProbeStep::Done(
            response
                .get("response")
                .filter(|_| success)
                .map(parse_claude_usage)
                .unwrap_or_default(),
        ),
        _ => ProbeStep::Continue,
    }
}

pub async fn probe_claude_limits(
    binary: &Path,
    env: HashMap<String, String>,
    workdir: &Path,
) -> Option<ProviderLimits> {
    let mut child = tokio::process::Command::new(binary)
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .envs(env)
        .current_dir(workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let mut lines = tokio::io::BufReader::new(child.stdout.take()?).lines();
    let exchange = async {
        stdin.write_all(format!("{INIT_REQUEST}\n").as_bytes()).await.ok()?;
        while let Some(line) = lines.next_line().await.ok()? {
            match probe_step(&line) {
                ProbeStep::Send(request) => {
                    stdin.write_all(format!("{request}\n").as_bytes()).await.ok()?
                }
                ProbeStep::Done(limits) => return Some(limits),
                ProbeStep::Continue => {}
            }
        }
        None
    };
    let result = tokio::time::timeout(PROBE_TIMEOUT, exchange).await.ok().flatten();
    let _ = child.kill().await;
    result
}

fn codex_window(value: &Value) -> Option<RateLimitWindow> {
    Some(RateLimitWindow {
        used_percent: value.get("used_percent")?.as_f64()?,
        window_minutes: value.get("window_minutes")?.as_u64()?,
        resets_at: value.get("resets_at").and_then(Value::as_i64),
    })
}

fn classify_codex_window(limits: &mut ProviderLimits, window: RateLimitWindow) {
    if window.window_minutes >= WEEKLY_WINDOW_MINUTES {
        limits.weekly = Some(window);
    } else {
        limits.short_window = Some(window);
    }
}

pub fn parse_codex_limits<R: BufRead>(reader: R) -> ProviderLimits {
    let mut latest = None;
    for line in reader.lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(rate_limits) = value
            .get("payload")
            .and_then(|payload| payload.get("rate_limits"))
        else {
            continue;
        };
        let mut limits = ProviderLimits::default();
        for key in ["primary", "secondary"] {
            if let Some(window) = rate_limits.get(key).and_then(codex_window) {
                classify_codex_window(&mut limits, window);
            }
        }
        latest = Some(limits);
    }
    latest.unwrap_or_default()
}

fn codex_limits_root(home: &Path) -> ProviderLimits {
    let root = home.join(".codex").join("sessions");
    for session in crate::sessions::codex::reader::scan_sessions(&root) {
        let Ok(reader) = crate::sessions::codex::reader::open_lines(&session.path) else {
            continue;
        };
        let limits = parse_codex_limits(reader);
        if limits.short_window.is_some() || limits.weekly.is_some() {
            return limits;
        }
    }
    ProviderLimits::default()
}

pub fn read_provider_limits(home: &Path, provider: Provider) -> ProviderLimits {
    match provider {
        Provider::Claude => ProviderLimits::default(),
        Provider::Codex => codex_limits_root(home),
        Provider::Opencode => ProviderLimits::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Cursor;
    use tempfile::TempDir;

    #[test]
    fn parses_claude_get_usage_response() {
        let response: Value = serde_json::from_str(r#"{
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": {"utilization": 24, "utilization_precise": 23.6, "resets_at": "2026-09-15T10:00:00.837596+00:00"},
                "seven_day": {"utilization": 67, "resets_at": "2026-09-18T00:00:00+00:00"},
                "seven_day_opus": null
            }
        }"#).unwrap();

        let result = parse_claude_usage(&response);

        let short = result.short_window.unwrap();
        assert_eq!(short.used_percent, 23.6);
        assert_eq!(short.window_minutes, 300);
        assert_eq!(short.resets_at, Some(1_789_466_400));
        let weekly = result.weekly.unwrap();
        assert_eq!(weekly.used_percent, 67.0);
        assert_eq!(weekly.window_minutes, 10_080);
        assert_eq!(weekly.resets_at, Some(1_789_689_600));
    }

    #[test]
    fn claude_usage_without_rate_limits_is_empty() {
        let response: Value =
            serde_json::from_str(r#"{"rate_limits_available": false, "rate_limits": null}"#).unwrap();

        let result = parse_claude_usage(&response);

        assert!(result.short_window.is_none());
        assert!(result.weekly.is_none());
    }

    #[test]
    fn probe_asks_for_usage_after_initialize_and_stops_on_the_answer() {
        assert!(matches!(probe_step(r#"{"type":"system","subtype":"init"}"#), ProbeStep::Continue));
        assert!(matches!(probe_step("not-json"), ProbeStep::Continue));
        assert!(matches!(
            probe_step(r#"{"type":"control_response","response":{"subtype":"success","request_id":"init","response":{}}}"#),
            ProbeStep::Send(USAGE_REQUEST)
        ));
        let done = probe_step(
            r#"{"type":"control_response","response":{"subtype":"success","request_id":"usage","response":{"rate_limits":{"five_hour":{"utilization":2,"resets_at":null},"seven_day":null}}}}"#,
        );
        let ProbeStep::Done(limits) = done else { panic!("expected Done, got {done:?}") };
        assert_eq!(limits.short_window.unwrap().used_percent, 2.0);
        assert!(limits.weekly.is_none());
        let failed = probe_step(
            r#"{"type":"control_response","response":{"subtype":"error","request_id":"usage","error":"unknown subtype"}}"#,
        );
        assert!(matches!(failed, ProbeStep::Done(ref l) if l.short_window.is_none() && l.weekly.is_none()));
    }

    #[test]
    fn parses_latest_codex_rate_limit_event_and_classifies_windows() {
        let input = concat!(
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":11.0,"window_minutes":300,"resets_at":1789459200},"secondary":{"used_percent":30.0,"window_minutes":10080,"resets_at":1789678800}}}}"#,
            "\n",
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":24.0,"window_minutes":300,"resets_at":1789459300},"secondary":{"used_percent":67.0,"window_minutes":10080,"resets_at":1789678900}}}}"#,
        );

        let result = parse_codex_limits(Cursor::new(input));

        let short = result.short_window.unwrap();
        assert_eq!(short.used_percent, 24.0);
        assert_eq!(short.window_minutes, 300);
        assert_eq!(short.resets_at, Some(1_789_459_300));
        let weekly = result.weekly.unwrap();
        assert_eq!(weekly.used_percent, 67.0);
        assert_eq!(weekly.window_minutes, 10_080);
        assert_eq!(weekly.resets_at, Some(1_789_678_900));
    }

    #[test]
    fn ignores_malformed_codex_lines_and_missing_windows() {
        let input = concat!(
            "not-json\n",
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":14.0,"window_minutes":10080,"resets_at":1789974906},"secondary":null}}}"#,
        );

        let result = parse_codex_limits(Cursor::new(input));

        assert!(result.short_window.is_none());
        assert_eq!(result.weekly.unwrap().used_percent, 14.0);
    }

    #[test]
    fn reads_codex_limits_from_a_rollout() {
        let home = TempDir::new().unwrap();
        let directory = home
            .path()
            .join(".codex")
            .join("sessions")
            .join("2026")
            .join("09")
            .join("15");
        fs::create_dir_all(&directory).unwrap();
        let content = concat!(
            r#"{"type":"session_meta","payload":{"id":"abc","cwd":"/project"}}"#,
            "\n",
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":42.0,"window_minutes":300,"resets_at":1789459200},"secondary":{"used_percent":81.0,"window_minutes":10080,"resets_at":1789678800}}}}"#,
        );
        fs::write(directory.join("rollout-test.jsonl"), content).unwrap();

        let result = read_provider_limits(home.path(), Provider::Codex);

        assert_eq!(result.short_window.unwrap().used_percent, 42.0);
        assert_eq!(result.weekly.unwrap().used_percent, 81.0);
    }
}
