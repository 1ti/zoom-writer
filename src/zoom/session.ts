/**
 * A zoom-writing session. The box lives on the page (page px) and is drawn through NOTE's viewport.
 * Pane strokes go into the box at a fixed zoom; the pane shows the box's strokes, drawn by the Rust
 * core. Writes to the open note, on its current layer: inserts pane strokes, deletes what the pane's
 * eraser hits, and deletes NOTE's own copies of pane strokes.
 */
import type {EmitterSubscription} from 'react-native';
import {Element, PluginManager, type Point, type Stroke} from 'sn-plugin-lib';
import {continuesWord, fit, newLine, nextSection, nudge, SECTION_FRAC, touchesSection, type Layout} from '../core/advance';
import {strokesHit} from '../core/erase';
import {
  boxOnScreen,
  boxSize,
  matchCopies,
  noteEmrToPage,
  pageRecords,
  paneToPage,
  rulingPitch,
  screenToPage,
  startsInPane,
  viewport,
  ZOOM,
  type BoxOrigin,
  type InkStroke,
  type PaneArea,
  type PaneStroke,
  type Pen,
  type Size,
  type Viewport,
} from '../core/transform';
import {log} from '../log';
import {later, repeat, sleep, type Timer} from '../native/timers';
import {nativeEvents, ZoomWriterNative as native, type PaneControl, type PaneInfo} from '../native/ZoomWriterNative';
import {loadBoxPlace, loadSettings, saveBoxPlace, type BoxPlace} from '../settings';
import {deleteOnPage, insertStrokes, recycle, saveNote} from '../sdk/elements';
import {openNote} from '../sdk/note';
import {currentFilePath, currentLayer, currentPageNum, currentPen, pageSize} from '../sdk/page';
import {loadTemplate, readStrokes, showPageStrokes, strokePoints, strokeStillAt, type PageStrokeRef} from '../sdk/pageContent';
import {ensurePermission, ensurePermissions} from '../sdk/permissions';

const ERASE_RADIUS_PAGE_PX = 4;
/** NOTE's landscape scrollbar on the left, its toolbar on the right. */
const LEFT_CLEARANCE_SCREEN_PX = 40;
const TOOLBAR_CLEARANCE_SCREEN_PX = 110;
const FIRST_OPEN_SCREEN = {x: 150, y: 300};
const NUDGE_PAGE_PX = 12;
/** The pen lifted for this long ends a word: letters come up to about 400 ms apart (user's log). */
const ADVANCE_DELAY_MS = 500;
/** A word goes on in the box it began in if its next letter comes this soon after the box moved on. */
const CARRY_MS = 1000;
/** NOTE's pen-ups this soon after pane writing are its copies of pane strokes, not page edits. */
const QUIET_AFTER_PANE_MS = 1500;
/** A word written on the page causes one reload. */
const RELOAD_DEBOUNCE_MS = 400;
/** The box's preview stays until NOTE has drawn the inserted stroke beneath it. */
const PREVIEW_HANDOFF_MS = 250;
/** NOTE answered "handwriting app is not open" 600 ms after a rotation (seen on device). */
const ROTATE_RESTART_MS = 600;
const ROTATE_RESTART_TRIES = 4;
const WATCH_MS = 1000;
/**
 * Waiting strokes go in once the pen has rested this long — a pause, not a gap between letters:
 * NOTE redraws the whole page after every insert, which drops the live ink mid-word.
 */
const FLUSH_REST_MS = 1200;
/** For our copy of the ink to reach the panel before NOTE's redraw drops the live ink. */
const OWN_INK_SHOW_MS = 300;
/** Looper timers fire up to this much early. */
const TIMER_SLACK_MS = 50;
/** NOTE must be idle before its copies go: deleting mid-processing crashed it (SIGSEGV in libratta_sn_process). */
const CLEANUP_REST_MS = 2500;
/** NOTE re-sends its ink state when a plugin view closes; ours stays open this long. */
const HANDBACK_VIEW_MS = 400;
const LASSO_PEN = 4;
const DEFAULT_PEN: Pen = {type: 16, color: 0, thickness: 400};
/** A pane stroke waiting to go in, and how it lands on the page. */
interface Pending {
  readonly stroke: PaneStroke;
  readonly ink: InkStroke;
}

