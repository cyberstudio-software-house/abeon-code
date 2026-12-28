use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub const DEFAULT_OFFSET_X: f64 = 24.0;
pub const DEFAULT_TOP: f64 = 48.0;
const SETTLE_TIME: Duration = Duration::from_millis(400);
const MAX_BIAS: f64 = 60.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Left,
    Right,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    pub monitor: Option<String>,
    pub side: Side,
    pub offset_x: f64,
    pub top: f64,
}

impl Default for Anchor {
    fn default() -> Self {
        Anchor { monitor: None, side: Side::Right, offset_x: DEFAULT_OFFSET_X, top: DEFAULT_TOP }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Area {
    pub name: Option<String>,
    pub primary: bool,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Area {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

fn fallback(areas: &[Area]) -> Option<&Area> {
    areas.iter().find(|area| area.primary).or_else(|| areas.first())
}

pub fn place(anchor: &Anchor, areas: &[Area], width: f64, height: f64) -> Option<(f64, f64)> {
    let area = areas
        .iter()
        .find(|area| anchor.monitor.is_some() && area.name == anchor.monitor)
        .or_else(|| fallback(areas))?;
    let x = match anchor.side {
        Side::Left => area.x + anchor.offset_x,
        Side::Right => area.x + area.width - anchor.offset_x - width,
    };
    let y = area.y + anchor.top;
    Some((
        x.min(area.x + area.width - width).max(area.x),
        y.min(area.y + area.height - height).max(area.y),
    ))
}

pub fn anchor_at(x: f64, y: f64, width: f64, areas: &[Area]) -> Option<Anchor> {
    let center = x + width / 2.0;
    let area = areas.iter().find(|area| area.contains(center, y)).or_else(|| fallback(areas))?;
    let left = (x - area.x).max(0.0);
    let right = (area.x + area.width - x - width).max(0.0);
    let (side, offset_x) = if left < right { (Side::Left, left) } else { (Side::Right, right) };
    Some(Anchor { monitor: area.name.clone(), side, offset_x, top: (y - area.y).max(0.0) })
}

pub struct Placement {
    pub anchor: Anchor,
    pub target: Option<(f64, f64)>,
    size: (f64, f64),
    bias: (f64, f64),
    screens: Vec<Area>,
    placed_at: Option<Instant>,
    resizing: bool,
    dragging: bool,
}

impl Placement {
    pub fn new(anchor: Anchor, size: (f64, f64)) -> Self {
        Placement {
            anchor,
            target: None,
            size,
            bias: (0.0, 0.0),
            screens: Vec::new(),
            placed_at: None,
            resizing: false,
            dragging: false,
        }
    }

    pub fn size(&self) -> (f64, f64) {
        self.size
    }

    pub fn resize(&mut self, size: (f64, f64), screens: Vec<Area>, now: Instant) {
        self.size = size;
        self.screens = screens;
        self.target = place(&self.anchor, &self.screens, size.0, size.1);
        self.placed_at = Some(now);
        self.resizing = true;
    }

    pub fn screens_changed(&self, screens: &[Area]) -> bool {
        self.screens != screens
    }

    pub fn resized(&mut self, width: f64, height: f64, now: Instant) -> Option<(f64, f64)> {
        let reached = (width - self.size.0).abs() < 1.0 && (height - self.size.1).abs() < 1.0;
        if !self.resizing || !reached {
            return None;
        }
        self.resizing = false;
        self.placed_at = Some(now);
        self.target
    }

    pub fn start_drag(&mut self) {
        self.dragging = true;
    }

    pub fn end_drag(&mut self) -> bool {
        std::mem::take(&mut self.dragging)
    }

    pub fn moved(&mut self, x: f64, y: f64, now: Instant) -> bool {
        if self.dragging {
            let anchor = anchor_at(x - self.bias.0, y - self.bias.1, self.size.0, &self.screens);
            let Some(anchor) = anchor else { return false };
            self.anchor = anchor;
            return true;
        }
        let settling = self.placed_at.is_some_and(|at| now.duration_since(at) < SETTLE_TIME);
        if let (true, Some(target)) = (settling, self.target) {
            let bias = (x - target.0, y - target.1);
            if bias.0.abs() <= MAX_BIAS && bias.1.abs() <= MAX_BIAS {
                self.bias = bias;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn areas() -> Vec<Area> {
        let area = |name: &str, primary, x, width, height| Area {
            name: Some(name.into()), primary, x, y: 0.0, width, height,
        };
        vec![area("eDP-1", true, 0.0, 1920.0, 1080.0), area("HDMI-1", false, 1920.0, 2560.0, 1440.0)]
    }

    #[test]
    fn the_nearer_edge_stays_fixed_when_the_widget_grows() {
        let areas = areas();
        let right = anchor_at(1700.0, 60.0, 100.0, &areas).unwrap();
        assert_eq!(right.side, Side::Right);
        assert_eq!(place(&right, &areas, 340.0, 200.0), Some((1460.0, 60.0)));
        let left = anchor_at(30.0, 60.0, 100.0, &areas).unwrap();
        assert_eq!(place(&left, &areas, 340.0, 200.0), Some((30.0, 60.0)));
    }

    #[test]
    fn a_second_monitor_is_remembered_and_the_primary_replaces_it_when_gone() {
        let areas = areas();
        let anchor = anchor_at(4200.0, 100.0, 100.0, &areas).unwrap();
        assert_eq!(anchor.monitor.as_deref(), Some("HDMI-1"));
        assert_eq!(place(&anchor, &areas, 100.0, 40.0), Some((4200.0, 100.0)));
        assert_eq!(place(&anchor, &areas[..1], 100.0, 40.0), Some((1640.0, 100.0)));
    }

    #[test]
    fn the_widget_never_leaves_the_screen() {
        let areas = areas();
        let low = anchor_at(-60.0, 1060.0, 100.0, &areas[..1]).unwrap();
        assert_eq!(place(&low, &areas[..1], 340.0, 400.0), Some((0.0, 680.0)));
        assert_eq!(place(&low, &[], 340.0, 400.0), None);
    }

    fn placed(now: Instant) -> Placement {
        let mut placement = Placement::new(Anchor::default(), (100.0, 40.0));
        placement.resize((100.0, 40.0), areas(), now);
        placement.moved(1796.0, 12.0, now);
        placement
    }

    #[test]
    fn a_pause_during_a_drag_does_not_lose_the_final_position() {
        let now = Instant::now();
        let mut placement = placed(now);
        placement.start_drag();
        assert!(placement.moved(300.0, 164.0, now + Duration::from_secs(1)));
        assert!(placement.moved(350.0, 164.0, now + Duration::from_secs(3)));
        assert!(placement.end_drag());
        assert_eq!(placement.anchor, Anchor {
            monitor: Some("eDP-1".into()), side: Side::Left, offset_x: 350.0, top: 200.0,
        });
    }

    #[test]
    fn moves_the_user_did_not_make_leave_the_anchor_alone() {
        let now = Instant::now();
        let mut placement = placed(now);
        placement.anchor = anchor_at(4200.0, 100.0, 100.0, &areas()).unwrap();
        let saved = placement.anchor.clone();
        assert!(!placement.moved(10.0, 10.0, now + Duration::from_secs(5)));
        let primary = areas()[..1].to_vec();
        assert!(placement.screens_changed(&primary));
        placement.resize((100.0, 40.0), primary, now);
        assert_eq!(placement.target, Some((1640.0, 100.0)));
        placement.resize((100.0, 40.0), areas(), now);
        assert_eq!(placement.target, Some((4200.0, 100.0)));
        assert_eq!(placement.anchor, saved);
    }

    #[test]
    fn the_position_is_repeated_once_after_the_requested_size_is_reached() {
        let now = Instant::now();
        let mut placement = placed(now);
        placement.resize((340.0, 200.0), areas(), now);
        assert_eq!(placement.resized(100.0, 40.0, now), None);
        assert_eq!(placement.resized(340.0, 200.0, now), placement.target);
        assert_eq!(placement.resized(340.0, 200.0, now), None);
    }
}
