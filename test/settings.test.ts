const prefs: Record<string, string | null> = {};
jest.mock('../src/native/ZoomWriterNative', () => ({
  ZoomWriterNative: {loadPref: async (k: string) => prefs[k] ?? null, savePref: async () => true},
}));
jest.mock('../src/log', () => ({log: () => undefined}));
import {DEFAULTS, loadBoxPlace, loadSettings, stepped} from '../src/settings';

test('steps land on multiples of the step, within bounds', () => {
  expect(stepped('paneHeight', 465, 1)).toBe(475);
  expect(stepped('paneHeight', 465, -1)).toBe(450);
  expect(stepped('paneHeight', 475, 1)).toBe(500);
  expect(stepped('paneHeight', 800, 1)).toBe(800);
  expect(stepped('lineGap', 0, -1)).toBe(0);
  expect(stepped('lineGap', 47, 1)).toBe(48);
});

test('saved settings are clamped; junk falls back to the defaults', async () => {
  prefs.settings = JSON.stringify({lineGap: 9999, paneHeight: 'tall'});
  expect(await loadSettings()).toEqual({lineGap: 300, paneHeight: DEFAULTS.paneHeight});
  prefs.settings = '{not json';
  expect(await loadSettings()).toEqual(DEFAULTS);
});

test('a box place needs all three numbers', async () => {
  prefs.box = JSON.stringify({x: 10, y: 20, lineStart: 30});
  expect(await loadBoxPlace()).toEqual({x: 10, y: 20, lineStart: 30});
  prefs.box = JSON.stringify({x: 10, y: 20, lineStartX: 30});
  expect(await loadBoxPlace()).toBeNull();
});