/** NOTE's recording of a pane stroke (page px), deleted in [cleanup]. */
interface NoteCopy {
  readonly points: Point[];
  readonly layer: number;
}

type TimerKey = 'advance' | 'reload' | 'cleanup' | 'flush';

interface Session {
  readonly path: string;
  readonly page: number;
  /** The one selected in NOTE (see [followLayer]). */
  layer: number;
  readonly pane: PaneInfo;
  readonly pageSize: Size;
  readonly screen: Size;
  readonly boxSize: Size;
  readonly lineHeight: number;
  pen: Pen;
  view: Viewport;
  box: BoxOrigin;
  lineStart: number;
  /** Written since the last rest, inserted together by [flush]. */
  pending: Pending[];
  /** Strokes came or went since the lifted page was last drawn. */
  liftStale: boolean;
  /** Page px the page is lifted above the pane by, while the box is too low to be seen. */
  lift: number;
  noteCopies: NoteCopy[];
  /** NOTE's page editor is in front: commits wait otherwise. */
  inFront: boolean;
  penDown: boolean;
  penDownAt: number;
  lastPaneActivity: number;
  /** The box before it last moved on by itself, for letters of the same word written up to `until`. */
  carry: {readonly box: BoxOrigin; readonly until: number} | null;
  /** The pane still shows such letters where they were written, not with their word. */
  misplaced: boolean;
  queue: Promise<void>;
  readonly timers: Partial<Record<TimerKey, Timer>>;
  watch: Timer | null;
  watching: boolean;
  readonly subs: (EmitterSubscription | undefined)[];
}

let session: Session | null = null;
/** NOTE's last pen-up, kept without a session too, so a stopping cleanup sees writing after close. */
let lastNoteEventAt = 0;
/** Start and stop run one at a time; taps while one runs are ignored. */
let transition: Promise<void> = Promise.resolve();
let transitions = 0;
let restartTimer: Timer | null = null;

function serialised(op: () => Promise<void>): Promise<void> {
  transitions++;
  transition = transition
    .then(op)
    .catch(e => log('start/stop failed', String(e)))
    .finally(() => transitions--);
  return transition;
}

/** Runs [fn] after [ms] unless re-armed, disarmed or the session ended. */
function arm(s: Session, key: TimerKey, ms: number, fn: () => void): void {
  s.timers[key]?.cancel();
  s.timers[key] = later(() => {
    delete s.timers[key];
    if (session === s) {
      fn();
    }
  }, ms);
}

function disarm(s: Session, key: TimerKey): void {
  s.timers[key]?.cancel();
  delete s.timers[key];
}

/** SDK work runs one piece at a time, in order; a failure is logged and the queue goes on. */
function enqueue(s: Session, what: string, op: () => unknown): Promise<void> {
  s.queue = s.queue.then(op).then(
    () => undefined,
    e => log(`${what} failed`, String(e)),
  );
  return s.queue;
}

function layout(s: Session): Layout {
  const {scale} = s.view;
  return {
    minX: LEFT_CLEARANCE_SCREEN_PX / scale,
    lineStart: s.lineStart,
    right: (s.screen.width - TOOLBAR_CLEARANCE_SCREEN_PX) / scale,
    lineHeight: s.lineHeight,
    // The lift shows the page's lower part above the pane.
    bottom: s.pageSize.height,
  };
}

const paneArea = (s: Session): PaneArea => ({top: s.pane.writingTop, width: s.pane.width, height: s.pane.height});

const round1 = (v: number) => Math.round(v * 10) / 10;

/** For the logs the device tests assert on. */
const bounds = (pts: readonly Point[]) => ({
  x0: round1(Math.min(...pts.map(p => p.x))),
  y0: round1(Math.min(...pts.map(p => p.y))),
  x1: round1(Math.max(...pts.map(p => p.x))),
  y1: round1(Math.max(...pts.map(p => p.y))),
});

