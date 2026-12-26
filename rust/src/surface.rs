//! What stays the same between two pictures of the page is not drawn again.

use crate::render::{self, Ink, View};
use crate::template::Template;
use tiny_skia::{Pixmap, PixmapMut};

/// The page: its template and strokes, in the order they were written.
#[derive(Default)]
pub struct Page {
    template: Option<Template>,
    strokes: Vec<Ink>,
    /// Raised by every change that takes something away or puts it underneath.
    edition: u64,
}

impl Page {
    pub fn set_template(&mut self, template: Template) {
        self.template = Some(template);
        self.edition += 1;
    }

    pub fn set_strokes(&mut self, strokes: Vec<Ink>) {
        self.strokes = strokes;
        self.edition += 1;
    }

    pub fn add(&mut self, strokes: Vec<Ink>) {
        self.strokes.extend(strokes);
    }

    pub fn remove(&mut self, gone: &[Ink]) {
        let before = self.strokes.len();
        self.strokes.retain(|s| !gone.iter().any(|g| g.is_same(s)));
        self.edition += u64::from(self.strokes.len() != before);
    }

    fn draw(&self, pixmap: &mut PixmapMut, view: View) {
        render::draw(pixmap, view, self.template.as_ref(), &self.strokes);
    }
}

/// A picture of a view of the page, kept to make the next one from.
pub struct Surface {
    pixels: Pixmap,
    scale: f32,
    /// The view's corner in whole px of the page at `scale`, so that a moved view is a shifted picture.
    origin: (i32, i32),
    edition: u64,
    /// How many of the page's strokes are in it.
    strokes: usize,
}

fn corner(view: View) -> (i32, i32) {
    ((view.left * view.scale).round() as i32, (view.top * view.scale).round() as i32)
}

fn view_at(scale: f32, (x, y): (i32, i32)) -> View {
    View { scale, left: x as f32 / scale, top: y as f32 / scale }
}

impl Surface {
    /// `None` for an empty size.
    pub fn new(width: u32, height: u32, view: View, page: &Page) -> Option<Surface> {
        let (scale, origin) = (view.scale, corner(view));
        let mut pixels = Pixmap::new(width, height)?;
        page.draw(&mut pixels.as_mut(), view_at(scale, origin));
        Some(Surface { pixels, scale, origin, edition: page.edition, strokes: page.strokes.len() })
    }

    pub fn has_size(&self, width: u32, height: u32) -> bool {
        (self.pixels.width(), self.pixels.height()) == (width, height)
    }

    /// Premultiplied RGBA.
    pub fn data(&self) -> &[u8] {
        self.pixels.data()
    }

    pub fn width(&self) -> usize {
        self.pixels.width() as usize
    }

    /// Makes this the picture of the page as it is now, seen through `view`.
    pub fn update(&mut self, view: View, page: &Page) {
        let origin = corner(view);
        let (w, h) = (self.pixels.width() as i32, self.pixels.height() as i32);
        let (dx, dy) = (origin.0 - self.origin.0, origin.1 - self.origin.1);
        let kept = self.edition == page.edition && self.scale == view.scale && dx.abs() < w && dy.abs() < h;
        (self.scale, self.origin, self.edition) = (view.scale, origin, page.edition);
        let whole = view_at(self.scale, origin);
        if !kept {
            page.draw(&mut self.pixels.as_mut(), whole);
        } else {
            self.shift(dx, dy);
            page.strokes[self.strokes..].iter().for_each(|s| render::draw_ink(&mut self.pixels.as_mut(), whole, s));
            // What came into view, over the full height, then over the full width.
            self.redraw(if dx > 0 { w - dx } else { 0 }, 0, dx.abs(), h, page);
            self.redraw(0, if dy > 0 { h - dy } else { 0 }, w, dy.abs(), page);
        }
        self.strokes = page.strokes.len();
    }

