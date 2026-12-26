import type {Element, Point} from 'sn-plugin-lib';
import {closeSession, onNoteChanged, toggleSession} from '../src/zoom/session';
import {fakeStroke, note, penUp, resetNote, type FakeStroke} from './fakeNote';

jest.mock('sn-plugin-lib', () => require('./fakeNote'));
jest.mock('../src/native/ZoomWriterNative', () => require('./fakeNote'));
jest.mock('../src/log', () => ({log: () => undefined}));

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const line = (x: number, y: number): Point[] => [0, 10, 20, 30, 40].map(dx => ({x: x + dx, y}));

/** Runs the clock until `work` is done. */
async function finish(work: Promise<void>) {
  let done = false;
  work.finally(() => (done = true));
  while (!done) {
    await wait(100);
  }
}
const open = () => finish(toggleSession());
const close = () => finish(closeSession());

function write(xs = [100, 200, 300]) {
  note.handlers.penDown();
  note.handlers.stroke({id: 1, xs, ys: xs.map(() => 50), pressures: xs.map(() => 0.5)});
}
const noteRecords = (...strokes: FakeStroke[]) => onNoteChanged(strokes as unknown as Element[]);

beforeEach(() => {
  jest.useFakeTimers();
  resetNote();
});
afterEach(close);

describe('pane strokes reach the page', () => {
  test('once the pen rests', async () => {
    await open();
    write();
    await wait(1000);
    expect(note.inserted).toHaveLength(0);
    await wait(1000);
    expect(note.inserted).toEqual([{page: 0, layer: 0, points: [183, 217, 250].map(() => expect.anything())}]);
  });

  test('with their fractions of a page pixel', async () => {
    await open();
    write([100, 101, 102, 103, 104, 105, 106]);
    await wait(3000);
    const xs = note.inserted[0].points.map(p => p.x);
    expect(xs.some(x => Math.abs(x - Math.round(x)) > 0.2)).toBe(true);
  });

  test('through the SDK, once, when the host takes no exact strokes', async () => {
    await open();
    note.exactFails = true;
    write();
    await wait(3000);
    expect(note.inserted).toHaveLength(1);
  });

  test('with the next stroke, when NOTE refused the insert', async () => {
    await open();
    note.insertFails = true;
    write();
    await wait(3000);
    note.insertFails = false;
    write();
    await wait(3000);
    expect(note.inserted).toHaveLength(2);
  });

  test('after a query to NOTE failed', async () => {
    await open();
    write();
    await wait(1300);
    note.pathFails = true;
    await wait(500);
    note.pathFails = false;
    await close();
    expect(note.inserted).toHaveLength(1);
  });

  test('on the page they were written for, when it is turned right away', async () => {
    await open();
    write();
    await wait(200);
    note.page = 1;
    await wait(5000);
    expect(note.inserted.map(i => i.page)).toEqual([0]);
  });

  test('never in another note', async () => {
    await open();
    write();
    await wait(200);
    note.path = '/b.note';
    await wait(5000);
    expect(note.inserted).toHaveLength(0);
  });

  test('on the main layer, when the background is the current one', async () => {
    note.layer = -1;
    await open();
    write();
    await wait(3000);
    expect(note.inserted.map(i => i.layer)).toEqual([0]);
  });

  test('on the layer selected now, not the one the pane was opened on', async () => {
    await open();
    note.layer = 2;
    write();
    await wait(3000);
    expect(note.inserted.map(i => i.layer)).toEqual([2]);
  });

  test('on the last known layer, when NOTE does not say', async () => {
    note.layer = 2;
    await open();
    note.layersFail = true;
    write();
    await wait(3000);
    expect(note.inserted.map(i => i.layer)).toEqual([2]);
  });
});

describe('the box moves on by itself', () => {
  const left = (i: number) => Math.min(...note.inserted[i].points.map(p => p.x));
  const boxes = () => note.nativeCalls.filter(c => c === 'showBox').length;

  test('not while the pen is down', async () => {
    await open();
    const before = boxes();
    write([1000, 1050, 1100]);
    await wait(400);
    note.handlers.penDown();
    await wait(2000);
    expect(boxes()).toBe(before);
  });

  test('once, and letters still written at the end stay with their word', async () => {
    await open();
    const before = boxes();
    write([1000, 1050, 1100]);
    await wait(600);
    expect(boxes()).toBe(before + 1);
    write([1120, 1150, 1180]);
    await wait(300);
    write([1200, 1230, 1260]);
    await wait(3000);
    expect(boxes()).toBe(before + 1);
    expect(note.inserted).toHaveLength(3);
    expect(left(1) - left(0)).toBeCloseTo(40, 0);
    expect(left(2) - left(0)).toBeCloseTo(200 / 3, 0);
  });

  test('and the pane moves such letters to their word, even if the next one starts at once', async () => {
    await open();
    write([1000, 1050, 1100]);
    await wait(600);
    write([1120, 1150, 1180]);
    write([400, 450, 500]);
    note.repaints = [];
    await wait(3000);
    expect(note.repaints[0]).toBe(true);
  });

  test('and the next word goes into the new box, to its end too', async () => {
    await open();
    write([1000, 1050, 1100]);
    await wait(600);
    write([400, 450, 500]);
    write([700, 750, 800]);
    await wait(3000);
    // A box further on is three quarters of the pane's width, at a third of its scale.
    const moved = (1304 * 0.75) / 3;
    expect(left(1) - left(0)).toBeCloseTo(moved - 200, 0);
    expect(left(2) - left(0)).toBeCloseTo(moved - 100, 0);
  });

  test('again after a pause, for writing at the end of the new box', async () => {
    await open();
    const before = boxes();
    write([1000, 1050, 1100]);
    await wait(3000);
    write([1000, 1050, 1100]);
    await wait(3000);
    expect(boxes()).toBe(before + 2);
  });
});