const resting = (s: Session, ms: number) => !s.penDown && Date.now() - s.lastPaneActivity >= ms - TIMER_SLACK_MS;

const isQuiet = (s: Session) => !s.penDown && Date.now() - Math.max(s.lastPaneActivity, lastNoteEventAt) >= CLEANUP_REST_MS;

async function stillOnPage(s: Session): Promise<boolean> {
  const [path, page] = await Promise.all([openNote(), currentPageNum()]);
  return s.inFront && path === s.path && page.ok && page.value === s.page;
}

/** Only a definite answer counts: a failed SDK call is no reason to stop. */
async function pageChanged(s: Session): Promise<boolean> {
  const [path, page] = await Promise.all([currentFilePath(), currentPageNum()]);
  return path.ok && page.ok && (path.value !== s.path || page.value !== s.page);
}

/** The layer selected in NOTE: strokes go there, from the pane and from the page. Unknown: the last one stays. */
async function followLayer(s: Session): Promise<void> {
  const layer = await currentLayer(s.path, s.page);
  if (layer !== null && layer !== s.layer) {
    s.layer = layer;
    log('layer', layer);
    await native?.setNoteLayer(layer);
  }
}

/** NOTE's scroll (landscape only); true if it changed. */
async function refreshViewport(s: Session): Promise<boolean> {
  if (s.pageSize.height * s.view.scale <= s.screen.height) {
    return false;
  }
  const next = viewport(s.screen, s.pageSize, (await native?.probeScrollbar()) ?? null);
  const changed = Math.abs(next.scrollY - s.view.scrollY) > 0.5;
  s.view = next;
  return changed;
}

/** The box keeps one line of the page visible below it; lower than that, the page is lifted (GoodNotes-style). */
function liftFor(s: Session): number {
  const visibleBottom = (s.pane.top + s.view.scrollY) / s.view.scale;
  return Math.max(0, s.box.y + s.boxSize.height + s.lineHeight - visibleBottom);
}

function showLift(s: Session): void {
  if (s.inFront) {
    s.liftStale = false;
    native?.setLift(s.lift > 0 ? s.view.scrollY / s.view.scale + s.lift : -1, s.view.scale);
  }
}

/** Not over NOTE's own screens or after the session: [onForeground] draws it on return. */
function drawBox(s: Session): void {
  if (session !== s || !s.inFront) {
    return;
  }
  const lift = liftFor(s);
  if (lift !== s.lift) {
    s.lift = lift;
    log('lift', {page: round1(lift)});
    showLift(s);
  }
  const r = boxOnScreen({x: s.box.x, y: s.box.y - s.lift}, s.pane, s.view);
  native?.showBox(Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height));
}

/** The pane and the lift show the page as it is now. [wipe]: the live ink over it goes. */
function showContext(s: Session, wipe = true): void {
  refreshLift(s);
  if (wipe) {
    s.misplaced = false;
  }
  native?.setBoxView(s.box.x, s.box.y, wipe);
}

function refreshLift(s: Session): void {
  if (s.lift > 0 && s.liftStale) {
    showLift(s);
  }
}

/** A stroke more for the pane and the lift to draw. */
function addInk(s: Session, ink: InkStroke): void {
  native?.addStrokes(pageRecords([ink]));
  s.liftStale = true;
}

async function reloadPage(s: Session): Promise<void> {
  if (await showPageStrokes(s.path, s.page)) {
    native?.addStrokes(pageRecords(s.pending.map(p => p.ink)));
    s.liftStale = true;
  }
}

function moveTo(s: Session, next: BoxOrigin | null): void {
  if (session !== s) {
    return;
  }
  if (next === null) {
    log('end of usable area');
    return;
  }
  s.carry = null;
  s.box = next;
  log('box', {x: round1(next.x), y: round1(next.y)});
  drawBox(s);
  showContext(s);
  // The pane was just repainted with the waiting strokes in it: NOTE's redraw can't drop them now.
  enqueue(s, 'commit', () => flush(s, false));
}

/**
 * Inserts the batch with one call (NOTE redraws the page after each insert), on the page it was
 * written for even if NOTE has turned it since. Null if it must wait: NOTE isn't in front or refused.
 */
