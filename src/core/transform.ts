/**
 * Coordinates. Page px: the note page (the SDK's stroke points). Screen px: the display, rotated.
 * Pane px: the pane's writing area. The box is a page rectangle shown in the pane at [ZOOM].
 */
import type {Point} from 'sn-plugin-lib';

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** page px = pane px / ZOOM, so written text has the same size in any orientation. */
export const ZOOM = 3;

/**
 * How NOTE shows the page: `screen = page × scale − (0, scrollY)`. Measured: portrait (either way
 * up) is scale 1 without scroll; landscape fits the page width (scale 4/3) and scrolls.
 */
export interface Viewport {
  readonly scale: number;
  readonly scrollY: number;
}

/** NOTE's scrollbar on screen (screen px); there is none in portrait. */
export interface ScrollbarProbe {
  readonly thumbTop: number;
  readonly thumbLen: number;
  readonly trackTop: number;
  readonly trackLen: number;
}

/** The box's top-left corner (page px). */
export interface BoxOrigin {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A finished pane stroke (pane px); its id also names the box's live preview of it. */
export interface PaneStroke {
  readonly id: number;
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  /** MotionEvent pressure, 0..1. */
  readonly pressures: readonly number[];
  readonly eraser?: boolean;
}

export interface PageStroke {
  readonly points: readonly Point[];
  /** 0..4096. */
  readonly pressures: readonly number[];
}

const MAX_PRESSURE = 4096;
/** NOTE draws strokes below about this pressure nearly invisible. */
const MIN_PRESSURE = 250;

export const boxSize = (pane: Size): Size => ({width: pane.width / ZOOM, height: pane.height / ZOOM});

/** The scrollbar thumb's anti-aliased edges read a pixel or two off its true ends. */
const EDGE_SNAP_SCREEN_PX = 2;

/**
 * Viewport from the screen and page sizes and NOTE's scrollbar (fit-width, vertical scroll). Only
 * the thumb's top is trusted: the pane covers the lower part of the scrollbar. The track is
 * symmetric on screen (measured 153 px top, 154 px bottom) and the thumb spans the visible part.
 */
export function viewport(screen: Size, page: Size, bar: ScrollbarProbe | null): Viewport {
  const scale = screen.width / page.width;
  const content = page.height * scale;
  const maxScroll = Math.max(0, content - screen.height);
  if (!bar || maxScroll === 0) {
    return {scale, scrollY: 0};
  }
  const trackLen = screen.height - 2 * bar.trackTop - 1;
  const thumbLen = (trackLen * screen.height) / content;
  const travel = Math.max(1, trackLen - thumbLen);
  const offset = bar.thumbTop - bar.trackTop;
  const frac = offset <= EDGE_SNAP_SCREEN_PX ? 0 : offset >= travel - EDGE_SNAP_SCREEN_PX ? 1 : offset / travel;
  return {scale, scrollY: frac * maxScroll};
}

export const pageToScreen = (p: Point, v: Viewport): Point => ({x: p.x * v.scale, y: p.y * v.scale - v.scrollY});
export const screenToPage = (p: Point, v: Viewport): Point => ({x: p.x / v.scale, y: (p.y + v.scrollY) / v.scale});

export function boxOnScreen(box: BoxOrigin, pane: Size, v: Viewport): Rect {
  const size = boxSize(pane);
  const {x, y} = pageToScreen(box, v);
  return {x, y, width: size.width * v.scale, height: size.height * v.scale};
}

/**
 * A pane stroke placed in the box on the page. Points closer than `minStep` page px to the previous
 * one are dropped (the last is kept); pressure is clamped into NOTE's visible range.
 */
export function paneToPage(s: PaneStroke, box: BoxOrigin, minStep = 0.5): PageStroke {
  const points: Point[] = [];
  const pressures: number[] = [];
  s.xs.forEach((x, i) => {
    const p = {x: box.x + x / ZOOM, y: box.y + s.ys[i] / ZOOM};
    const prev = points[points.length - 1];
    if (prev && i !== s.xs.length - 1 && Math.hypot(p.x - prev.x, p.y - prev.y) < minStep) {
      return;
    }
    points.push(p);
    pressures.push(Math.min(MAX_PRESSURE, Math.max(MIN_PRESSURE, Math.round(s.pressures[i] * MAX_PRESSURE))));
  });
  return {points, pressures};
}

/** NOTE's pen: SDK codes, or the firmware's (this host reports 16 for the ink pen); thickness in NOTE's units. */
export interface Pen {
  readonly type: number;
  readonly color: number;
  readonly thickness: number;
}

/** A page stroke as the pane draws it (page px; pressures 0..4096). */
export interface InkStroke {
  readonly points: readonly Point[];
  readonly pressures: readonly number[];
  readonly pen: Pen;
}

/** The page's strokes as the Rust core takes them: per stroke `[n, type, color, thickness]`, then `n` × page x, y and pressure 0..1. */
export const pageRecords = (strokes: readonly InkStroke[]): number[] =>
  strokes.flatMap(s => [
    s.points.length,
    s.pen.type,
    s.pen.color,
    s.pen.thickness,
    ...s.points.flatMap((p, i) => [p.x, p.y, (s.pressures[i] ?? MAX_PRESSURE) / MAX_PRESSURE]),
  ]);

/** Line pitch from ruling ys (their median gap), or null without a regular ruling. */
export function rulingPitch(rulings: readonly number[]): number | null {
  const gaps = rulings
    .slice(1)
    .map((y, i) => y - rulings[i])
    .filter(g => g > 8)
    .sort((a, b) => a - b);
  return gaps.length >= 3 ? gaps[Math.floor(gaps.length / 2)] : null;
}

/** The pane's writing area (screen px). */
export interface PaneArea {
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const startsInPane = (first: Point, area: PaneArea, v: Viewport): boolean => {
  const p = pageToScreen(first, v);
  return p.y >= area.top && p.y <= area.top + area.height && p.x >= 0 && p.x <= area.width;
};

/** Largest difference between two point lists' first and last points; Infinity unless equally long. */
export const endpointOffset = (a: readonly Point[], b: readonly Point[]): number =>
  a.length !== b.length || a.length === 0
    ? Infinity
    : Math.max(...[0, a.length - 1].flatMap(i => [Math.abs(a[i].x - b[i].x), Math.abs(a[i].y - b[i].y)]));

/** Page px within which two reads of the same stroke agree (NOTE stores points as floats). */
const SAME_STROKE_PAGE_PX = 1.5;

export const sameStroke = (a: readonly Point[], b: readonly Point[]): boolean => endpointOffset(a, b) <= SAME_STROKE_PAGE_PX;

/**
 * The page strokes that are NOTE's copies of pane strokes: a copy counts only if exactly one page
 * stroke matches it and no other copy claimed that stroke, so an ambiguous match finds nothing.
 */
export function matchCopies<S extends {readonly points: readonly Point[]}>(
  copies: readonly {readonly points: readonly Point[]}[],
  strokes: readonly S[],
): S[] {
  const found = new Set<S>();
  for (const c of copies) {
    const hits = strokes.filter(st => sameStroke(st.points, c.points));
    if (hits.length === 1) {
      found.add(hits[0]);
    }
  }
  return [...found];
}

/** EMR digitizer extents for a 1404×1872 portrait page (sn-plugin-lib PointUtils). */
const EMR_MAX = {x: 15819, y: 11864};

/** The EMR extents a NOTE stroke's points are in (its element's maxX and maxY). */
interface EmrFrame {
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * NOTE's pen-up events carry raw EMR units (measured x≈12888, y≈8341 in the pane), unlike
 * getElements. Converted as the SDK's PointUtils.emrPoint2Android, to the panel's rotation-0 px.
 */
export const emrToPanel = (p: Point, panel: Size): Point => ({
  x: panel.width - 1 - p.y / (EMR_MAX.y / (panel.width - 1)),
  y: p.x / (EMR_MAX.x / (panel.height - 1)),
});

/** A panel (rotation-0) point in screen px: the inverse of Rotation.kt's toNatural. */
export function naturalToScreen(n: Point, rotation: number, panel: Size): Point {
  switch (rotation) {
    case 1:
      return {x: n.y, y: panel.width - n.x};
    case 2:
      return {x: panel.width - n.x, y: panel.height - n.y};
    case 3:
      return {x: panel.height - n.y, y: n.x};
    default:
      return n;
  }
}

/** NOTE's own frame for a page it shows in landscape: the page at 1872×2496 (NOTE's log, PointUtils). */
const EMR_LANDSCAPE_PAGE = {maxX: 21098, maxY: 15819};

/** The page the two EMR frames above belong to. */
const EMR_PAGE: Size = {width: 1404, height: 1872};

/** A stroke as NOTE stores it: whole EMR units, about 8 per page px (11 in landscape). */
export interface EmrStroke {
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  readonly pressures: readonly number[];
  readonly thickness: number;
}

/**
 * A page stroke in the frame NOTE stores it in at this display rotation (its stroke2Jni and
 * androidPoints2EmrInPlace, without their rounding to page px, which makes small writing shaky).
 * Null for a page size whose frame isn't known.
 */
export function pageToEmr(s: PageStroke, thickness: number, rotation: number, page: Size): EmrStroke | null {
  if (page.width !== EMR_PAGE.width || page.height !== EMR_PAGE.height) {
    return null;
  }
  const landscape = rotation % 2 === 1;
  const {maxX, maxY} = landscape ? EMR_LANDSCAPE_PAGE : {maxX: EMR_MAX.x, maxY: EMR_MAX.y};
  return {
    xs: s.points.map(p => Math.round((p.y * maxX) / (page.height - 1))),
    ys: s.points.map(p => Math.round(((page.width - 1 - p.x) * maxY) / (page.width - 1))),
    pressures: s.pressures,
    thickness: landscape ? Math.round((thickness * 4) / 3) : thickness,
  };
}

/**
 * A pen-up point (EMR) in page px. In the digitizer's frame it is fixed to the panel: through the
 * display rotation and NOTE's viewport. In NOTE's landscape frame it is the page at 4/3, as
 * emrPoint2Android maps it.
 */
export function noteEmrToPage(p: Point, frame: EmrFrame, rotation: number, panel: Size, v: Viewport, page: Size): Point {
  if (frame.maxX !== EMR_LANDSCAPE_PAGE.maxX || frame.maxY !== EMR_LANDSCAPE_PAGE.maxY) {
    return screenToPage(naturalToScreen(emrToPanel(p, panel), rotation, panel), v);
  }
  const k = frame.maxY / EMR_MAX.y;
  const shown = {width: page.width * k, height: page.height * k};
  return {
    x: (shown.width - 1 - (p.y * (shown.width - 1)) / frame.maxY) / k,
    y: (p.x * (shown.height - 1)) / frame.maxX / k,
  };
}
