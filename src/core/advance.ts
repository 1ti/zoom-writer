import type {BoxOrigin, Size} from './transform';

/** Where the box may go, in page px. */
export interface Layout {
  /** Keeps the box clear of screen-edge UI (NOTE's landscape scrollbar). */
  readonly minX: number;
  /** Where lines start: the box's x after ↵ and when a line wraps. */
  readonly lineStart: number;
  readonly right: number;
  readonly lineHeight: number;
  /** The page's end: the lift shows what the pane covers. */
  readonly bottom: number;
}

/** The right-hand share of the pane that is the next section. */
export const SECTION_FRAC = 0.25;

export const sectionStart = (paneWidth: number): number => paneWidth * (1 - SECTION_FRAC);

export const touchesSection = (inkRightPane: number, paneWidth: number): boolean => inkRightPane > sectionStart(paneWidth);

/**
 * After the box moved on by itself, whether a stroke starting here goes on with the word before it:
 * a new word starts on the left, where the pane now shows the old one's end.
 */
export const continuesWord = (startPane: number, paneWidth: number): boolean => startPane > paneWidth / 2;

/** The box moved inside the layout horizontally; null if it doesn't fit vertically. */
export const fit = (b: BoxOrigin, size: Size, layout: Layout): BoxOrigin | null =>
  b.y >= 0 && b.y + size.height <= layout.bottom
    ? {x: Math.max(layout.minX, Math.min(b.x, layout.right - size.width)), y: b.y}
    : null;

/** Back to the line start, one line down; null past the end of the usable area. */
export const newLine = (b: BoxOrigin, size: Size, layout: Layout): BoxOrigin | null =>
  fit({x: layout.lineStart, y: b.y + layout.lineHeight}, size, layout);

/** The next section becomes the box's start; wraps at the right margin. */
export function nextSection(b: BoxOrigin, size: Size, layout: Layout): BoxOrigin | null {
  const x = b.x + size.width * (1 - SECTION_FRAC);
  return x + size.width <= layout.right ? fit({x, y: b.y}, size, layout) : newLine(b, size, layout);
}

/** Moved by (dx, dy) page px; unchanged if it would no longer fit. */
export const nudge = (b: BoxOrigin, size: Size, layout: Layout, dx: number, dy: number): BoxOrigin =>
  fit({x: b.x + dx, y: b.y + dy}, size, layout) ?? b;