async function insert(s: Session, batch: readonly Pending[]): Promise<Pending[] | null> {
  const [path] = await Promise.all([currentFilePath(), followLayer(s)]);
  if (!s.inFront || !path.ok) {
    log('commit waits: NOTE not in front or not answering');
    return null;
  }
  if (path.value !== s.path) {
    log('commit dropped: another note is open');
    return [];
  }
  const t0 = Date.now();
  // An empty stroke can't be drawn, and would hold up the others.
  const sent = batch.filter(p => p.ink.points.length > 0);
  if (sent.length === 0) {
    return [];
  }
  const inserted = await insertStrokes(
    sent.map(p => p.ink),
    s.page,
    s.layer,
    s.pane.rotation,
    s.pageSize,
  );
  const ms = Date.now() - t0;
  if (!inserted.ok) {
    log('insert failed', inserted.error);
  }
  sent.forEach(({ink, stroke}) =>
    log('commit', {ok: inserted.ok, ms, points: ink.points.length, id: stroke.id, ...bounds(ink.points)}),
  );
  return inserted.ok ? sent : null;
}

/**
 * Inserts the waiting strokes; they wait on if that fails. At rest ([ownInkFirst]) the pane first
 * paints its own copy under the live ink, so NOTE's redraw reveals the same strokes; box moves skip
 * that (they repaint anyway).
 */
async function flush(s: Session, ownInkFirst: boolean): Promise<void> {
  if (s.pending.length === 0) {
    return;
  }
  if (ownInkFirst) {
    if (s.misplaced) {
      showContext(s);
    } else {
      await native?.repaintPane();
    }
    await sleep(OWN_INK_SHOW_MS);
    if (!resting(s, FLUSH_REST_MS)) {
      log('flush deferred: writing resumed');
      return;
    }
  }
  const batch = [...s.pending];
  const inserted = await insert(s, batch);
  if (!inserted) {
    return;
  }
  s.pending = s.pending.slice(batch.length); // strokes written meanwhile stay
  later(() => batch.forEach(p => native?.dropPreview(p.stroke.id)), PREVIEW_HANDOFF_MS);
  refreshLift(s); // before the preview over it goes
}

/**
 * Deletes strokes just read from the page. Deletes go by num, which any edit since the read shifts
 * onto other strokes, so each is re-checked first; false if the page changed or NOTE refused.
 */
async function deleteStrokes(s: Session, strokes: readonly PageStrokeRef[], layer: number): Promise<boolean> {
  const unchanged = await Promise.all(strokes.map(st => strokeStillAt(s.path, s.page, st.num, st.points)));
  if (unchanged.includes(false) || !(await stillOnPage(s))) {
    log('delete dropped: the page changed meanwhile');
    return false;
  }
  const nums = strokes.map(st => st.num);
  const deleted = await deleteOnPage(nums, s.page, layer);
  if (!deleted.ok) {
    log('delete failed', deleted.error);
  }
  return deleted.ok;
}

/** Deletes the page strokes the pane's eraser hit, each re-checked right before the delete. */
async function erase(s: Session, stroke: PaneStroke, box: BoxOrigin): Promise<void> {
  if (!(await stillOnPage(s)) || !(await ensurePermission('FILE:DELETE'))) {
    log('erase skipped');
    return;
  }
  await followLayer(s);
  const strokes = await readStrokes(s.path, s.page, s.layer);
  if (!strokes) {
    return;
  }
  const hit = strokesHit(
    paneToPage(stroke, box, 0).points,
    strokes.map(st => st.points),
    ERASE_RADIUS_PAGE_PX,
  ).map(i => strokes[i]);
  if (hit.length > 0) {
    const ok = await deleteStrokes(s, hit, s.layer);
    log('erase', {hit: hit.length, ok});
    if (ok) {
      native?.removeStrokes(pageRecords(hit));
      s.liftStale = true;
    }
  }
  showContext(s); // clears the eraser's trail too
}

function scheduleCleanup(s: Session): void {
  arm(s, 'cleanup', CLEANUP_REST_MS, () => (isQuiet(s) ? enqueue(s, 'cleanup', () => cleanup(s)) : scheduleCleanup(s)));
}

