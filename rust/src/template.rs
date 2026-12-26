//! NOTE's page template (rulings, margins, grids, dots) as grey levels, painted under the strokes.

use crate::render::View;
use std::collections::HashMap;
use tiny_skia::PixmapMut;

/// Most rows of a template are alike (paper, rulings), so each is kept once.
pub struct Template {
    width: usize,
    /// Per row, its index in `distinct`.
    rows: Vec<usize>,
    distinct: Vec<Box<[u8]>>,
    /// Template px per page px.
    density: f32,
}

/// A template row is a ruling when this share of its middle is darker than [DARK].
const RULING_SHARE: f32 = 0.6;
const DARK: u8 = 200;

impl Template {
    /// From premultiplied RGBA (Android's ARGB_8888 bytes), composited on white; `page_width` in page px.
    pub fn from_rgba(rgba: &[u8], width: usize, height: usize, page_width: f32) -> Option<Template> {
        if width == 0 || rgba.len() != width * height * 4 || page_width <= 0.0 {
            return None;
        }
        let luma = |&[r, g, b, a]: &[u8; 4]| {
            let premultiplied = (299 * r as u32 + 587 * g as u32 + 114 * b as u32) / 1000;
            (premultiplied + 255 - a as u32).min(255) as u8
        };
        let mut distinct = Vec::new();
        let mut known = HashMap::new();
        let rows = rgba
            .chunks_exact(width * 4)
            .map(|bytes| {
                *known.entry(bytes).or_insert_with(|| {
                    distinct.push(bytes.as_chunks::<4>().0.iter().map(luma).collect());
                    distinct.len() - 1
                })
            })
            .collect();
        Some(Template { width, rows, distinct, density: width as f32 / page_width })
    }

    /// Centres (page px) of the rows whose middle 80% is mostly dark: the template's rulings.
    pub fn rulings(&self) -> Vec<f32> {
        let (from, to) = (self.width / 10, self.width - self.width / 10);
        let dark_row = |y: usize| {
            let row = &self.distinct[self.rows[y]][from..to];
            row.iter().filter(|&&l| l < DARK).count() as f32 >= row.len() as f32 * RULING_SHARE
        };
        let mut centres = Vec::new();
        let mut start = None;
        for y in 0..=self.rows.len() {
            match (y < self.rows.len() && dark_row(y), start) {
                (true, None) => start = Some(y),
                (false, Some(s)) => {
                    centres.push((s + y - 1) as f32 / 2.0 / self.density);
                    start = None;
                }
                _ => {}
            }
        }
        centres
    }

    /// Paints the template as `view` sees it (bilinear), opaque, over the whole pixmap. Zoomed lines
    /// get wider, so they get lighter by as much: they keep the weight they have on the page.
    pub fn paint(&self, pixmap: &mut PixmapMut, view: View) {
        let row_bytes = pixmap.width() as usize * 4;
        let step = self.density / view.scale;
        let weight = (1.0 / view.scale).min(1.0);
        let columns: Vec<Between> =
            (0..pixmap.width()).map(|x| Between::at(view.left * self.density + x as f32 * step, self.width)).collect();
        // Each row as seen from the view's columns, worked out once.
        let mut resampled: Vec<Option<Vec<f32>>> = vec![None; self.distinct.len()];
        let white = vec![255.0; columns.len()];
        // Rows drawn from the same source rows are copies of the first one.
        let mut drawn: HashMap<(Option<usize>, Option<usize>, u32), usize> = HashMap::new();
        for y in 0..pixmap.height() as usize {
            let at = Between::at(view.top * self.density + y as f32 * step, self.rows.len());
            let [above, below] = [at.first, at.second].map(|i| i.map(|i| self.rows[i]));
            let t = if above == below { 0.0 } else { at.t };
            let start = y * row_bytes;
            if let Some(&same) = drawn.get(&(above, below, t.to_bits())) {
                pixmap.data_mut().copy_within(same * row_bytes..(same + 1) * row_bytes, start);
                continue;
            }
            for i in [above, below].into_iter().flatten() {
                resampled[i].get_or_insert_with(|| columns.iter().map(|c| c.of(&self.distinct[i])).collect());
            }
            let [top, bottom] = [above, below].map(|i| i.and_then(|i| resampled[i].as_ref()).unwrap_or(&white));
            let out = pixmap.data_mut()[start..start + row_bytes].as_chunks_mut::<4>().0;
            for ((px, a), b) in out.iter_mut().zip(top).zip(bottom) {
                let dark = 255.0 - (a + (b - a) * t);
                let l = (255.0 - dark * weight + 0.5) as u8;
                *px = [l, l, l, 255];
            }
            drawn.insert((above, below, t.to_bits()), y);
        }
    }
}