describe('the pane draws', () => {
  const xs = () => note.drawn.map(r => Math.round(r[4])).sort((a, b) => a - b);

  test("the page's strokes, then each new one, without all being sent again", async () => {
    note.strokes = [fakeStroke('a', 1, line(50, 200)), fakeStroke('b', 2, line(70, 400))];
    await open();
    expect(xs()).toEqual([50, 70]);
    note.drawn = [];
    write();
    expect(note.drawn).toHaveLength(1);
    await wait(3000);
    write([1000, 1050, 1100]);
    await wait(3000);
    expect(note.drawn).toHaveLength(2);
  });

  test('strokes still waiting to go in, after a reload too', async () => {
    note.strokes = [fakeStroke('a', 1, line(50, 200))];
    await open();
    note.insertFails = true;
    write();
    await wait(3000);
    await noteRecords(penUp(line(60, 300)));
    await wait(1000);
    expect(note.drawn).toHaveLength(2);
  });

  test('and the eraser takes only strokes of the selected layer', async () => {
    note.strokes = [fakeStroke('main', 1, line(150, 317)), {...fakeStroke('selected', 2, line(150, 317)), layerNum: 2}];
    await open();
    note.layer = 2;
    note.handlers.penDown();
    note.handlers.stroke({id: 1, xs: [0, 100], ys: [50, 50], pressures: [1, 1], eraser: true});
    await wait(1000);
    expect(note.deleted).toEqual(['selected']);
  });

  test('nothing where the eraser went', async () => {
    note.strokes = [fakeStroke('hit', 1, line(150, 317)), fakeStroke('other', 2, line(50, 900))];
    await open();
    note.handlers.penDown();
    note.handlers.stroke({id: 1, xs: [0, 100], ys: [50, 50], pressures: [1, 1], eraser: true});
    await wait(1000);
    expect(note.deleted).toEqual(['hit']);
    expect(xs()).toEqual([50]);
  });
});

describe("NOTE's copies of pane strokes", () => {
  const COPY = line(300, 1500);
  const older = fakeStroke('older', 1, line(50, 200));
  const copy = fakeStroke('copy', 2, COPY);
  const newer = fakeStroke('newer', 3, line(50, 400));

  test('are the only strokes deleted', async () => {
    note.strokes = [older, copy, newer];
    await open();
    await noteRecords(penUp(COPY));
    await wait(5000);
    expect(note.deleted).toEqual(['copy']);
  });

  test('are left alone when an edit renumbers the page after the read', async () => {
    note.strokes = [older, copy, newer];
    await open();
    await noteRecords(penUp(COPY));
    note.afterRead = () =>
      (note.strokes = [
        {...copy, numInPage: 1},
        {...newer, numInPage: 2},
      ]);
    await wait(5000);
    expect(note.deleted).toEqual([]);
    await close();
    expect(note.deleted).toEqual(['copy']);
  });

  test('are deleted on close, when the page could not be read before', async () => {
    note.strokes = [copy];
    await open();
    await noteRecords(penUp(COPY));
    note.readFails = true;
    await wait(5000);
    note.readFails = false;
    await close();
    expect(note.deleted).toEqual(['copy']);
  });

  test('are deleted later, when their points could not be read', async () => {
    note.strokes = [copy];
    await open();
    await noteRecords(penUp(COPY));
    note.pointsFail = true;
    await wait(5000);
    note.pointsFail = false;
    await close();
    expect(note.deleted).toEqual(['copy']);
  });

  test("are recognised in the panel's corner of small EMR values", async () => {
    const corner = line(20, 1800);
    note.rotation = 2;
    note.strokes = [fakeStroke('copy', 1, corner)];
    await open();
    await noteRecords(penUp(corner, 2));
    await wait(5000);
    expect(note.deleted).toEqual(['copy']);
  });
});

describe('the box is not drawn', () => {
  test("over NOTE's own screens, when a move was due", async () => {
    await open();
    write([1000, 1200]);
    await wait(100);
    note.handlers.foreground(false);
    note.nativeCalls = [];
    await wait(2000);
    expect(note.nativeCalls).not.toContain('showBox');
    note.handlers.foreground(true);
    await wait(100);
    expect(note.nativeCalls).toContain('showBox');
  });

  test('after closing during the return from them', async () => {
    await open();
    note.handlers.foreground(false);
    await wait(500);
    note.handlers.foreground(true);
    await close();
    expect(note.nativeCalls.filter(c => c.endsWith('Box')).pop()).toBe('hideBox');
  });
});