/**
 * Deletes NOTE's copies of pane strokes, NOTE idle: one fresh read per layer, unambiguous matches
 * only. Copies that couldn't be deleted now wait for the next cleanup.
 */
async function cleanup(s: Session): Promise<void> {
  const copies = s.noteCopies;
  s.noteCopies = [];
  for (const layer of new Set(copies.map(c => c.layer))) {
    const mine = copies.filter(c => c.layer === layer);
    const strokes = await readStrokes(s.path, s.page, layer);
    const found = matchCopies(mine, strokes ?? []);
    const quiet = isQuiet(s);
    const done = strokes !== null && quiet && (found.length === 0 || (await deleteStrokes(s, found, layer)));
    log('cleanup', {copies: mine.length, matched: found.length, done});
    if (!done) {
      s.noteCopies.push(...mine);
    }
    if (!quiet && session === s) {
      scheduleCleanup(s);
    }
  }
}

/** The word is finished: the next section, unless the pen is down again already. */
function advance(s: Session): void {
  if (session !== s || s.penDown) {
    return;
  }
  const from = s.box;
  moveTo(s, nextSection(s.box, s.boxSize, layout(s)));
  s.carry = {box: from, until: Date.now() + CARRY_MS};
}

/** The box a stroke belongs to: the current one, or the last if it goes on with a word from there. */
function boxFor(s: Session, stroke: PaneStroke): BoxOrigin {
  if (s.carry && s.penDownAt <= s.carry.until && continuesWord(stroke.xs[0], s.pane.width)) {
    s.carry = {...s.carry, until: Date.now() + CARRY_MS};
    return s.carry.box;
  }
  s.carry = null;
  return s.box;
}

function onStroke(s: Session, stroke: PaneStroke): void {
  s.penDown = false;
  s.lastPaneActivity = Date.now();
  const box = stroke.eraser ? s.box : boxFor(s, stroke);
  if (stroke.eraser) {
    enqueue(s, 'erase', async () => {
      await flush(s, false);
      await erase(s, stroke, box);
    });
    return;
  }
  const ink = {...paneToPage(stroke, box), pen: s.pen};
  s.pending.push({stroke, ink});
  addInk(s, ink);
  arm(s, 'flush', FLUSH_REST_MS, () =>
    resting(s, FLUSH_REST_MS) ? enqueue(s, 'commit', () => flush(s, true)) : log('flush deferred', {penDown: s.penDown}),
  );
  if (s.carry) {
    log('word carried on', {id: stroke.id});
    s.misplaced = true;
    native?.dropPreview(stroke.id); // it shows in the new box
    arm(s, 'advance', ADVANCE_DELAY_MS, () => showContext(s)); // the letters move to their word
  } else if (touchesSection(Math.max(...stroke.xs), s.pane.width)) {
    arm(s, 'advance', ADVANCE_DELAY_MS, () => enqueue(s, 'move', () => advance(s)));
  }
}

const STEPS: Record<PaneControl, (b: BoxOrigin, size: Size, l: Layout) => BoxOrigin | null> = {
  BACK_BOX: (b, size, l) => nudge(b, size, l, -size.width * (1 - SECTION_FRAC), 0),
  BACK: (b, size, l) => nudge(b, size, l, -NUDGE_PAGE_PX, 0),
  FORWARD: (b, size, l) => nudge(b, size, l, NUDGE_PAGE_PX, 0),
  FORWARD_BOX: nextSection,
  UP: (b, size, l) => nudge(b, size, l, 0, -NUDGE_PAGE_PX),
  DOWN: (b, size, l) => nudge(b, size, l, 0, NUDGE_PAGE_PX),
  NEW_LINE: newLine,
};

function onControl(s: Session, c: PaneControl): void {
  disarm(s, 'advance');
  // Computed in the queue, from where earlier moves left the box.
  enqueue(s, 'move', () => moveTo(s, STEPS[c](s.box, s.boxSize, layout(s))));
}

