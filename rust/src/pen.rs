//! NOTE's pens as the pane draws them.

/// NOTE draws a pen of width `w` about `w × 0.0108` px wide at 1:1 (width 400 renders 13 px at 3×).
pub const PX_PER_UNIT: f32 = 0.0108;
/// A very fine or a very broad pen stays usable when zoomed: bounds of a full width, in page px.
const MIN_WIDTH_PAGE_PX: f32 = 1.0;
const MAX_WIDTH_PAGE_PX: f32 = 20.0 / 3.0;

/// The ink pen (SDK 1, firmware 16): its width follows pressure.
const PRESSURE_PENS: [i32; 2] = [1, 16];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pen {
    /// Full width at the drawing scale (px).
    pub width: f32,
    /// 0 black … 255 white.
    pub gray: u8,
    pub tapers: bool,
}

impl Pen {
    /// NOTE's pen (SDK or firmware `type` and `color` codes, `thickness` in NOTE's units) drawn at `scale` px per page px.
    pub fn of_note(kind: i32, color: i32, thickness: f32, scale: f32) -> Pen {
        let page_width = (thickness * PX_PER_UNIT).clamp(MIN_WIDTH_PAGE_PX, MAX_WIDTH_PAGE_PX);
        Pen { width: page_width * scale, gray: gray(color), tapers: PRESSURE_PENS.contains(&kind) }
    }

    /// Width at a MotionEvent-scale `pressure` (0..1).
    pub fn width_at(&self, pressure: f32) -> f32 {
        if self.tapers {
            self.width * ink_pen_taper(pressure)
        } else {
            self.width
        }
    }

    /// The firmware's size for this pen's full width, so the live ink matches what the pane draws.
    pub fn firmware_size(&self) -> i32 {
        (self.width / PX_PER_UNIT).round() as i32
    }
}

/// NOTE's pen in the firmware's own codes (nib, size, colour), as the ink daemon's pen transaction
/// takes it; `None` for a nib the firmware has no code for. Sizes pass through in NOTE's unit (its
/// calligraphy pen reports 2400 and writes as before when set back); an unknown colour is black.
pub fn firmware(kind: i32, width: i32, color: i32) -> Option<[i32; 3]> {
    // SDK codes (getPenInfo) → firmware codes; this host also reports the firmware codes themselves.
    let nib = match kind {
        1 | 16 => 16,  // ink pen
        10 => 10,      // fineliner → Needle
        11 => 11,      // marker
        14 | 15 => 15, // calligraphy
        _ => return None,
    };
    let color = match color {
        0x9D | -101 => -101,
        0xC9 | -102 => -102,
        0xFE => 254,
        _ => 0,
    };
    Some([nib, if width > 0 { width } else { CANVAS_SIZE }, color])
}

/// sn-canvas's default size, for a pen that reports none.
const CANVAS_SIZE: i32 = 1000;

/// Grey levels of NOTE's colours, by SDK code and by the firmware code this host may report (white is 0xFE in both).
fn gray(color: i32) -> u8 {
    match color {
        0x9D | -101 => 157,
        0xC9 | -102 => 201,
        0xFE => 254,
        _ => 0,
    }
}

/// NOTE's ink pen width as a share of full, measured from its renders of constant-pressure
/// strokes: 38% up to 500 of 4096, full from about 1700.
pub fn ink_pen_taper(pressure: f32) -> f32 {
    let p = (pressure * 4096.0).clamp(250.0, 4096.0);
    (0.38 + 0.62 * (p - 500.0) / 1200.0).clamp(0.38, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ink_pen_at_three_times_is_13_px_and_tapers() {
        let pen = Pen::of_note(16, 0, 400.0, 3.0);
        assert!((pen.width - 12.96).abs() < 0.01);
        assert!(pen.tapers);
        assert!((pen.width_at(0.05) - 0.38 * pen.width).abs() < 0.01);
        assert_eq!(pen.width_at(0.5), pen.width);
    }

    #[test]
    fn other_pens_keep_their_width() {
        let needle = Pen::of_note(10, 0, 200.0, 3.0);
        assert!(!needle.tapers);
        assert_eq!(needle.width_at(0.0), needle.width);
    }

    #[test]
    fn widths_stay_usable() {
        assert_eq!(Pen::of_note(10, 0, 1.0, 3.0).width, 3.0);
        assert_eq!(Pen::of_note(11, 0, 100_000.0, 3.0).width, 20.0);
    }

    #[test]
    fn greys_by_sdk_and_firmware_code() {
        assert_eq!(Pen::of_note(16, 0x9D, 400.0, 1.0).gray, Pen::of_note(16, -101, 400.0, 1.0).gray);
        assert_eq!(Pen::of_note(16, 0xC9, 400.0, 1.0).gray, 201);
        assert_eq!(Pen::of_note(16, 12345, 400.0, 1.0).gray, 0);
    }

    #[test]
    fn firmware_size_round_trips_the_width() {
        assert_eq!(Pen::of_note(16, 0, 400.0, 3.0).firmware_size(), 1200);
    }

    #[test]
    fn firmware_codes_of_note_pens() {
        assert_eq!(firmware(1, 400, 0), Some([16, 400, 0]));
        assert_eq!(firmware(14, 2400, 0x9D), Some([15, 2400, -101]));
        assert_eq!(firmware(15, 2400, -102), Some([15, 2400, -102]));
        assert_eq!(firmware(10, 0, 0xFE), Some([10, 1000, 254]));
        assert_eq!(firmware(11, 300, 12345), Some([11, 300, 0]));
        assert_eq!(firmware(4, 300, 0), None);
    }

    #[test]
    fn taper_matches_the_measured_curve() {
        assert_eq!(ink_pen_taper(0.0), 0.38);
        assert_eq!(ink_pen_taper(500.0 / 4096.0), 0.38);
        assert_eq!(ink_pen_taper(1.0), 1.0);
        assert!((ink_pen_taper(1100.0 / 4096.0) - 0.69).abs() < 0.001);
    }
}
