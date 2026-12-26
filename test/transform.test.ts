import {
  pageToEmr,
  emrToPanel,
  endpointOffset,
  matchCopies,
  noteEmrToPage,
  sameStroke,
  startsInPane,
  boxOnScreen,
  boxSize,
  pageToScreen,
  pageRecords,
  paneToPage,
  rulingPitch,
  screenToPage,
  viewport,
} from '../src/core/transform';

const page = {width: 1404, height: 1872};
const DIGITIZER = {maxX: 15819, maxY: 11864};
const portraitScreen = {width: 1404, height: 1872};
const landscapeScreen = {width: 1872, height: 1404};
/** Measured on device (landscape, scrolled to the top): thumb 153..771, track 153..1250. */
const barAtTop = {thumbTop: 153, thumbLen: 619, trackTop: 153, trackLen: 1098};
const pane = {width: 1304, height: 465};
const box = {x: 150, y: 300};

test('portrait: page and screen coincide (scale 1, no scroll)', () => {
  const v = viewport(portraitScreen, page, null);
  expect(v).toEqual({scale: 1, scrollY: 0});
  expect(screenToPage({x: 10, y: 20}, v)).toEqual({x: 10, y: 20});
});

test('landscape at the top matches the measured screenshot (ruling 51.5 → 69, margin 1186.5 → 1582)', () => {
  const v = viewport(landscapeScreen, page, barAtTop);
  expect(v.scale).toBeCloseTo(4 / 3);
  expect(v.scrollY).toBe(0);
  expect(pageToScreen({x: 1186.5, y: 51.5}, v)).toEqual({x: 1582, y: 68.66666666666666});
});

test('the real probe (thumb edge read 1 px low) still means scrolled to the top', () => {
  const v = viewport(landscapeScreen, page, {thumbTop: 154, thumbLen: 618, trackTop: 153, trackLen: 1098});
  expect(v.scrollY).toBe(0);
});

test('a track partly hidden by the pane (measured 834 instead of 1098) does not matter', () => {
  const full = viewport(landscapeScreen, page, {thumbTop: 393, thumbLen: 618, trackTop: 153, trackLen: 1098});
  const cut = viewport(landscapeScreen, page, {thumbTop: 393, thumbLen: 618, trackTop: 153, trackLen: 834});
  expect(cut.scrollY).toBeCloseTo(full.scrollY);
  expect(full.scrollY).toBeCloseTo((240 / (1097 - 1097 * (1404 / 2496))) * 1092, 0);
});

test('landscape scrolled to the bottom shows the page end at the screen bottom', () => {
  const v = viewport(landscapeScreen, page, {...barAtTop, thumbTop: 153 + 1098 - 619});
  expect(pageToScreen({x: 0, y: 1872}, v).y).toBeCloseTo(1404);
});

test('screen ↔ page round-trips in landscape mid-scroll', () => {
  const v = viewport(landscapeScreen, page, {...barAtTop, thumbTop: 400});
  const p = screenToPage({x: 500, y: 700}, v);
  expect(pageToScreen(p, v).x).toBeCloseTo(500);
  expect(pageToScreen(p, v).y).toBeCloseTo(700);
});

test('text size on the page does not depend on orientation (fixed zoom in page units)', () => {
  const stroke = {id: 1, xs: [0, 300], ys: [0, 0], pressures: [1, 1]};
  const a = paneToPage(stroke, box).points;
  expect(a[1].x - a[0].x).toBe(100);
  expect(boxSize({width: 1772, height: 325})).toEqual({width: 1772 / 3, height: 325 / 3});
});

test('the box is drawn 4/3 larger on a landscape screen', () => {
  const v = viewport(landscapeScreen, page, barAtTop);
  expect(boxOnScreen(box, pane, v)).toEqual({x: 200, y: 400, width: 1304 * (4 / 9), height: 465 * (4 / 9)});
});

test('light pressure is floored; near-duplicate points dropped, last kept', () => {
  const s = paneToPage({id: 1, xs: [0, 0.3, 0.6, 30], ys: [0, 0, 0, 0], pressures: [0.001, 0, 0, 0]}, box);
  expect(s.points.map(p => p.x)).toEqual([150, 160]);
  expect(s.pressures).toEqual([250, 250]);
});

test('page records: pen header, then page px with pressure 0..1 (full when unknown)', () => {
  const pen = {type: 16, color: 0x9d, thickness: 400};
  const points = [
    {x: 160, y: 310},
    {x: 170, y: 320},
  ];
  expect(pageRecords([{points, pressures: [2048], pen}])).toEqual([2, 16, 0x9d, 400, 160, 310, 0.5, 170, 320, 1]);
});

test('ruling pitch is the median gap', () => {
  expect(rulingPitch([52, 99, 147, 194, 242])).toBe(48);
  expect(rulingPitch([100])).toBeNull();
});

const area = {top: 1407, width: 1304, height: 465};

test('a NOTE stroke starting in the pane is recognised (portrait)', () => {
  const v = viewport(portraitScreen, page, null);
  expect(startsInPane({x: 300, y: 1500}, area, v)).toBe(true);
  expect(startsInPane({x: 300, y: 1300}, area, v)).toBe(false);
  expect(startsInPane({x: 1350, y: 1500}, area, v)).toBe(false); // NOTE's toolbar column
});

test('sameStroke matches identical point lists only', () => {
  const a = [
    {x: 1, y: 1},
    {x: 5, y: 5},
  ];
  expect(
    sameStroke(a, [
      {x: 1.2, y: 1},
      {x: 5, y: 5.3},
    ]),
  ).toBe(true);
  expect(
    sameStroke(a, [
      {x: 3, y: 1},
      {x: 5, y: 5},
    ]),
  ).toBe(false);
  expect(sameStroke(a, [{x: 1, y: 1}])).toBe(false);
});