/** Dropped by its grip: lines now start here too. Back where it was if it doesn't fit there. */
async function onBoxMoved(s: Session, screenPos: Point): Promise<void> {
  disarm(s, 'advance');
  await refreshViewport(s);
  if (session !== s) {
    return;
  }
  const p = screenToPage(screenPos, s.view);
  const placed = fit({x: p.x, y: p.y + s.lift}, s.boxSize, layout(s));
  if (placed) {
    s.carry = null;
    s.box = placed;
    s.lineStart = placed.x;
    log('box', {x: round1(placed.x), y: round1(placed.y), dragged: true});
    rememberBox(s);
    showContext(s);
    enqueue(s, 'commit', () => flush(s, false));
  }
  drawBox(s);
}

/**
 * NOTE recorded strokes (writing, erasing, lasso on the page; and its copies of pane strokes).
 * Copies are collected for [cleanup]; anything else reloads the page shortly after.
 */
export async function onNoteChanged(elements: Element[]): Promise<void> {
  lastNoteEventAt = Date.now();
  try {
    const s = session;
    if (!s) {
      return;
    }
    let copies = false;
    for (const el of elements) {
      copies = (await takeNoteStroke(s, el)) || copies;
    }
    if (copies || Date.now() - s.lastPaneActivity < QUIET_AFTER_PANE_MS) {
      return;
    }
    arm(s, 'reload', RELOAD_DEBOUNCE_MS, () =>
      enqueue(s, 'reload', async () => {
        await reloadPage(s);
        if (session === s) {
          showContext(s);
        }
      }),
    );
  } finally {
    recycle(elements);
  }
}

/** True for NOTE's copy of a pane stroke (queued for deletion); page writing goes into the pane at once. */
async function takeNoteStroke(s: Session, el: Element): Promise<boolean> {
  if (el.type !== Element.TYPE_STROKE || !el.stroke || el.stroke.penType === LASSO_PEN) {
    return false;
  }
  const points = await notePagePoints(s, el);
  if (!points) {
    return false;
  }
  if (s.inFront && startsInPane(points[0], paneArea(s), s.view)) {
    s.noteCopies.push({points, layer: el.layerNum});
    scheduleCleanup(s);
    return true;
  }
  await showNoteInk(s, el.stroke, el.thickness, points);
  return false;
}

/** Pen-up points arrive in EMR units, unlike the page's own strokes. */
async function notePagePoints(s: Session, el: Element): Promise<Point[] | null> {
  const raw = await strokePoints(el);
  if (!raw) {
    return null;
  }
  const {width, height} = s.screen;
  const panel = {width: Math.min(width, height), height: Math.max(width, height)};
  const frame = {maxX: el.maxX, maxY: el.maxY};
  const points = raw.map(p => noteEmrToPage(p, frame, s.pane.rotation, panel, s.view, s.pageSize));
  log('note stroke', {frame, emr: bounds(raw), page: bounds(points)});
  return points;
}

/** Instead of after the reload that follows. Kept ink: the pen is on the page. */
async function showNoteInk(s: Session, stroke: Stroke, thickness: number, points: Point[]): Promise<void> {
  const n = await stroke.pressures.size();
  const pressures = n === points.length ? await stroke.pressures.getRange(0, n) : [];
  addInk(s, {points, pressures, pen: {type: stroke.penType, color: stroke.penColor, thickness}});
  const {x, y} = s.box;
  if (points.some(p => p.x >= x && p.x <= x + s.boxSize.width && p.y >= y && p.y <= y + s.boxSize.height)) {
    showContext(s, false);
  }
}

/** Back from NOTE's own screens: re-sync, insert what waited; stop if the note or page changed. */
async function onForeground(s: Session, inFront: boolean): Promise<void> {
  s.inFront = inFront;
  log('NOTE in front', inFront);
  if (!inFront) {
    return;
  }
  if (await pageChanged(s)) {
    log('note or page changed while away: stopping');
    await serialised(stop);
    return;
  }
  await refreshViewport(s);
  drawBox(s);
  await enqueue(s, 'reload', async () => {
    await reloadPage(s);
    showContext(s);
    await flush(s, false);
  });
}

