# Agent huddle: an experimental popup widget for permission prompts — design

Date: 2026-12-22 · App: `DesktopApp/` · Status: draft. Plan: `docs/superpowers/plans/2026-12-23-agent-huddle.md`.

Inspired by [Agent Huddle](https://github.com/helloaiwithalex-oss/agent-huddle) (MIT, macOS only): a
floating widget that lists Claude Code sessions and answers their permission prompts. This spec takes
the behaviour, not the code. If code is copied later, its MIT notice must come with it.

## Why

A session that asks for permission is shown today as a badge or a desktop notification. The user
still has to find the tab, read the prompt in the terminal and answer there. The prompt's content
(command, diff) is visible nowhere else.

## What AbeonCode already has

| Agent Huddle part | AbeonCode today | Gap |
|---|---|---|
| `hook.js` + local HTTP server + token | `abeoncode hook session` over a `0600` Unix socket (`supervisor/entry.rs`, `supervisor/ipc.rs`) | none |
| Hooks written to `~/.claude/settings.json` | `session-hooks.json` passed with `--settings` to our own sessions (`supervisor/workdir.rs`) | no `PermissionRequest`; file used only when the supervisor level is not Off |
| Holding a hook until the user clicks | `SupervisorCore::on_menu` with a oneshot and a drop guard | only for `AskUserQuestion` |
| Question card | `QuestionCard.tsx` | only when the supervisor is on |
| Session list with state | `ActiveSessionsPanel`, `buildActiveSessionRows` | state is guessed from the transcript; `waitingTool` appears after 30 s |
| Allow / Deny / Always | none in the UI; remote control types keys into the TUI (`remote/dispatch.rs`) | **the main gap** |
| Floating window | detached windows (`lib/windowMode.ts`) | no compact always-on-top window |

So the port is one new hook event and one widget window. No HTTP server, no Node script and no change
to the user's global settings are needed.

## Decisions agreed with the user

1. The floating widget is the feature. It behaves like a popup, not like a second app window.
2. The app's own handling of active sessions stays as it is. The widget only adds to it.
3. It ships as an experimental feature that the user turns on. It is off by default.

## Verified hook behaviour

The hooks documentation does not say how the terminal prompt and a waiting `PermissionRequest` hook
interact. Tested on 2026-12-22 with Claude Code 2.1.355, in throwaway sessions:

| Case | Result |
|---|---|
| Hook is waiting | The terminal prompt is shown and works at the same time |
| Hook returns `allow` | Tool runs, terminal prompt goes away |
| Hook returns `deny` with `message` | Tool does not run, Claude receives the message |
| Hook returns `allow` with a `setMode` entry from `permission_suggestions` | Tool runs, session switches to accept edits |
| `AskUserQuestion` | `PermissionRequest` fires; `updatedInput` with `answers` answers it |
| User picks Yes in the terminal | Tool runs, **the hook process keeps running** to its own end |
| User presses Esc or picks No in the terminal | The hook process did not reach its own end; an `Interrupt` event fires |

Consequences:

- Holding the hook is safe. The user never loses the terminal prompt, and a timeout costs nothing.
- Esc and No should clean up through the existing disconnect handling in `ipc::handle_connection`.
- A Yes in the terminal needs its own cleanup, otherwise a dead card stays on screen.
- The input has no `tool_use_id`, so a card cannot be matched exactly to a later tool event.

## Scope

- Claude sessions started by AbeonCode, in any window. Linux and macOS (`ipc` is `cfg(unix)`).
- Works at every supervisor level, including Off.
- In the main app: one switch in the settings. No new card in session tabs, no buttons in the sidebar.

### Non-goals

- Sessions started outside AbeonCode. They would need hooks in the user's global settings.
- Codex and OpenCode.
- Sounds and a live log of each session.
- Deciding permissions automatically. The supervisor does not see or answer these prompts.

## Isolation from the app

All widget logic lives in a new `huddle/` module. The widget reads the app's state and never writes it.

**Not changed:** `ActiveSessionsPanel`, `buildActiveSessionRows`, activity detection, attention badges,
desktop notifications, `QuestionCard`, tabs, `SupervisorCore`, its state and its snapshot.

**Touch points in existing code**, all inert with the switch off:

| Place | Change |
|---|---|
| Settings | the switch |
| `commands/pty.rs`, session start | with the switch on, pass the widget's hook file instead of the supervisor's |
| `supervisor/entry.rs`, `ipc.rs`, router | a new `huddle` hook channel, routed to the new module |
| PTY writes | one call telling the module that a session received input |
| `lib.rs` | start the module; the `huddle` subcommand |

Accepted consequences:

- The sidebar keeps its own timing, so for up to 30 s it may show „Pracuje” while the widget already
  shows a request.
- The existing desktop notification still appears if a prompt is not answered for about 6 s.

## Experimental switch

- Setting `huddleEnabled`, default `false`, in Ustawienia → Powiadomienia, in a new section
  „Eksperymentalne”: „Widżet sesji”, „Małe okno na wierzchu, w którym odpowiesz na prośby sesji.”
- Off means no `PermissionRequest` hook, no widget process and no change in behaviour.
- Turning it on starts the widget at once. Sessions already running need a restart, because hooks are
  read at spawn, and the setting's description says so.
- Turning it off closes the widget and releases held prompts back to the terminal.

## Held prompts

### Hook

- With the switch on, new sessions get `huddle-hooks.json`: the current supervisor groups, only when the
  level is not Off, plus the widget's own groups running `abeoncode hook huddle` on `PermissionRequest`
  (no matcher, timeout 600 s), `Stop` and `UserPromptSubmit`.
- `session-hooks.json` and its generator stay as they are. With the switch off, a session starts exactly
  as today.
- The `huddle` channel has its own read timeout, 590 s for `PermissionRequest`.
- The hook carries the PTY id from `ABEONCODE_PTY_ID`, so the module needs no session binding of its own.

### Backend: `huddle/permissions.rs`

A small `PermissionBook` with its own state. It shares nothing with the supervisor's questions, which run
through grace, hand-off and escalation.

- `on_permission(input)`: stores the prompt, sends it to the widget, waits on a oneshot for at most
  570 s, then returns an empty reply. A drop guard removes the entry, as `PendingMenu` does.
- The module has its own input and reply types. The reply is printed with
  `hookEventName: "PermissionRequest"` and a `decision` object.
- Prompts go to the widget as `PermissionCardView`:
  `{ id, sessionId, toolName, summary, detail, suggestions: string[], createdAt }`. `detail` is a
  tagged enum: `command`, `diff`, `question` or `json`.
- `answer(id, decision)`, where `decision` is `allow`, `deny`,
  `always { index }`, `answers { … }` or `release`.

`AskUserQuestion` arrives on this event too. If the supervisor level is not Off, reply empty at
once for sessions that were started with the supervisor's hooks, because the app already handles these
questions. With the level Off, the widget shows a `question`
card with no countdown.

### Security rules

- The backend keeps the original tool input and suggestions. The widget sends only an id and a
  suggestion index, never permission rules or tool input.
- `updatedInput` is sent only for `AskUserQuestion`.
- Only `allow` suggestions are offered. Each label states what is granted and for how long, based on
  `destination`: `session` is this session, the others write to a settings file.
- The production guard runs first, on `PreToolUse`. A blocked action never reaches a card, so Allow
  here cannot bypass a production approval.
- The card shows the full command, scrollable. It is never shortened without saying so, because the
  user approves what they see.
- The widget never takes keyboard focus when it pops up, so typing elsewhere cannot approve anything.
- Buttons ignore clicks for the first 400 ms after a card appears or changes, so a click meant for the
  window below does not land on Allow.

### Removing stale cards

A card goes away on the first of these:

1. The user answers it, or the hook client disconnects.
2. Enter or a digit is written to the session's PTY. This covers Yes in the terminal. It must also
   cover remote writes, which go through `remote/bridge.rs` and skip `pty_write`.
3. `Stop`, `UserPromptSubmit`, or PTY exit.
4. The 570 s limit.

Rule 2 can remove a card too early, for example when several prompts are open in one session. That is
the safe direction: the hook replies empty and the terminal prompt remains. A `PostToolUse` hook is
not used, because it would start a process on every tool call and fires only after the tool ends.

Known limit: if another hook of the user's decides the same prompt, the card stays until rule 3.

## Widget

### Behaviour

| State | What is shown |
|---|---|
| Quiet | A small capsule: one coloured dot per session |
| A session asks | A low card appears under the capsule: project, session title, the command, and below it „Zezwól” and „Odrzuć” |
| Several ask | One card is open. The others wait below it as one-line rows: dot, project, title, state. At most four rows, then „+N więcej” |
| Waiting row clicked | That request opens, the previous one goes back to waiting |
| Capsule clicked | The list of all sessions with project and state: „Pracuje”, „Czeka na zgodę”, „Ma pytanie”, „Czeka na Ciebie”. Clicking one opens its tab in the app |

- A new request never replaces the open card. It joins as a row at the bottom, and its dot blinks clearly for
  about 6 s in the row and in the capsule, then pulses slowly until the user opens or answers it. A
  request that was opened and put back stays lit without pulsing. With reduced motion on nothing blinks.
- An answered card shows „Wysyłanie…” until the app confirms it, then „Zezwolono” or „Odrzucono” (or „Już
  nieaktualne” when the prompt was gone) for about a second, then the oldest waiting request
  opens.
- All answer buttons ignore clicks for 400 ms after the open card changes, so a second click cannot approve
  the next request.
- Commands are shown in full and wrap. One longer than six lines is cut with „Pokaż całość”, and „Zezwól”
  stays off until it is opened.
- A file edit shows the file name and `+2 −1`. Clicking that opens the diff and the „always” options.
- Clicking the capsule folds the cards without answering. The terminal prompt still works.
- A `question` card has the options as buttons. A question with several parts or multi-select opens the
  session in the app instead, in the first version.
- The user drags it by the pill, also to another monitor. The monitor and the position on it are
  remembered and restored at the next start.
- If that monitor is disconnected, the widget moves to the primary one. The saved place is kept, so it
  goes back when the monitor returns.
- The card opens towards the inside of the screen, so it is never cut off at an edge or split between two
  monitors.

### Why a separate process

Under Wayland an app cannot pin its own window. Under X11 it can, and GNOME runs X11 apps through
XWayland. The backend choice (`GDK_BACKEND`) applies to a whole process, so the widget runs as its own
process and the main app stays on Wayland.

Checked on the development machine (GNOME Shell 43.9, Wayland session): XWayland is running and the
window manager advertises `_NET_WM_STATE_ABOVE`, `_NET_WM_STATE_STICKY` and
`_NET_WM_STATE_SKIP_TASKBAR`.

Tested on 2026-12-23 on that machine with one monitor: a real Tauri 2.11.2 window under
`GDK_BACKEND=x11`, built in an Ubuntu 22.04 container and run on the desktop. Position restore was
tested with an equivalent GTK 3 + WebKitGTK 4.1 window.

| Check | Result |
|---|---|
| Always on top, all workspaces, not in the taskbar | set on the real window |
| Focus | refused by the window; clicks still work |
| Set position, restore it after a restart | exact |
| Dragging | works |
| Memory | about 150 MB PSS for all its processes |
| Staying above a maximized Wayland window, dragging by hand, opening a session from the list | works, reported by the user on 2026-12-28 |
| A session started from the app window | hooks run and questions were answered; no command in that session waited for approval, so the permission card is still to be confirmed |
| Second monitor, macOS | open |

Details to keep:

- `outer_position()` read 36 px above the real position, so reading it and writing it back moves the
  window up each time. Keep the widget's own anchor and correct for the offset after a drag.
- `is_always_on_top()` returned false although the window had the flag. Do not rely on it.
- With plain GTK, "no focus on map" raised GNOME's attention flag. The Tauri settings did not.
- The page must be shown before it can measure its own size.

- The app starts `abeoncode huddle` with `GDK_BACKEND=x11`. The subcommand is handled in `run()` before
  the normal builder and must not register the single-instance plugin.
- Window: about 380 px wide, no decorations, transparent, always on top, on all workspaces, not in the
  taskbar, not focused on show. On macOS and X11 the same process runs without the variable.
- The app and the widget talk over the child's stdin and stdout, one JSON message per line: snapshots
  in; `answer` and `openSession` out. End of input means the widget exits.
- The widget has no database access, no PTY and no Tauri commands beyond its own.

**Do not route answers through `supervisor.sock`.** Any process of the same user can connect to it,
including a command run by an agent, which could then approve its own prompt. A private pipe between
parent and child has no such address to connect to.

Alternatives rejected:

| Option | Why not |
|---|---|
| Window in the main process | Cannot pin itself on GNOME Wayland; the user would do it by hand on every open |
| Whole app under XWayland | Changes every window, with a risk of blurry scaling |
| GNOME Shell extension | A second product to maintain |
| Desktop notification with Allow and Deny buttons | Supported here (`actions`), but long commands may be cut off, and the user must see all of what they approve |

If the widget cannot start (no XWayland, crash), the switch shows the reason and prompts are answered in
the terminal as today. It is restarted once, not in a loop.

Costs: a second WebKit process, about 150 MB in total; possible blur on displays with
fractional scaling.

## Order of work

0. Spike: done on one monitor, see above.
1. Hook, `PermissionBook`, tests.
2. Widget process, pipe, pill, permission card.
3. Session list, question cards, the settings switch.

If the widget proves useful, a card inside the session tab can be added later on the same backend.

## Later: remote control (separate decision)

The mobile app answers prompts by typing keys into the terminal (`APPROVE_KEYS`,
`APPROVE_ALWAYS_KEYS`), which depends on the order of menu items. In the test the menu had 4 items, not
the 3 the code comment assumes. With an open card, the bridge could answer through `PermissionBook`
and keep the keys as a fallback.

## Tests

- Hook file: `huddle-hooks.json` for each level; with the switch off, the start command and
  `session-hooks.json` are the same as today.
- Reply JSON for allow, deny, always and answers.
- `huddle/permissions.rs`: allow, deny and always reach the hook; an invalid index is refused; disconnect,
  PTY input, `Stop` and timeout remove the card and reply empty; two sessions do not affect each
  other; `AskUserQuestion` is skipped while the supervisor level is not Off.
- The existing supervisor and active-session tests pass without edits.
- A command blocked by the production guard creates no permission card.
- Pipe: malformed lines are ignored, an unknown id does nothing, a dead widget releases held prompts.
- Vitest: pill, card and list states, queue order, the 400 ms click guard, folding.
- Manual: allow, deny, always, Esc and terminal Yes against a real session. Repeat after larger
  Claude Code updates, since the parallel prompt is not documented.

## Open questions

1. **How often do sessions really ask?** With `skipPermissions` on there are no permission prompts, so
   the widget would show only questions and session state.
2. **Should it also announce finished sessions?** Recommendation: only change the tile's colour, so the
   popup keeps meaning „a decision is needed”.