/// A place between two neighbouring samples; `None` for one outside.
struct Between {
    first: Option<usize>,
    second: Option<usize>,
    t: f32,
}

impl Between {
    fn at(v: f32, len: usize) -> Between {
        let whole = v.floor();
        let index = |i: isize| usize::try_from(i).ok().filter(|&i| i < len);
        Between { first: index(whole as isize), second: index(whole as isize + 1), t: v - whole }
    }

    /// White outside.
    fn of(&self, row: &[u8]) -> f32 {
        let [a, b] = [self.first, self.second].map(|i| i.map_or(255.0, |i| row[i] as f32));
        a + (b - a) * self.t
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia::Pixmap;

    /// A white template with dark rows at `rows`, page width = template width / `density`.
    fn ruled(width: usize, height: usize, rows: &[usize], density: f32) -> Template {
        let mut rgba = vec![255u8; width * height * 4];
        for &y in rows {
            rgba[y * width * 4..(y + 1) * width * 4].chunks_mut(4).for_each(|p| p.copy_from_slice(&[0, 0, 0, 255]));
        }
        Template::from_rgba(&rgba, width, height, width as f32 / density).unwrap()
    }

    #[test]
    fn rulings_are_dark_rows_merged_to_centres_in_page_px() {
        let t = ruled(100, 100, &[10, 11, 50], 2.0);
        assert_eq!(t.rulings(), vec![5.25, 25.0]);
    }

    #[test]
    fn transparent_is_white() {
        let t = Template::from_rgba(&[0, 0, 0, 0], 1, 1, 1.0).unwrap();
        assert_eq!(t.distinct[0][0], 255);
    }

    #[test]
    fn paints_through_the_view_keeping_line_weight() {
        // Ruling at page y 20; a 3× view from page y 10 shows it at px 30, a third as dark.
        let t = ruled(50, 50, &[20], 1.0);
        let mut pixmap = Pixmap::new(40, 60).unwrap();
        t.paint(&mut pixmap.as_mut(), View { scale: 3.0, left: 0.0, top: 10.0 });
        let luma = |y: u32| pixmap.pixel(10, y).unwrap().red();
        assert_eq!(luma(30), 170);
        assert_eq!(luma(5), 255);
        let mut one = Pixmap::new(40, 40).unwrap();
        t.paint(&mut one.as_mut(), View { scale: 1.0, left: 0.0, top: 0.0 });
        assert_eq!(one.pixel(10, 20).unwrap().red(), 0);
    }

    #[test]
    fn is_white_beyond_its_edges_and_keeps_a_margin_line() {
        // A vertical line at x 5 and a ruling at y 5, seen from (-10, -10).
        let mut rgba = vec![255u8; 20 * 20 * 4];
        (0..20).flat_map(|i| [(5, i), (i, 5)]).for_each(|(x, y)| rgba[(y * 20 + x) * 4..][..3].fill(0));
        let t = Template::from_rgba(&rgba, 20, 20, 20.0).unwrap();
        assert_eq!(t.distinct.len(), 2);
        let mut pixmap = Pixmap::new(40, 40).unwrap();
        t.paint(&mut pixmap.as_mut(), View { scale: 1.0, left: -10.0, top: -10.0 });
        let dark = |x: u32, y: u32| pixmap.pixel(x, y).unwrap().red() == 0;
        for (x, y) in (0..40).flat_map(|x| (0..40).map(move |y| (x, y))) {
            let on_page = (10..30).contains(&x) && (10..30).contains(&y);
            assert_eq!(dark(x, y), on_page && (x == 15 || y == 15), "at {x},{y}");
        }
    }

    #[test]
    fn rejects_mismatched_buffers() {
        assert!(Template::from_rgba(&[0; 8], 1, 1, 1.0).is_none());
    }
}
