//! Draws a view of the page: its template, then its strokes, anti-aliased.

use crate::pen::Pen;
use crate::template::Template;
use tiny_skia::{Color, FillRule, LineCap, LineJoin, Paint, PathBuilder, PixmapMut, Stroke, Transform};

/// A stroke record: `[n, type, color, thickness]`, then `n` triples `x, y, pressure` (pressure 0..1).
pub const HEADER: usize = 4;

/// One stroke borrowed from a record buffer.
#[derive(Debug, PartialEq)]
pub struct Record<'a> {
    pub kind: i32,
    pub color: i32,
    pub thickness: f32,
    /// `[x, y, pressure]`.
    pub points: &'a [[f32; 3]],
}

/// The well-formed records in `buf`; parsing stops at the first malformed one.
pub fn records(buf: &[f32]) -> impl Iterator<Item = Record<'_>> {
    let mut rest = buf;
    std::iter::from_fn(move || {
        let (head, tail) = rest.split_at_checked(HEADER)?;
        let n = head[0];
        if !(n >= 1.0 && n.fract() == 0.0) {
            return None;
        }
        let (points, next) = tail.split_at_checked(n as usize * 3)?;
        rest = next;
        Some(Record { kind: head[1] as i32, color: head[2] as i32, thickness: head[3], points: points.as_chunks().0 })
    })
}

/// A stroke of the page, kept with its bounds so that views it is out of can skip it.
pub struct Ink {
    kind: i32,
    color: i32,
    thickness: f32,
    points: Box<[[f32; 3]]>,
    min: [f32; 2],
    max: [f32; 2],
}

/// Page px within which two reads of the same stroke agree (as `sameStroke` in transform.ts).
const SAME_STROKE: f32 = 1.5;

impl Ink {
    fn of(r: Record) -> Ink {
        let fold =
            |f: fn(f32, f32) -> f32, from: f32| r.points.iter().fold([from; 2], |m, p| [f(m[0], p[0]), f(m[1], p[1])]);
        let (min, max) = (fold(f32::min, f32::INFINITY), fold(f32::max, f32::NEG_INFINITY));
        Ink { kind: r.kind, color: r.color, thickness: r.thickness, points: r.points.into(), min, max }
    }

    pub fn all(records_buf: &[f32]) -> Vec<Ink> {
        records(records_buf).map(Ink::of).collect()
    }

    /// Equally long, with the same ends.
    pub fn is_same(&self, other: &Ink) -> bool {
        let near = |a: Option<&[f32; 3]>, b: Option<&[f32; 3]>| {
            a.zip(b).is_some_and(|(a, b)| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()) <= SAME_STROKE)
        };
        self.points.len() == other.points.len()
            && near(self.points.first(), other.points.first())
            && near(self.points.last(), other.points.last())
    }
}

/// Which part of the page a pixmap shows: page `(x, y)` lands at `((x - left) × scale, (y - top) × scale)`.
#[derive(Debug, Clone, Copy)]
pub struct View {
    pub scale: f32,
    pub left: f32,
    pub top: f32,
}

impl View {
    fn px(self, x: f32, y: f32) -> (f32, f32) {
        ((x - self.left) * self.scale, (y - self.top) * self.scale)
    }
}

type Sample = ((f32, f32), f32);

/// The `template` (white without one) and the strokes seen through `view`, over the whole pixmap.
pub fn draw<'a>(
    pixmap: &mut PixmapMut,
    view: View,
    template: Option<&Template>,
    strokes: impl IntoIterator<Item = &'a Ink>,
) {
    match template {
        Some(t) => t.paint(pixmap, view),
        None => pixmap.fill(Color::WHITE),
    }
    strokes.into_iter().for_each(|ink| draw_ink(pixmap, view, ink));
}

/// One stroke, its pen at `view.scale`, if the view shows any of it.
pub fn draw_ink(pixmap: &mut PixmapMut, view: View, ink: &Ink) {
    let pen = Pen::of_note(ink.kind, ink.color, ink.thickness, view.scale);
    let (x0, y0) = view.px(ink.min[0], ink.min[1]);
    let (x1, y1) = view.px(ink.max[0], ink.max[1]);
    let (w, h) = (pixmap.width() as f32 + pen.width, pixmap.height() as f32 + pen.width);
    // By bounds: a long straight line may cross the view with no point in it.
    if x1 >= -pen.width && y1 >= -pen.width && x0 <= w && y0 <= h {
        draw_stroke(pixmap, &pen, &smooth(ink, view));
    }
}

/// Points closer together than this (px) can't be told apart.
const MIN_STEP: f32 = 0.6;

