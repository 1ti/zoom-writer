import {log} from './log';
import {ZoomWriterNative as native} from './native/ZoomWriterNative';

/** What the user can adjust; read when the pane opens. */
export interface Settings {
  /** Page px the box moves down on ↵ and wrap; 0 = the template's ruling. */
  readonly lineGap: number;
  /** Height of the pane's writing area (px); the box is a third of it. */
  readonly paneHeight: number;
}

export const DEFAULTS: Settings = {lineGap: 0, paneHeight: 465};

interface Field {
  readonly key: keyof Settings;
  readonly label: string;
  readonly hint: string;
  /** Shown instead of 0, where 0 means automatic. */
  readonly zero?: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export const FIELDS: readonly Field[] = [
  {key: 'lineGap', label: 'Line spacing', hint: 'Down to the next line', zero: 'Auto', min: 0, max: 300, step: 2},
  {key: 'paneHeight', label: 'Pane height', hint: 'Box is a third of it', min: 250, max: 800, step: 25},
];

/** Lands on a multiple of the step (465 → 475 or 450). */
export function stepped(key: keyof Settings, v: number, dir: 1 | -1): number {
  const f = FIELDS.find(x => x.key === key)!;
  const next = dir > 0 ? Math.floor(v / f.step) * f.step + f.step : Math.ceil(v / f.step) * f.step - f.step;
  return Math.min(f.max, Math.max(f.min, next));
}

/** Page px: the box when the pane last closed, and where lines start (its last drag). */
export interface BoxPlace {
  readonly x: number;
  readonly y: number;
  readonly lineStart: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

async function loadPref(key: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse((await native?.loadPref(key)) ?? '{}') ?? {};
  } catch (e) {
    log(`${key} unreadable`, String(e));
    return {};
  }
}

const savePref = async (key: string, value: object): Promise<boolean> =>
  (await native?.savePref(key, JSON.stringify(value))) ?? false;

/** Kept within bounds; defaults for anything missing or unreadable. */
export async function loadSettings(): Promise<Settings> {
  const saved = await loadPref('settings');
  const value = (key: keyof Settings) => {
    const f = FIELDS.find(x => x.key === key)!;
    const v = saved[key];
    return finite(v) ? Math.min(f.max, Math.max(f.min, Math.round(v))) : DEFAULTS[key];
  };
  return {lineGap: value('lineGap'), paneHeight: value('paneHeight')};
}

export async function saveSettings(s: Settings): Promise<boolean> {
  const ok = await savePref('settings', s);
  log('settings saved', {ok, ...s});
  return ok;
}

export async function loadBoxPlace(): Promise<BoxPlace | null> {
  const {x, y, lineStart} = await loadPref('box');
  return finite(x) && finite(y) && finite(lineStart) ? {x, y, lineStart} : null;
}

export const saveBoxPlace = (b: BoxPlace): Promise<boolean> => savePref('box', b);
