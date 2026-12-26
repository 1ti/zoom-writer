//! NOTE's vertical scrollbar (on the left in landscape, where a portrait page is drawn at fit-width
//! and scrolls), read from a strip of the screen. Measured on device: the thumb is solid black, the
//! track a dotted line, both within screen x 19..26.

/// Screen px, top to bottom.
#[derive(Debug, PartialEq, Eq)]
pub struct Probe {
    pub thumb_top: usize,
    pub thumb_len: usize,
    pub track_top: usize,
    pub track_len: usize,
}

const THUMB_LUMA: u8 = 100;
const TRACK_LUMA: u8 = 230;
const MIN_THUMB: usize = 40;
/// Of the strip's columns; a pen stroke crossing it is ~3 px wide.
const MIN_SOLID_COLUMNS: usize = 5;
const MAX_DOT_GAP: usize = 12;

/// The scrollbar in a `width`-px-wide strip of screen rows (`luma`, row-major); `None` without one.
pub fn probe(luma: &[u8], width: usize) -> Option<Probe> {
    let rows: Vec<&[u8]> = luma.chunks_exact(width.max(1)).collect();
    let solid: Vec<bool> =
        rows.iter().map(|r| r.iter().filter(|&&l| l < THUMB_LUMA).count() >= MIN_SOLID_COLUMNS).collect();
    let (top, bottom) = longest_run(&solid)?;
    if bottom - top + 1 < MIN_THUMB {
        return None;
    }
    // The track grows outward from the thumb across the dotted line's gaps.
    let inked: Vec<bool> = rows.iter().map(|r| r.iter().any(|&l| l < TRACK_LUMA)).collect();
    let extend = |from: usize, up: bool| {
        let next = |&y: &usize| if up { y.checked_sub(1) } else { Some(y + 1).filter(|&y| y < inked.len()) };
        let mut edge = from;
        for y in std::iter::successors(next(&from), next) {
            if y.abs_diff(edge) > MAX_DOT_GAP {
                break;
            }
            if inked[y] {
                edge = y;
            }
        }
        edge
    };
    let (track_top, track_bottom) = (extend(top, true), extend(bottom, false));
    Some(Probe { thumb_top: top, thumb_len: bottom - top + 1, track_top, track_len: track_bottom - track_top + 1 })
}

/// The longest run of `true`, inclusive; the first of equal ones.
fn longest_run(flags: &[bool]) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    let mut start = None;
    for (i, &on) in flags.iter().chain([&false]).enumerate() {
        match (on, start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                if best.is_none_or(|(a, b)| i - 1 - s > b - a) {
                    best = Some((s, i - 1));
                }
                start = None;
            }
            _ => {}
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 10;

    /// A strip `h` rows tall: dotted track rows every 4 px in `track`, solid thumb rows in `thumb`.
    fn strip(h: usize, track: std::ops::Range<usize>, thumb: std::ops::Range<usize>) -> Vec<u8> {
        let mut luma = vec![255u8; W * h];
        for y in track.step_by(4) {
            luma[y * W + 4] = 120;
        }
        for y in thumb {
            luma[y * W..(y + 1) * W].fill(0);
        }
        luma
    }

    #[test]
    fn finds_thumb_and_dotted_track() {
        let p = probe(&strip(1000, 150..900, 300..500), W).unwrap();
        assert_eq!(p, Probe { thumb_top: 300, thumb_len: 200, track_top: 150, track_len: 749 });
    }

    #[test]
    fn no_scrollbar_without_a_long_solid_run() {
        assert_eq!(probe(&strip(1000, 150..900, 300..330), W), None);
        assert_eq!(probe(&vec![255; W * 100], W), None);
    }

    #[test]
    fn longest_run_is_inclusive_and_prefers_the_first() {
        assert_eq!(longest_run(&[false, true, true, false, true, true]), Some((1, 2)));
        assert_eq!(longest_run(&[true, false, true, true, true]), Some((2, 4)));
        assert_eq!(longest_run(&[false, false]), None);
    }
}
