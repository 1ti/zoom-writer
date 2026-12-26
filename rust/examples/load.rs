//! Drawing times under load, on the tablet itself: a page of 2,500 handwriting-like strokes.
//! `cargo ndk -t arm64-v8a build --release --example load`, push, run.

use std::time::Instant;
use zoomwriter_core::render::{Ink, View};
use zoomwriter_core::surface::{Page, Surface};
use zoomwriter_core::template::Template;

const STROKES: usize = 2500;
const POINTS: usize = 80;

fn page() -> Vec<f32> {
    let mut out = Vec::new();
    for s in 0..STROKES {
        let (x, y) = ((s % 50) as f32 * 25.0 + 60.0, (s / 50) as f32 * 36.0 + 40.0);
        out.extend([POINTS as f32, if s % 5 == 0 { 10.0 } else { 16.0 }, 0.0, 400.0]);
        for i in 0..POINTS {
            let t = i as f32 / POINTS as f32 * std::f32::consts::TAU * 1.5;
            out.extend([x + t * 2.2 + t.cos() * 6.0, y + t.sin() * 9.0, 0.3 + 0.2 * t.sin()]);
        }
    }
    out
}

fn template() -> Template {
    let (w, h) = (1404, 1872);
    let mut px = vec![255u8; w * h * 4];
    for y in (50..h).step_by(48) {
        px[y * w * 4..(y + 2) * w * 4].chunks_mut(4).for_each(|p| p.copy_from_slice(&[90, 90, 90, 255]));
    }
    Template::from_rgba(&px, w, h, w as f32).expect("template")
}

fn main() {
    let rounds: usize = std::env::args().nth(1).and_then(|a| a.parse().ok()).unwrap_or(20);
    let time = |name: &str, step: &mut dyn FnMut(usize)| {
        let mut ms: Vec<f64> = (0..rounds)
            .map(|i| {
                let t = Instant::now();
                step(i);
                t.elapsed().as_secs_f64() * 1e3
            })
            .collect();
        ms.sort_by(f64::total_cmp);
        println!("{name:44} median {:7.1} ms  worst {:7.1} ms", ms[rounds / 2], ms[rounds - 1]);
    };
    let (records, mut empty, mut full) = (page(), Page::default(), Page::default());
    empty.set_template(template());
    full.set_template(template());
    time("taking in all strokes", &mut |_| full.set_strokes(Ink::all(&records)));
    // Stroke 1217 is in the middle of both views.
    let visible = &records[1217 * (4 + 3 * POINTS)..][..4 + 3 * POINTS];
    let pane = View { scale: 3.0, left: 476.0, top: 794.0 };
    let lift = View { scale: 1.3333, left: 0.0, top: 560.0 };
    for (name, w, h, view, dx, dy) in
        [("pane", 1772, 465, pane, 443.0, 0.0), ("lifted page", 1772, 843, lift, 0.0, 48.0)]
    {
        time(&format!("{name}: from scratch, empty page"), &mut |_| drop(Surface::new(w, h, view, &empty)));
        time(&format!("{name}: from scratch, full page"), &mut |_| drop(Surface::new(w, h, view, &full)));
        let mut s = Surface::new(w, h, view, &full).expect("surface");
        time(&format!("{name}: moved on"), &mut |i| {
            let away = (i % 2) as f32;
            s.update(View { left: view.left + dx * away, top: view.top + dy * away, ..view }, &full);
        });
        s.update(view, &full);
        time(&format!("{name}: one more stroke"), &mut |_| {
            full.add(Ink::all(visible));
            s.update(view, &full);
        });
    }
}