    /// Moves the picture by (−dx, −dy); what comes in is left as it was.
    fn shift(&mut self, dx: i32, dy: i32) {
        if (dx, dy) == (0, 0) {
            return;
        }
        let (w, h) = (self.pixels.width() as usize, self.pixels.height() as usize);
        let (ax, ay) = (dx.unsigned_abs() as usize, dy.unsigned_abs() as usize);
        let (from_x, to_x) = if dx > 0 { (ax, 0) } else { (0, ax) };
        let data = self.pixels.data_mut();
        let mut row = |from: usize, to: usize| {
            let start = (from * w + from_x) * 4;
            data.copy_within(start..start + (w - ax) * 4, (to * w + to_x) * 4);
        };
        // In the order that reads each row before it is overwritten.
        if dy >= 0 {
            (ay..h).for_each(|y| row(y, y - ay));
        } else {
            (0..h - ay).rev().for_each(|y| row(y, y + ay));
        }
    }

    /// Draws the page anew in a part of the picture.
    fn redraw(&mut self, x: i32, y: i32, width: i32, height: i32, page: &Page) {
        let Some(mut part) = Pixmap::new(width as u32, height as u32) else { return };
        page.draw(&mut part.as_mut(), view_at(self.scale, (self.origin.0 + x, self.origin.1 + y)));
        let (stride, row) = (self.width() * 4, width as usize * 4);
        for (i, line) in part.data().chunks_exact(row).enumerate() {
            let start = (y as usize + i) * stride + x as usize * 4;
            self.pixels.data_mut()[start..start + row].copy_from_slice(line);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(x: f32, y: f32) -> Vec<f32> {
        let mut v = vec![20.0, 16.0, 0.0, 400.0];
        (0..20).for_each(|i| v.extend([x + i as f32, y + (i as f32 * 0.7).sin() * 6.0, 0.4]));
        v
    }

    fn page() -> Page {
        let mut p = Page::default();
        let mut rgba = vec![255u8; 200 * 200 * 4];
        (0..200).step_by(24).for_each(|y| rgba[y * 800..(y + 1) * 800].fill(90));
        p.set_template(Template::from_rgba(&rgba, 200, 200, 200.0).unwrap());
        p.set_strokes((0..60).flat_map(|i| Ink::all(&stroke((i % 6) as f32 * 30.0, (i / 6) as f32 * 20.0))).collect());
        p
    }

    /// Two of tiny-skia's 16 anti-aliasing samples: a shape's edge rounds differently from another
    /// corner or where the picture cuts it. Ink that is missing or out of place differs by far more.
    const ROUNDING: u8 = 32;

    /// Bytes that differ by more than that from a picture drawn from scratch.
    fn differing(s: &Surface, view: View, page: &Page) -> usize {
        let fresh = Surface::new(s.pixels.width(), s.pixels.height(), view, page).unwrap();
        s.data().iter().zip(fresh.data()).filter(|(a, b)| a.abs_diff(**b) > ROUNDING).count()
    }

    #[test]
    fn moved_views_equal_pictures_from_scratch() {
        let page = page();
        let mut at = View { scale: 3.0, left: 40.0, top: 40.0 };
        let mut s = Surface::new(150, 90, at, &page).unwrap();
        for (dx, dy) in
            [(37.5, 0.0), (-20.3, 0.0), (0.0, 16.0), (0.0, -9.7), (11.0, 7.0), (-30.0, 12.4), (500.0, 0.0), (0.0, 0.0)]
        {
            at = View { left: at.left + dx, top: at.top + dy, ..at };
            s.update(at, &page);
            assert_eq!(differing(&s, at, &page), 0, "after ({dx}, {dy})");
        }
    }

    #[test]
    fn shows_strokes_added_and_removed_since() {
        let mut page = page();
        let view = View { scale: 3.0, left: 10.0, top: 10.0 };
        let mut s = Surface::new(150, 90, view, &page).unwrap();
        page.add(Ink::all(&stroke(15.0, 30.0)));
        let moved = View { left: 14.0, ..view };
        s.update(moved, &page);
        assert_eq!(differing(&s, moved, &page), 0, "added");
        page.remove(&Ink::all(&stroke(15.4, 30.0)));
        assert_eq!(page.strokes.len(), 60);
        s.update(moved, &page);
        assert_eq!(differing(&s, moved, &page), 0, "removed");
    }
}
