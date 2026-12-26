//! The drawing thread. It owns the page's strokes and template; others only send it jobs and
//! collect finished frames, so nothing it draws from can change while it draws.

use crate::render::{Ink, View};
use crate::surface::{Page, Surface};
use crate::template::Template;
use std::array;
use std::io;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, PoisonError, TryLockError};
use std::thread;

/// The surfaces drawn for: the pane's writing area and the lifted page.
pub const SLOTS: usize = 2;

/// A picture asked for, numbered by its requester.
pub struct Request {
    pub seq: i64,
    pub width: u32,
    pub height: u32,
    pub view: View,
}

enum Job {
    Set(Vec<Ink>),
    Add(Vec<Ink>),
    Remove(Vec<Ink>),
    Template(Template),
    Draw(usize, Request),
}

#[derive(Default)]
struct Slot {
    surface: Option<Surface>,
    /// The number of its picture, until that is taken.
    fresh: Option<i64>,
}

type Slots = Arc<[Mutex<Slot>; SLOTS]>;

/// Dropping it ends the thread.
pub struct Renderer {
    jobs: Sender<Job>,
    slots: Slots,
}

impl Renderer {
    /// `on_frame` runs on the drawing thread whenever a slot has a new picture to [take](Self::take).
    pub fn start(on_frame: impl FnMut(usize) + Send + 'static) -> io::Result<Renderer> {
        let (jobs, inbox) = channel();
        let slots = Slots::default();
        let shared = slots.clone();
        thread::Builder::new().name("zw-render".into()).spawn(move || run(inbox, shared, on_frame))?;
        Ok(Renderer { jobs, slots })
    }

    fn send(&self, job: Job) -> bool {
        self.jobs.send(job).is_ok()
    }

    /// The page's strokes, instead of all before.
    pub fn set_strokes(&self, strokes: Vec<Ink>) -> bool {
        self.send(Job::Set(strokes))
    }

    pub fn add_strokes(&self, strokes: Vec<Ink>) -> bool {
        self.send(Job::Add(strokes))
    }

    /// Every stroke that is the same as one of these goes.
    pub fn remove_strokes(&self, strokes: Vec<Ink>) -> bool {
        self.send(Job::Remove(strokes))
    }

    pub fn set_template(&self, template: Template) -> bool {
        self.send(Job::Template(template))
    }

    pub fn draw(&self, slot: usize, request: Request) -> bool {
        slot < SLOTS && self.send(Job::Draw(slot, request))
    }

    /// Hands the slot's new picture (premultiplied RGBA, and its width) to `copy` and returns its
    /// number. `None` without one, and while the next is being drawn: that one is announced too.
    pub fn take(&self, slot: usize, copy: impl FnOnce(&[u8], usize) -> bool) -> Option<i64> {
        let mut slot = match self.slots.get(slot)?.try_lock() {
            Ok(slot) => slot,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => return None,
        };
        let seq = slot.fresh.take()?;
        let surface = slot.surface.as_ref()?;
        copy(surface.data(), surface.width()).then_some(seq)
    }
}

fn run(inbox: Receiver<Job>, slots: Slots, mut on_frame: impl FnMut(usize)) {
    let mut page = Page::default();
    while let Ok(first) = inbox.recv() {
        // Everything that waits is taken at once: of several draws for a slot only the last is seen.
        let mut wanted: [Option<Request>; SLOTS] = array::from_fn(|_| None);
        for job in std::iter::once(first).chain(inbox.try_iter()) {
            match job {
                Job::Set(strokes) => page.set_strokes(strokes),
                Job::Add(strokes) => page.add(strokes),
                Job::Remove(strokes) => page.remove(&strokes),
                Job::Template(t) => page.set_template(t),
                Job::Draw(slot, request) => wanted[slot] = Some(request),
            }
        }
        for (i, request) in wanted.into_iter().enumerate() {
            let Some(Request { seq, width, height, view }) = request else { continue };
            {
                let mut slot = slots[i].lock().unwrap_or_else(PoisonError::into_inner);
                match &mut slot.surface {
                    Some(s) if s.has_size(width, height) => s.update(view, &page),
                    other => *other = Surface::new(width, height, view, &page),
                }
                slot.fresh = slot.surface.is_some().then_some(seq);
            }
            on_frame(i);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    const SIZE: u32 = 20;
    const VIEW: View = View { scale: 1.0, left: 0.0, top: 0.0 };
    const LINE: [f32; 10] = [2.0, 10.0, 0.0, 400.0, 0.0, 10.0, 1.0, 20.0, 10.0, 1.0];

    fn request(seq: i64) -> Request {
        Request { seq, width: SIZE, height: SIZE, view: VIEW }
    }
    fn taken(r: &Renderer, slot: usize) -> Option<(i64, Vec<u8>)> {
        let mut out = Vec::new();
        let seq = r.take(slot, |px, _| {
            out.extend_from_slice(px);
            true
        })?;
        Some((seq, out))
    }
    fn started() -> (Renderer, mpsc::Receiver<usize>) {
        let (tx, rx) = mpsc::channel();
        (Renderer::start(move |slot| tx.send(slot).unwrap_or(())).unwrap(), rx)
    }
    const LONG: Duration = Duration::from_secs(5);

    #[test]
    fn draws_the_page_sent_before() {
        let (r, ready) = started();
        r.set_strokes(Ink::all(&LINE));
        r.draw(1, request(7));
        assert_eq!(ready.recv_timeout(LONG), Ok(1));
        assert_eq!(taken(&r, 0), None);
        let (seq, px) = taken(&r, 1).expect("a picture");
        assert_eq!(seq, 7);
        assert!(px.chunks(4).any(|px| px[0] < 50), "no ink");
        assert_eq!(taken(&r, 1), None, "a picture is taken once");
    }

    #[test]
    fn ends_with_the_newest_of_many_requests() {
        let (r, ready) = started();
        for seq in 1..=200 {
            r.set_strokes(Ink::all(&LINE));
            r.draw(0, request(seq));
        }
        let mut last = 0;
        while last < 200 {
            ready.recv_timeout(LONG).expect("the last request is drawn");
            if let Some((seq, _)) = taken(&r, 0) {
                assert!(seq > last, "{seq} after {last}");
                last = seq;
            }
        }
    }

    #[test]
    fn refuses_an_unknown_slot() {
        let (r, _ready) = started();
        assert!(!r.draw(SLOTS, request(1)));
        assert_eq!(taken(&r, SLOTS), None);
    }

    #[test]
    fn ends_when_dropped() {
        let (r, ready) = started();
        drop(r);
        assert_eq!(ready.recv_timeout(LONG), Err(mpsc::RecvTimeoutError::Disconnected));
    }
}
