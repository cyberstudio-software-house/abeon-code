use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

use super::Huddle;
use crate::domain::huddle::{HuddleMessage, HuddleSnapshot, HuddleStatus, HuddleUpdate};

const REFRESH_INTERVAL: Duration = Duration::from_secs(3);
const STABLE_RUN: Duration = Duration::from_secs(60);
const MAX_QUICK_FAILURES: u32 = 2;
const REASON_NO_X11: &str = "Brak XWayland, widżet nie może się wyświetlić.";
const REASON_EXITED: &str = "Widżet zamknął się nieoczekiwanie.";

fn parse_message(line: &str) -> Option<HuddleMessage> {
    serde_json::from_str(line.trim()).ok()
}

fn spawn_widget(exe: Option<&Path>) -> Result<Child, String> {
    let exe = exe.ok_or(REASON_EXITED)?;
    let mut command = Command::new(exe);
    command
        .arg(super::window::SUBCOMMAND)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("DISPLAY").is_none_or(|display| display.is_empty()) {
            return Err(REASON_NO_X11.into());
        }
        command.env("GDK_BACKEND", "x11");
    }
    command.spawn().map_err(|error| error.to_string())
}

async fn snapshot(huddle: &Arc<Huddle>) -> Option<HuddleSnapshot> {
    let huddle = Arc::clone(huddle);
    tokio::task::spawn_blocking(move || huddle.snapshot()).await.ok()
}

async fn send(stdin: &mut ChildStdin, update: &HuddleUpdate) -> bool {
    let Ok(mut line) = serde_json::to_vec(update) else { return true };
    line.push(b'\n');
    stdin.write_all(&line).await.is_ok()
}

async fn serve(huddle: &Arc<Huddle>, child: &mut Child, generation: u64) {
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return;
    };
    let mut lines = BufReader::new(stdout).lines();
    let mut interval = tokio::time::interval(REFRESH_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut sent: Option<HuddleSnapshot> = None;
    while huddle.generation.load(Ordering::SeqCst) == generation {
        tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(line)) => {
                    let result = parse_message(&line).and_then(|message| huddle.handle(message));
                    if let Some(result) = result {
                        if !send(&mut stdin, &HuddleUpdate::Result(result)).await {
                            return;
                        }
                    }
                    continue;
                }
                _ => return,
            },
            _ = huddle.wake.notified() => {}
            _ = interval.tick() => {}
        }
        let Some(next) = snapshot(huddle).await.filter(|next| sent.as_ref() != Some(next)) else {
            continue;
        };
        let update = HuddleUpdate::Snapshot(next.clone());
        if !send(&mut stdin, &update).await {
            return;
        }
        sent = Some(next);
    }
}

pub(super) async fn run(huddle: Arc<Huddle>) {
    let mut quick_failures = 0;
    loop {
        if !huddle.enabled.load(Ordering::SeqCst) {
            huddle.looping.store(false, Ordering::SeqCst);
            if huddle.enabled.load(Ordering::SeqCst) && !huddle.looping.swap(true, Ordering::SeqCst) {
                continue;
            }
            return;
        }
        let generation = huddle.generation.load(Ordering::SeqCst);
        let started = tokio::time::Instant::now();
        let reason = match spawn_widget(huddle.exe.as_deref()) {
            Ok(mut child) => {
                huddle.set_status(HuddleStatus::Running);
                serve(&huddle, &mut child, generation).await;
                let _ = child.kill().await;
                REASON_EXITED.to_string()
            }
            Err(reason) => {
                quick_failures = MAX_QUICK_FAILURES;
                reason
            }
        };
        if huddle.generation.load(Ordering::SeqCst) != generation {
            huddle.set_status(HuddleStatus::Off);
            huddle.book.release_all();
            quick_failures = 0;
            continue;
        }
        huddle.set_status(HuddleStatus::Failed { reason });
        huddle.book.release_all();
        quick_failures = if started.elapsed() > STABLE_RUN { 1 } else { quick_failures + 1 };
        if quick_failures >= MAX_QUICK_FAILURES {
            huddle.looping.store(false, Ordering::SeqCst);
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::huddle::HuddleDecision;

    #[test]
    fn messages_are_parsed_and_noise_is_ignored() {
        assert_eq!(
            parse_message(r#"{"type":"answer","id":"c1","decision":{"type":"always","index":1}}"#),
            Some(HuddleMessage::Answer { id: "c1".into(), decision: HuddleDecision::Always { index: 1 } })
        );
        assert_eq!(
            parse_message(r#"{"type":"openSession","sessionId":"s1"}"#),
            Some(HuddleMessage::OpenSession { session_id: "s1".into() })
        );
        for noise in ["", "Gtk-WARNING", "{}", r#"{"type":"answer","id":"c1"}"#] {
            assert_eq!(parse_message(noise), None, "{noise}");
        }
    }
}
