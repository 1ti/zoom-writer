/** An in-memory NOTE and pane behind the mocked SDK and native module, for the session's tests. */
import type {Point} from 'sn-plugin-lib';
import type {EmrStroke} from '../src/core/transform';

type Handler = (arg?: unknown) => void;

const fresh = () => ({
  path: '/a.note',
  page: 0,
  layer: 0,
  layersFail: false,
  rotation: 0,
  strokes: [] as FakeStroke[],
  pathFails: false,
  readFails: false,
  /** The SDK's cache can't be read. */
  pointsFail: false,
  insertFails: false,
  /** The host can't take strokes in NOTE's units. */
  exactFails: false,
  /** Runs once, after the next page read: an edit that slips in behind it. */
  afterRead: null as (() => void) | null,
  inserted: [] as {page: number; layer: number; points: Point[]}[],
  deleted: [] as string[],
  nativeCalls: [] as string[],
  /** Per repaint of the pane, whether it wiped the live ink. */
  repaints: [] as boolean[],
  /** What the pane draws: the strokes sent to it and not taken away (records of one stroke each). */
  drawn: [] as number[][],
  handlers: {} as Record<string, Handler>,
});

export const note = fresh();
export const resetNote = () => Object.assign(note, fresh());

const SCREEN = {width: 1404, height: 1872};
const EMR = {maxX: 15819, maxY: 11864};
const ok = (result: unknown) => ({success: true, result});
const failed = {success: false, error: {code: 1, message: 'fake'}};

let uuid = 0;
export function fakeStroke(name: string, num: number, points: Point[]) {
  const accessor = <T>(values: T[]) => ({
    size: async () => values.length,
    getRange: async (from: number, to: number) => values.slice(from, to),
    setRange: async (_from: number, _to: number, v: T[]) => {
      values.splice(0, values.length, ...v);
    },
  });
  const own = [...points];
  const stroke = {penType: 16, penColor: 0, points: accessor(own), pressures: accessor(own.map(() => 1000))};
  return {name, own, stroke, uuid: String(++uuid), type: 0, numInPage: num, layerNum: 0, thickness: 400, ...EMR};
}
export type FakeStroke = ReturnType<typeof fakeStroke>;

/** The pen-up event NOTE sends for page points: raw EMR (portrait; `rotation` 2 is upside down). */
export function penUp(points: Point[], rotation = 0): FakeStroke {
  const panel = points.map(p => (rotation === 2 ? {x: SCREEN.width - p.x, y: SCREEN.height - p.y} : p));
  const emr = panel.map(p => ({
    x: (p.y * EMR.maxX) / (SCREEN.height - 1),
    y: ((SCREEN.width - 1 - p.x) * EMR.maxY) / (SCREEN.width - 1),
  }));
  return fakeStroke('pen-up', 0, emr);
}

const fromEmr = (p: Point): Point => ({
  x: SCREEN.width - 1 - (p.y * (SCREEN.width - 1)) / EMR.maxY,
  y: (p.x * (SCREEN.height - 1)) / EMR.maxX,
});

/** The SDK's cache: what was read stays as it was, whatever happens on the page. */
const cache = new Map<string, FakeStroke>();
const byUuid = (uuids: string[]) => uuids.map(id => cache.get(id)!);

/** One record per stroke (see pageRecords). */
function split(records: number[]): number[][] {
  const out = [];
  for (let i = 0; i < records.length; i += 4 + records[i] * 3) {
    out.push(records.slice(i, i + 4 + records[i] * 3));
  }
  return out;
}

const answers: Record<string, (...args: never[]) => Promise<unknown>> = {
  delay: (ms: number) => new Promise(resolve => setTimeout(() => resolve(null), ms)),
  openPane: async () => ({
    width: 1304,
    height: 465,
    top: 1311,
    writingTop: 1407,
    rotation: note.rotation,
    screenWidth: SCREEN.width,
    screenHeight: SCREEN.height,
  }),
  loadPref: async () => null,
  setPageStrokes: async (uuids: string[]) => {
    note.drawn = byUuid(uuids).map(s => [s.own.length, 16, 0, 400, ...s.own.flatMap(p => [p.x, p.y, 1])]);
    return true;
  },
  strokePoints: async (uuids: string[]) => {
    if (note.pointsFail) {
      throw new Error('fake');
    }
    return byUuid(uuids).map(s => s.own.flatMap(p => [p.x, p.y]));
  },
  addStrokes: async (records: number[]) => {
    note.drawn.push(...split(records));
    return true;
  },
  removeStrokes: async (records: number[]) => {
    const starts = split(records).map(r => String(r.slice(4, 6)));
    note.drawn = note.drawn.filter(r => !starts.includes(String(r.slice(4, 6))));
    return true;
  },
  setBoxView: async (_x: number, _y: number, wipe: boolean) => {
    note.repaints.push(wipe);
    return true;
  },
  probeScrollbar: async () => null,
  insertStrokes: async (strokes: EmrStroke[], page: number, layer: number) => {
    if (note.exactFails) {
      throw new Error('fake');
    }
    if (note.insertFails) {
      return 'fake';
    }
    note.inserted.push(...strokes.map(s => ({page, layer, points: s.xs.map((x, i) => fromEmr({x, y: s.ys[i]}))})));
    return null;
  },
};
const recorded = (name: string) => async () => {
  note.nativeCalls.push(name);
  return true;
};
export const ZoomWriterNative = new Proxy(answers, {get: (known, name: string) => known[name] ?? recorded(name)});

const event = (name: string) => (handler: Handler) => {
  note.handlers[name] = handler;
  return {remove: () => delete note.handlers[name]};
};
export const nativeEvents = Object.fromEntries(
  ['stroke', 'penDown', 'control', 'boxMoved', 'closed', 'foreground'].map(name => [name, event(name)]),
);

export const Element = {TYPE_STROKE: 0};
export const PluginManager = {
  hasPermission: async () => 1,
  getPluginDirPath: async () => null,
  showPluginView: async () => true,
  closePluginView: async () => true,
};
export const PluginNoteAPI = {saveCurrentNote: async () => ok(true)};
export const PluginFileAPI = {
  getPageSize: async () => ok(SCREEN),
  getLayers: async () => (note.layersFail ? failed : ok([{layerId: note.layer, isCurrentLayer: true}])),
  getElement: async (_path: string, _page: number, num: number) => ok(note.strokes.find(s => s.numInPage === num)),
  getElements: async () => {
    const read = ok([...note.strokes]);
    note.strokes.forEach(s => cache.set(s.uuid, s));
    note.afterRead?.();
    note.afterRead = null;
    return note.readFails ? failed : read;
  },
};
export const PluginCommAPI = {
  getCurrentFilePath: async () => (note.pathFails ? failed : ok(note.path)),
  getCurrentPageNum: async () => ok(note.page),
  getPenInfo: async () => ok({type: 16, color: 0, width: 400}),
  recycleElement: () => undefined,
  createElement: async () => ok(fakeStroke('new', 0, [])),
  insertPageElements: async (els: FakeStroke[], page: number, layer: number) => {
    // The SDK refuses negative layers itself.
    if (note.insertFails || layer < 0) {
      return failed;
    }
    note.inserted.push(...els.map(e => ({page, layer, points: e.own})));
    return ok(true);
  },
  deletePageElements: async (nums: number[]) => {
    const gone = note.strokes.filter(s => nums.includes(s.numInPage));
    note.deleted.push(...gone.map(s => s.name));
    note.strokes = note.strokes.filter(s => !gone.includes(s));
    return ok(true);
  },
};