const setLiveInk = (pen: Pen) => native?.setLiveInk(pen.type, pen.color, pen.thickness);

/** A pen picked in NOTE's toolbar: new strokes, the live ink and the page use it. */
async function followPen(s: Session): Promise<void> {
  const pen = await currentPen();
  if (!pen || (pen.type === s.pen.type && pen.color === s.pen.color && pen.thickness === s.pen.thickness)) {
    return;
  }
  s.pen = pen;
  log('pen', pen);
  await native?.setNotePen(pen.type, pen.thickness, pen.color);
  await setLiveInk(pen);
}

/** The pen, the page (a page turn ends the session), the layer and, in landscape, the scroll. */
async function watch(s: Session): Promise<void> {
  if (s.watching) {
    return;
  }
  s.watching = true;
  try {
    await followPen(s);
    if (!s.inFront) {
      return;
    }
    if (await pageChanged(s)) {
      log('note or page changed: stopping');
      await serialised(stop);
      return;
    }
    // Neither changes under a writing pen, and the scroll takes a screen capture.
    if (resting(s, WATCH_MS)) {
      await followLayer(s);
      if (await refreshViewport(s)) {
        drawBox(s);
      }
    }
  } finally {
    s.watching = false;
  }
}

async function start(): Promise<void> {
  if (session || !native) {
    return;
  }
  const perms = await ensurePermissions(['FILE:READ', 'FILE:WRITE', 'FILE:DELETE']);
  if (perms !== 'held') {
    log('refused: permissions', {perms});
    await native.toast(
      perms === 'askAgain' ? 'Zoom Writer: permission saved, tap Zoom Writer again' : 'Zoom Writer needs file access',
    );
    return;
  }
  const [path, page, selected] = await Promise.all([openNote(), currentPageNum(), currentPen()]);
  if (path === null || !page.ok) {
    log('refused: no note open');
    return;
  }
  const size = await pageSize(path, page.value);
  if (!size.ok) {
    log('refused: page size unavailable', size.error);
    return;
  }
  const pen = selected ?? DEFAULT_PEN;
  const [selectedLayer, settings, place] = await Promise.all([currentLayer(path, page.value), loadSettings(), loadBoxPlace()]);
  const layer = selectedLayer ?? 0;
  await native.setNotePen(pen.type, pen.thickness, pen.color);
  // NOTE numbers pages from 1 (its log: mCurrentPageNumber 2 on page 2/2), the SDK from 0.
  const pane = await native.openPane(settings.paneHeight, ZOOM, SECTION_FRAC, page.value + 1, layer);
  try {
    await begin({path, page: page.value, layer, pageSize: size.value, pen, lineGap: settings.lineGap, place}, pane);
  } catch (e) {
    await native.closePane();
    throw e;
  }
}

/** What [start] learned before opening the pane. */
interface Opening {
  readonly path: string;
  readonly page: number;
  readonly layer: number;
  readonly pageSize: Size;
  readonly pen: Pen;
  readonly lineGap: number;
  readonly place: BoxPlace | null;
}