/// A stroke's points in px: no denser than the screen shows, and, where zooming would show the page's
/// sampling as kinks, rounded off.
fn smooth(ink: &Ink, view: View) -> Vec<Sample> {
    let mut pts: Vec<Sample> = Vec::with_capacity(ink.points.len());
    let mut length = 0.0;
    for (i, &[x, y, p]) in ink.points.iter().enumerate() {
        let at = view.px(x, y);
        if let Some(&((px, py), _)) = pts.last() {
            let step = (at.0 - px).hypot(at.1 - py);
            if step < MIN_STEP && i + 1 < ink.points.len() {
                continue;
            }
            length += step;
        }
        pts.push((at, p));
    }
    let step = length / pts.len().max(2) as f32;
    let rounds = if view.scale <= 1.0 || step < 1.5 {
        0
    } else if step < 2.5 {
        1
    } else {
        2
    };
    (0..rounds).fold(pts, |pts, _| chaikin(&pts))
}

/// One round of Chaikin's corner cutting (each segment's quarter points), the ends kept.
fn chaikin(pts: &[Sample]) -> Vec<Sample> {
    let lerp = |((ax, ay), ap): Sample, ((bx, by), bp): Sample, t: f32| {
        ((ax + (bx - ax) * t, ay + (by - ay) * t), ap + (bp - ap) * t)
    };
    let (Some(&first), Some(&last)) = (pts.first(), pts.last()) else { return Vec::new() };
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let inner = pts.windows(2).flat_map(|seg| [lerp(seg[0], seg[1], 0.25), lerp(seg[0], seg[1], 0.75)]);
    std::iter::once(first).chain(inner).chain(std::iter::once(last)).collect()
}

/// A dot for a single point; a round-joined line for a constant width; otherwise a filled outline.
fn draw_stroke(pixmap: &mut PixmapMut, pen: &Pen, pts: &[Sample]) {
    let paint = paint(pen.gray);
    match pts {
        [] => {}
        [((x, y), p)] => {
            if let Some(dot) = PathBuilder::from_circle(*x, *y, pen.width_at(*p) / 2.0) {
                pixmap.fill_path(&dot, &paint, FillRule::Winding, Transform::identity(), None);
            }
        }
        // One path for a constant width: no overdraw at the joins.
        _ if !pen.tapers => stroke_line(pixmap, &paint, pen.width, &pts.iter().map(|&(xy, _)| xy).collect::<Vec<_>>()),
        _ => fill_tapered(pixmap, &paint, &pts.iter().map(|&(xy, p)| (xy, pen.width_at(p))).collect::<Vec<_>>()),
    }
}

/// A stroke whose width varies along it, as one smooth shape: each point offset both ways along the
/// normal of its neighbours' chord by half its width, the ends rounded. (Separate round-capped
/// segments of different widths would bead at every joint.)
fn fill_tapered(pixmap: &mut PixmapMut, paint: &Paint, pts: &[Sample]) {
    let n = pts.len();
    let mut normal = (0.0, 1.0);
    let (mut left, mut right) = (Vec::with_capacity(n), Vec::with_capacity(n));
    for i in 0..n {
        let ((px, py), w) = pts[i];
        let ((ax, ay), _) = pts[i.saturating_sub(1)];
        let ((bx, by), _) = pts[(i + 1).min(n - 1)];
        let (dx, dy) = (bx - ax, by - ay);
        let len = dx.hypot(dy);
        if len > f32::EPSILON {
            normal = (-dy / len, dx / len);
        }
        let (ox, oy) = (normal.0 * w / 2.0, normal.1 * w / 2.0);
        left.push((px + ox, py + oy));
        right.push((px - ox, py - oy));
    }
    let mut pb = PathBuilder::new();
    pb.move_to(left[0].0, left[0].1);
    left[1..].iter().chain(right.iter().rev()).for_each(|&(x, y)| pb.line_to(x, y));
    pb.close();
    // Ends filled on their own: in one path their winding could cancel the outline's.
    let ends = [pts[0], pts[n - 1]].map(|((x, y), w)| PathBuilder::from_circle(x, y, w / 2.0));
    for path in std::iter::once(pb.finish()).chain(ends).flatten() {
        pixmap.fill_path(&path, paint, FillRule::Winding, Transform::identity(), None);
    }
}

fn stroke_line(pixmap: &mut PixmapMut, paint: &Paint, width: f32, pts: &[(f32, f32)]) {
    let mut pb = PathBuilder::new();
    let Some(&(x0, y0)) = pts.first() else { return };
    pb.move_to(x0, y0);
    pts[1..].iter().for_each(|&(x, y)| pb.line_to(x, y));
    if let Some(path) = pb.finish() {
        let stroke = Stroke { width, line_cap: LineCap::Round, line_join: LineJoin::Round, ..Stroke::default() };
        pixmap.stroke_path(&path, paint, &stroke, Transform::identity(), None);
    }
}

