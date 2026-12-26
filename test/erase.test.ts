import {strokesHit} from '../src/core/erase';

const line = (x0: number, y0: number, x1: number, y1: number) => [
  {x: x0, y: y0},
  {x: x1, y: y1},
];

test('hits strokes crossed by the eraser path, not ones nearby', () => {
  const eraser = line(0, 50, 100, 50);
  const crossing = line(50, 0, 50, 100);
  const parallelFar = line(0, 70, 100, 70);
  const touching = [{x: 120, y: 52}];
  const end = [{x: 103, y: 51}];
  expect(strokesHit(eraser, [crossing, parallelFar, touching, end], 4)).toEqual([0, 3]);
});

test('a single-point eraser (a tap) hits within its radius', () => {
  expect(strokesHit([{x: 10, y: 10}], [line(0, 12, 20, 12), line(0, 30, 20, 30)], 4)).toEqual([0]);
});

test('empty eraser hits nothing', () => {
  expect(strokesHit([], [line(0, 0, 1, 1)], 4)).toEqual([]);
});

test('a densely sampled eraser (thinned) hits the same strokes', () => {
  const dense = Array.from({length: 1001}, (_, i) => ({x: i / 10, y: 50 + Math.sin(i / 50)}));
  const near = [{x: 37.3, y: 54}];
  const crossing = line(80, 0, 80, 100);
  const far = line(0, 200, 100, 200);
  expect(strokesHit(dense, [near, crossing, far], 4)).toEqual([0, 1]);
});

const circle = (cx: number, cy: number, r: number, from = 0, to = 2 * Math.PI) =>
  Array.from({length: 61}, (_, i) => from + ((to - from) * i) / 60).map(a => ({
    x: cx + r * Math.cos(a),
    y: cy + r * Math.sin(a),
  }));

test('a loop around strokes deletes what it encloses', () => {
  const word = [line(40, 50, 60, 50), [{x: 50, y: 45}]];
  const outside = line(100, 50, 120, 50);
  expect(strokesHit(circle(50, 50, 30), [...word, outside], 4)).toEqual([0, 1]);
});

test('an open path is closed from end to start: an arc deletes what lies between it and its chord', () => {
  const inner = line(45, 50, 55, 50);
  expect(strokesHit(circle(50, 50, 30, 0.3, 2 * Math.PI), [inner], 4)).toEqual([0]);
  const underArc = line(45, 65, 55, 65);
  const aboveChord = line(45, 40, 55, 40);
  expect(strokesHit(circle(50, 50, 30, 0, Math.PI), [underArc, aboveChord], 4)).toEqual([0]);
});

test('a scrub back and forth that ends near its start encloses nothing', () => {
  const scrub = [
    {x: 0, y: 0},
    {x: 300, y: 0},
    {x: 0, y: 100},
    {x: 300, y: 0},
    {x: 0, y: 0},
  ];
  const inGap = line(90, 30, 110, 30);
  expect(strokesHit(scrub, [inGap], 4)).toEqual([]);
});

test('the radius is inclusive: 4 hits, 4.01 misses', () => {
  expect(strokesHit(line(0, 0, 100, 0), [[{x: 50, y: 4}], [{x: 50, y: 4.01}]], 4)).toEqual([0]);
});

test('a big closing polygon deletes a stroke the path never touched, but nothing outside its reach', () => {
  const lShape = [
    {x: 0, y: 0},
    {x: 0, y: 100},
    {x: 100, y: 100},
  ];
  expect(strokesHit(lShape, [line(20, 70, 30, 70), line(200, 50, 210, 50)], 4)).toEqual([0]);
});

// Jest runs this ~40× slower than Node; the limit only has to catch the old all-points test (~360M checks).
test('a dense page of far strokes is checked by bounds only', () => {
  const page = Array.from({length: 2000}, (_, i) =>
    Array.from({length: 300}, (__, k) => ({x: (i % 40) * 30 + k / 10, y: 100 + Math.floor(i / 40) * 30})),
  );
  const eraser = Array.from({length: 600}, (_, k) => ({x: 10 + k / 10, y: 5}));
  const t0 = Date.now();
  expect(strokesHit(eraser, page, 4)).toEqual([]);
  expect(Date.now() - t0).toBeLessThan(3000);
});