test("NOTE's pen-up EMR points convert to page px (logged sample lands in the pane)", () => {
  const p = emrToPanel({x: 12888, y: 8341}, page);
  expect(p.x).toBeCloseTo(416.6, 0);
  expect(p.y).toBeCloseTo(1524.3, 0);
});

test('landscape pen-up EMR points land where the pen was on the rotated screen', () => {
  // Inverse of tools/pen-replay: screen (300, 1000) at rotation 3 is panel (1000, 1572).
  const panel = {width: 1404, height: 1872};
  const emr = {x: (1572 * 15819) / 1871, y: ((1403 - 1000) * 11864) / 1403};
  const v = {scale: 4 / 3, scrollY: 294};
  const p = noteEmrToPage(emr, DIGITIZER, 3, panel, v, page);
  expect(p.x).toBeCloseTo(300 / v.scale, 1);
  expect(p.y).toBeCloseTo((1000 + 294) / v.scale, 1);
  expect(noteEmrToPage(emr, DIGITIZER, 0, panel, {scale: 1, scrollY: 0}, page)).toEqual(emrToPanel(emr, panel));
  expect(noteEmrToPage(emr, {maxX: 0, maxY: 0}, 3, panel, v, page)).toEqual(p);
});

test("pen-up points in NOTE's landscape frame are the page at 1872×2496, whatever the rotation", () => {
  // NOTE's copy logged at Rect(839, 983 - 1143, 1191) on the landscape screen, scroll 0.
  const frame = {maxX: 21098, maxY: 15819};
  const emr = {x: (983 * frame.maxX) / 2495, y: ((1871 - 839) * frame.maxY) / 1871};
  const panel = {width: 1404, height: 1872};
  const v = {scale: 4 / 3, scrollY: 0};
  for (const rotation of [1, 3]) {
    const p = noteEmrToPage(emr, frame, rotation, panel, v, page);
    expect(p.x).toBeCloseTo(839 * 0.75, 0);
    expect(p.y).toBeCloseTo(983 * 0.75, 0);
  }
});

test('endpointOffset is the worst endpoint difference, Infinity for other lengths', () => {
  const a = [
    {x: 1, y: 1},
    {x: 5, y: 5},
  ];
  expect(
    endpointOffset(a, [
      {x: 1.2, y: 1},
      {x: 5, y: 7},
    ]),
  ).toBeCloseTo(2);
  expect(endpointOffset(a, [{x: 1, y: 1}])).toBe(Infinity);
});

test('sameStroke holds within 1.5 page px at both ends, never for other lengths or empty lists', () => {
  const a = [
    {x: 0, y: 0},
    {x: 10, y: 0},
  ];
  expect(
    sameStroke(a, [
      {x: 1.5, y: 0},
      {x: 10, y: 1.5},
    ]),
  ).toBe(true);
  expect(
    sameStroke(a, [
      {x: 1.51, y: 0},
      {x: 10, y: 0},
    ]),
  ).toBe(false);
  expect(sameStroke([], [])).toBe(false);
});

describe('matchCopies (what cleanup may delete)', () => {
  const line = (x: number, num: number) => ({
    num,
    points: [
      {x, y: 0},
      {x: x + 10, y: 0},
    ],
  });
  const copy = (x: number) => ({
    points: [
      {x, y: 0},
      {x: x + 10, y: 0},
    ],
  });

  test('a copy matching exactly one stroke finds it', () => {
    expect(matchCopies([copy(0)], [line(0, 7), line(50, 8)])).toEqual([line(0, 7)]);
  });

  test('an ambiguous copy (two identical strokes) deletes nothing', () => {
    expect(matchCopies([copy(0)], [line(0, 7), line(0.5, 8)])).toEqual([]);
  });

  test('two copies never claim the same stroke', () => {
    expect(matchCopies([copy(0), copy(0.2)], [line(0, 7)])).toEqual([line(0, 7)]);
  });

  test('same length but different endpoints is not a match', () => {
    expect(
      matchCopies(
        [copy(0)],
        [
          {
            num: 7,
            points: [
              {x: 0, y: 0},
              {x: 10, y: 5},
            ],
          },
        ],
      ),
    ).toEqual([]);
  });
});

describe('pageToEmr', () => {
  const stroke = {points: [{x: 57.9459, y: 136.092}], pressures: [1000]};

  test('portrait, either way up: the panel frame, thickness as it is', () => {
    const expected = {xs: [1151], ys: [11374], pressures: [1000], thickness: 400};
    expect(pageToEmr(stroke, 400, 0, page)).toEqual(expected);
    expect(pageToEmr(stroke, 400, 2, page)).toEqual(expected);
  });

  test('landscape: the page at 4/3, thickness too', () => {
    expect(pageToEmr(stroke, 300, 1, page)).toEqual({xs: [1535], ys: [15166], pressures: [1000], thickness: 400});
  });

  test.each([
    [0, {maxX: 15819, maxY: 11864}],
    [3, {maxX: 21098, maxY: 15819}],
  ])('rotation %i: read back as NOTE reports pen strokes, at the same place', (rotation, frame) => {
    const emr = pageToEmr(stroke, 400, rotation, page)!;
    const back = noteEmrToPage({x: emr.xs[0], y: emr.ys[0]}, frame, 0, page, {scale: 1, scrollY: 0}, page);
    expect(Math.abs(back.x - 57.9459)).toBeLessThan(0.3);
    expect(Math.abs(back.y - 136.092)).toBeLessThan(0.3);
  });

  test('another page size has no known frame', () => {
    expect(pageToEmr(stroke, 400, 0, {width: 1872, height: 1404})).toBeNull();
  });
});