fn paint(gray: u8) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color_rgba8(gray, gray, gray, 255);
    p.anti_alias = true;
    p
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia::Pixmap;

    const PANE: View = View { scale: 3.0, left: 0.0, top: 0.0 };
    const ONE: View = View { scale: 1.0, left: 0.0, top: 0.0 };

    fn record(kind: f32, pts: &[[f32; 3]]) -> Vec<f32> {
        let mut v = vec![pts.len() as f32, kind, 0.0, 400.0];
        pts.iter().for_each(|p| v.extend_from_slice(p));
        v
    }

    fn luma(p: &Pixmap, x: u32, y: u32) -> u8 {
        p.pixel(x, y).unwrap().demultiply().red()
    }

    fn drawn(w: u32, h: u32, view: View, page: &[f32]) -> Pixmap {
        let mut pixmap = Pixmap::new(w, h).unwrap();
        draw(&mut pixmap.as_mut(), view, None, &Ink::all(page));
        pixmap
    }

    #[test]
    fn parses_records_and_stops_at_garbage() {
        let mut buf = record(16.0, &[[1.0, 2.0, 0.5], [3.0, 4.0, 0.5]]);
        buf.extend(record(10.0, &[[5.0, 6.0, 1.0]]));
        buf.extend([7.0, 1.0]); // truncated
        let rs: Vec<_> = records(&buf).collect();
        assert_eq!(rs.len(), 2);
        assert_eq!(rs[0].points, &[[1.0, 2.0, 0.5], [3.0, 4.0, 0.5]]);
        assert_eq!(rs[1].kind, 10);
        assert_eq!(records(&[0.0, 16.0, 0.0, 400.0]).count(), 0);
        assert_eq!(records(&[1.5, 16.0, 0.0, 400.0, 1.0, 1.0, 1.0]).count(), 0);
    }

    #[test]
    fn page_strokes_go_through_the_view() {
        // Page (110..130, 107) at origin (100, 100), 3×: pane (30..90, 21).
        let view = View { scale: 3.0, left: 100.0, top: 100.0 };
        let p = drawn(120, 60, view, &record(10.0, &[[110.0, 107.0, 1.0], [130.0, 107.0, 1.0]]));
        assert_eq!(luma(&p, 60, 21), 0);
        assert_eq!(luma(&p, 10, 21), 255);
        assert_eq!(luma(&p, 60, 50), 255);
    }

    #[test]
    fn edges_are_anti_aliased() {
        let p = drawn(100, 40, ONE, &record(10.0, &[[10.0, 10.0, 1.0], [90.0, 30.0, 1.0]]));
        let greys = p.pixels().iter().filter(|c| (1..255).contains(&c.demultiply().red())).count();
        assert!(greys > 50, "only {greys} partial pixels");
    }

    #[test]
    fn light_pressure_draws_thinner() {
        let thickness = |pressure: f32| {
            let p = drawn(100, 60, ONE, &record(16.0, &[[10.0, 30.0, pressure], [90.0, 30.0, pressure]]));
            (0..60).filter(|&y| luma(&p, 50, y) < 128).count()
        };
        assert!(thickness(0.05) < thickness(1.0));
    }

    #[test]
    fn chaikin_keeps_the_ends_and_cuts_corners() {
        let pts = [((0.0, 0.0), 1.0), ((4.0, 0.0), 1.0), ((4.0, 4.0), 1.0)];
        let out = chaikin(&pts);
        assert_eq!(out.first(), pts.first());
        assert_eq!(out.last(), pts.last());
        assert_eq!(out.len(), 6);
        assert!(!out.contains(&pts[1]), "the corner is cut");
    }

    #[test]
    fn a_tapered_stroke_is_one_unbroken_shape() {
        let pts: Vec<[f32; 3]> =
            (0..=40).map(|i| [10.0 + i as f32 * 2.0, 30.0, if i % 2 == 0 { 0.05 } else { 1.0 }]).collect();
        let p = drawn(100, 60, ONE, &record(16.0, &pts));
        assert!((10..90).all(|x| luma(&p, x, 30) == 0), "gap along the stroke");
        assert_eq!(luma(&p, 50, 5), 255);
    }

    #[test]
    fn a_line_crossing_the_view_without_a_point_in_it_is_drawn() {
        let p = drawn(60, 60, PANE, &record(10.0, &[[-100.0, 10.0, 1.0], [100.0, 10.0, 1.0]]));
        assert_eq!(luma(&p, 30, 30), 0);
    }

    #[test]
    fn dense_points_are_thinned_and_sparse_ones_rounded_off() {
        let line = |step: f32| {
            let pts: Vec<_> = (0..=100).map(|i| [i as f32 * step, 5.0, 1.0]).collect();
            let ink = Ink::all(&record(10.0, &pts)).remove(0);
            smooth(&ink, PANE)
        };
        let dense = line(0.02); // 6 px in all
        assert!(dense.len() <= 12, "{}", dense.len());
        assert_eq!(dense.last().unwrap().0, (6.0, 15.0));
        assert!(line(1.0).len() > 150);
    }

    #[test]
    fn strokes_outside_the_view_are_skipped() {
        let far = record(10.0, &[[500.0, 500.0, 1.0], [510.0, 500.0, 1.0]]);
        let p = drawn(50, 50, PANE, &far);
        assert!(p.pixels().iter().all(|c| c.demultiply().red() == 255));
    }
}