async function begin({path, page, layer, pageSize: pageSz, pen, lineGap, place}: Opening, pane: PaneInfo): Promise<void> {
  const screen = {width: pane.screenWidth, height: pane.screenHeight};
  const [, rulings, bar] = await Promise.all([
    showPageStrokes(path, page),
    loadTemplate(path, page, pageSz.width),
    native!.probeScrollbar(),
  ]);
  const view = viewport(screen, pageSz, bar);
  await setLiveInk(pen);
  const size = boxSize(pane);
  const origin = screenToPage(FIRST_OPEN_SCREEN, view);
  const s: Session = {
    path,
    page,
    layer,
    pane,
    pageSize: pageSz,
    screen,
    boxSize: size,
    lineHeight: lineGap || (rulingPitch(rulings) ?? size.height / 3),
    pen,
    view,
    box: origin,
    lineStart: place?.lineStart ?? origin.x,
    pending: [],
    liftStale: true,
    lift: 0,
    noteCopies: [],
    inFront: true,
    penDown: false,
    penDownAt: 0,
    lastPaneActivity: 0,
    carry: null,
    misplaced: false,
    queue: Promise.resolve(),
    timers: {},
    watch: null,
    watching: false,
    subs: [],
  };
  // Back where the last session left the box, if it still fits (the pane may be taller now).
  s.box = (place && fit(place, s.boxSize, layout(s))) || s.box;
  s.subs.push(
    nativeEvents.stroke(stroke => onStroke(s, stroke)),
    nativeEvents.penDown(() => {
      s.penDown = true;
      s.penDownAt = s.lastPaneActivity = Date.now();
      disarm(s, 'advance');
      disarm(s, 'flush');
    }),
    nativeEvents.control(c => onControl(s, c)),
    nativeEvents.boxMoved(p => onBoxMoved(s, p).catch(e => log('move failed', String(e)))),
    nativeEvents.foreground(inFront => onForeground(s, inFront).catch(e => log('foreground failed', String(e)))),
    nativeEvents.closed(reason =>
      serialised(stop).then(() => {
        if (reason === 'rotation') {
          restartAfterRotation(ROTATE_RESTART_TRIES);
        }
      }),
    ),
  );
  s.watch = repeat(() => watch(s).catch(e => log('watch failed', String(e))), WATCH_MS);
  session = s;
  moveTo(s, s.box);
  log('session started', {
    rotation: pane.rotation,
    screen,
    page: pageSz,
    view,
    bar,
    box: s.box,
    boxSize: size,
    lineHeight: s.lineHeight,
    pane: {top: pane.top, writingTop: pane.writingTop, width: pane.width, height: pane.height},
    layout: layout(s),
  });
}

const rememberBox = (s: Session) =>
  saveBoxPlace({x: s.box.x, y: s.box.y, lineStart: s.lineStart}).catch(e => log('box not saved', String(e)));

async function stop(): Promise<void> {
  const s = session;
  session = null;
  if (s) {
    rememberBox(s);
    Object.values(s.timers).forEach(t => t?.cancel());
    s.watch?.cancel();
    s.subs.forEach(sub => sub?.remove());
  }
  await native?.hideBox();
  await native?.closePane();
  if (!s) {
    return;
  }
  await s.queue;
  s.penDown = false; // the pane is gone
  s.inFront = (await native?.isNoteInFront()) ?? false;
  await flush(s, false);
  if (s.pending.length > 0) {
    log('stop: strokes not inserted', {strokes: s.pending.length});
  }
  if (s.noteCopies.length > 0) {
    for (let tries = 0; tries < 4 && !isQuiet(s); tries++) {
      await sleep(CLEANUP_REST_MS);
    }
    if ((await native?.isNoteInFront()) && (await stillOnPage(s))) {
      await cleanup(s);
    } else {
      log('stop: NOTE not in front, copies kept', {copies: s.noteCopies.length});
    }
  }
  if (await stillOnPage(s)) {
    await saveNote(s.path);
  }
  await nudgeNoteToReclaim();
  log('session stopped');
}

/** NOTE re-sends its ink state (app, page, areas, pen) when a plugin view closes. */
async function nudgeNoteToReclaim(): Promise<void> {
  const shown = await PluginManager.showPluginView();
  await sleep(HANDBACK_VIEW_MS);
  const closed = await PluginManager.closePluginView();
  log('handback', {shown, closed});
}

/** NOTE may still be laying out after a rotation, so a refusal is retried. */
function restartAfterRotation(tries: number): void {
  restartTimer = later(() => {
    restartTimer = null;
    serialised(async () => {
      if (!session) {
        await start();
      }
      if (!session && tries > 1) {
        restartAfterRotation(tries - 1);
      }
    });
  }, ROTATE_RESTART_MS);
}

function cancelRestart(): void {
  restartTimer?.cancel();
  restartTimer = null;
}

export function toggleSession(): Promise<void> {
  if (transitions > 0) {
    log('busy: still starting or stopping');
    return transition;
  }
  cancelRestart();
  return serialised(() => (session ? stop() : start()));
}

export function closeSession(): Promise<void> {
  cancelRestart();
  return serialised(stop);
}
