import {newLine, nextSection, nudge, sectionStart, touchesSection} from '../src/core/advance';

const layout = {minX: 30, lineStart: 100, right: 1290, lineHeight: 48, bottom: 1311};
const box = {width: 468, height: 155};
const t = {x: 100, y: 300};

test('the next section is the right quarter of the pane', () => {
  expect(sectionStart(1404)).toBe(1053);
  expect(touchesSection(1000, 1404)).toBe(false);
  expect(touchesSection(1100, 1404)).toBe(true);
});

test('advancing makes the next section the start of the box', () => {
  expect(nextSection(t, box, layout)).toEqual({x: 451, y: 300});
});

test('wraps to the margin exactly one ruled line down', () => {
  expect(nextSection({x: 800, y: 300}, box, layout)).toEqual({x: 100, y: 348});
});

test('stops at the bottom of the usable area', () => {
  expect(nextSection({x: 800, y: 1150}, box, layout)).toBeNull();
  expect(newLine({x: 100, y: 1150}, box, layout)).toBeNull();
});

test('nudges stay inside the usable area', () => {
  expect(nudge(t, box, layout, -10, 0)).toEqual({x: 90, y: 300});
  expect(nudge(t, box, layout, -500, 0)).toEqual({x: 30, y: 300});
  expect(nudge({x: 820, y: 300}, box, layout, 50, 0)).toEqual({x: 822, y: 300});
  expect(nudge({x: 100, y: 1150}, box, layout, 0, 50)).toEqual({x: 100, y: 1150});
});
