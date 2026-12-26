import type {Point} from 'sn-plugin-lib';

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

const segmentsCross = (a: Point, b: Point, c: Point, d: Point): boolean =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;

const polylinesCross = (p: readonly Point[], q: readonly Point[]): boolean =>
  p.slice(1).some((b, i) => q.slice(1).some((d, j) => segmentsCross(p[i], b, q[j], d)));

/** A single point counts as a degenerate segment. */
const polylineDistance = (p: Point, line: readonly Point[]): number =>
  line.length === 1
    ? Math.hypot(p.x - line[0].x, p.y - line[0].y)
    : line.slice(1).reduce((d, b, i) => Math.min(d, segmentDistance(p, line[i], b)), Infinity);

interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function boundsOf(pts: readonly Point[], pad: number): Bounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const {x, y} of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return {minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad};
}

const overlaps = (a: Bounds, b: Bounds) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** The pane samples far denser than page px; points closer than `step` to the last kept go. */
const thin = (pts: readonly Point[], step: number): Point[] =>
  pts.reduce<Point[]>((kept, p, i) => {
    const last = kept[kept.length - 1];
    if (!last || i === pts.length - 1 || Math.hypot(p.x - last.x, p.y - last.y) >= step) {
      kept.push(p);
    }
    return kept;
  }, []);

/** Even-odd rule, the polygon closed from its last point to its first. */
const insidePolygon = (p: Point, poly: readonly Point[]): boolean =>
  poly.reduce((inside, a, i) => {
    const b = poly[(i + 1) % poly.length];
    return a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y) ? !inside : inside;
  }, false);

const enclosedArea = (poly: readonly Point[]): number =>
  Math.abs(poly.reduce((sum, a, i) => sum + a.x * poly[(i + 1) % poly.length].y - poly[(i + 1) % poly.length].x * a.y, 0)) / 2;

/**
 * Like NOTE's region eraser, the eraser path is closed from its end to its start and what lies
 * inside goes too, once it encloses this share of its bounds (a circle: 0.79; a line or a scrub
 * over the same ground: ~0).
 */
const LOOP_AREA_FRAC = 1 / 4;

const isLoop = (path: readonly Point[], b: Bounds, radius: number): boolean => {
  const area = (b.maxX - b.minX - 2 * radius) * (b.maxY - b.minY - 2 * radius);
  return path.length >= 3 && area > 0 && enclosedArea(path) >= area * LOOP_AREA_FRAC;
};

/**
 * Indices of the strokes an eraser path deletes (page px): those within `radius` of it or crossing
 * it, and, when the closed path encloses an area, those with a point inside. Strokes whose bounds
 * miss the eraser's skip the point tests (a dense page took ~10 s on the device otherwise).
 */
export function strokesHit(eraser: readonly Point[], strokes: readonly (readonly Point[])[], radius: number): number[] {
  if (eraser.length === 0) {
    return [];
  }
  // Moves the path by at most radius/4, so the hit set barely changes.
  const path = thin(eraser, radius / 4);
  const reach = boundsOf(path, radius);
  const near = (p: Point) => p.x >= reach.minX && p.x <= reach.maxX && p.y >= reach.minY && p.y <= reach.maxY;
  const loop = isLoop(path, reach, radius);
  const hit = (stroke: readonly Point[]) =>
    stroke.length > 0 &&
    overlaps(reach, boundsOf(stroke, 0)) &&
    ((loop && stroke.some(p => near(p) && insidePolygon(p, path))) ||
      stroke.some(p => near(p) && polylineDistance(p, path) <= radius) ||
      path.some(e => polylineDistance(e, stroke) <= radius) ||
      polylinesCross(stroke, path));
  return strokes.flatMap((stroke, i) => (hit(stroke) ? [i] : []));
}
