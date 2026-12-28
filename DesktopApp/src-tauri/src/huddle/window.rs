use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use super::geometry::{Area, Placement, Side};
use crate::domain::huddle::{HuddleMessage, HuddleSnapshot, HuddleUpdate};

pub const SUBCOMMAND: &str = "huddle";
const LABEL: &str = "huddle";
const SNAPSHOT_EVENT: &str = "huddle:snapshot";
const RESULT_EVENT: &str = "huddle:result";
const SIDE_EVENT: &str = "huddle:side";
const POSITION_FILE: &str = "position.json";
const INITIAL_SIZE: (f64, f64) = (120.0, 36.0);
const MONITOR_CHECK_INTERVAL: Duration = Duration::from_secs(5);

struct Widget {
    snapshot: Mutex<Option<HuddleSnapshot>>,
    placement: Mutex<Placement>,
    position_file: PathBuf,
}

fn areas(window: &WebviewWindow) -> Vec<Area> {
    let primary = window.primary_monitor().ok().flatten().map(|monitor| *monitor.position());
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let position = monitor.work_area().position.to_logical::<f64>(scale);
            let size = monitor.work_area().size.to_logical::<f64>(scale);
            Area {
                name: monitor.name().cloned(),
                primary: primary == Some(*monitor.position()),
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect()
}

fn apply(window: &WebviewWindow, size: Option<(f64, f64)>) {
    let screens = areas(window);
    let widget = window.state::<Widget>();
    let mut placement = widget.placement.lock();
    let size = size.unwrap_or(placement.size());
    placement.resize(size, screens, Instant::now());
    let logical = LogicalSize::new(size.0, size.1);
    let _ = window.set_min_size(Some(logical));
    let _ = window.set_max_size(Some(logical));
    let _ = window.set_size(logical);
    move_to(window, placement.target);
}

fn move_to(window: &WebviewWindow, target: Option<(f64, f64)>) {
    if let Some((x, y)) = target {
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
}

fn resized(window: &WebviewWindow, size: PhysicalSize<u32>) {
    let size = size.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    let widget = window.state::<Widget>();
    let target = widget.placement.lock().resized(size.width, size.height, Instant::now());
    move_to(window, target);
}

fn moved(window: &WebviewWindow, position: PhysicalPosition<i32>) {
    let position = position.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    let widget = window.state::<Widget>();
    let anchor = {
        let mut placement = widget.placement.lock();
        if !placement.moved(position.x, position.y, Instant::now()) {
            return;
        }
        placement.anchor.clone()
    };
    if let Ok(body) = serde_json::to_vec(&anchor) {
        let _ = std::fs::write(&widget.position_file, body);
    }
}

fn watch_monitors(window: WebviewWindow) {
    loop {
        std::thread::sleep(MONITOR_CHECK_INTERVAL);
        let checked = window.clone();
        let _ = window.run_on_main_thread(move || {
            let screens = areas(&checked);
            let changed = checked.state::<Widget>().placement.lock().screens_changed(&screens);
            if changed && !screens.is_empty() {
                apply(&checked, None);
            }
        });
    }
}

#[tauri::command]
fn huddle_snapshot(widget: State<Widget>) -> Option<HuddleSnapshot> {
    widget.snapshot.lock().clone()
}

#[tauri::command]
fn huddle_side(widget: State<Widget>) -> Side {
    widget.placement.lock().anchor.side
}

#[tauri::command]
fn huddle_send(app: AppHandle, message: HuddleMessage) {
    let Ok(mut line) = serde_json::to_vec(&message) else { return };
    line.push(b'\n');
    let mut out = std::io::stdout().lock();
    if out.write_all(&line).and_then(|_| out.flush()).is_err() {
        app.exit(0);
    }
}

#[tauri::command]
fn huddle_resize(window: WebviewWindow, width: f64, height: f64) {
    apply(&window, Some((width.clamp(1.0, 2000.0), height.clamp(1.0, 2000.0))));
}

#[tauri::command]
fn huddle_drag(window: WebviewWindow, widget: State<Widget>) {
    widget.placement.lock().start_drag();
    let _ = window.start_dragging();
}

#[tauri::command]
fn huddle_drop(window: WebviewWindow, widget: State<Widget>) {
    let side = {
        let mut placement = widget.placement.lock();
        if !placement.end_drag() {
            return;
        }
        placement.anchor.side
    };
    apply(&window, None);
    let _ = window.emit(SIDE_EVENT, side);
}

fn read_snapshots(app: AppHandle) {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        match serde_json::from_str::<HuddleUpdate>(&line) {
            Ok(HuddleUpdate::Snapshot(snapshot)) => {
                *app.state::<Widget>().snapshot.lock() = Some(snapshot.clone());
                let _ = app.emit(SNAPSHOT_EVENT, snapshot);
            }
            Ok(HuddleUpdate::Result(result)) => {
                let _ = app.emit(RESULT_EVENT, result);
            }
            Err(error) => eprintln!("huddle: unreadable update: {error}"),
        }
    }
    app.exit(0);
}

fn open(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let dir = app.path().app_data_dir()?.join("huddle");
    std::fs::create_dir_all(&dir)?;
    let position_file = dir.join(POSITION_FILE);
    let anchor = std::fs::read(&position_file)
        .ok()
        .and_then(|body| serde_json::from_slice(&body).ok())
        .unwrap_or_default();
    app.manage(Widget {
        snapshot: Mutex::new(None),
        placement: Mutex::new(Placement::new(anchor, INITIAL_SIZE)),
        position_file,
    });
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("huddle.html".into()))
        .title("AbeonCode — sesje")
        .inner_size(INITIAL_SIZE.0, INITIAL_SIZE.1)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .data_directory(dir.join("webview"));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.transparent(true);
    let window = builder.build()?;
    apply(&window, None);
    let tracked = window.clone();
    window.on_window_event(move |event| {
        match event {
            WindowEvent::Moved(position) => moved(&tracked, *position),
            WindowEvent::Resized(size) => resized(&tracked, *size),
            _ => {}
        }
    });
    std::thread::spawn(move || watch_monitors(window));
    let handle = app.handle().clone();
    std::thread::spawn(move || read_snapshots(handle));
    Ok(())
}

pub fn try_run(args: &[String], context: impl FnOnce() -> tauri::Context) -> Option<i32> {
    if args.len() != 2 || args[1] != SUBCOMMAND {
        return None;
    }
    let mut context = context();
    context.config_mut().app.windows.clear();
    let outcome = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            huddle_snapshot,
            huddle_side,
            huddle_send,
            huddle_resize,
            huddle_drag,
            huddle_drop,
        ])
        .setup(open)
        .run(context);
    Some(match outcome {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("huddle: window failed: {error}");
            1
        }
    })
}
