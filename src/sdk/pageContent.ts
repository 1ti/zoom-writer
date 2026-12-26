import {Element, PluginFileAPI, PluginManager, type Point} from 'sn-plugin-lib';
import {sameStroke, type InkStroke} from '../core/transform';
import {log} from '../log';
import {ZoomWriterNative as native} from '../native/ZoomWriterNative';
import {recycle} from './elements';
import {call} from './response';

const TEMPLATE_PNG = 'zoomwriter-template.png';

export async function strokePoints(e: Element): Promise<Point[] | null> {
  if (!e.stroke) {
    return null;
  }
  const n = await e.stroke.points.size();
  return n > 1 ? e.stroke.points.getRange(0, n) : null;
}

/** A page stroke and its in-page num (1-based), which deletes go by. */
export interface PageStrokeRef extends InkStroke {
  readonly num: number;
}

/** Reads the page's strokes, on one layer or all, and hands them to [use]; null if that fails. Their native cache entries are released after it. */
async function withStrokes<T>(path: string, page: number, layer: number | undefined, use: (els: Element[]) => Promise<T>) {
  const res = await call<Element[]>(PluginFileAPI.getElements(page, path));
  if (!res.ok) {
    log('getElements failed', res.error);
    return null;
  }
  try {
    return await use(
      res.value.filter(e => e.type === Element.TYPE_STROKE && e.stroke && (layer === undefined || e.layerNum === layer)),
    );
  } catch (e) {
    log('page strokes unreadable', String(e));
    return null;
  } finally {
    recycle(res.value);
  }
}

/** Shows the page's strokes in the pane, instead of all it showed; false if they can't be read. */
export async function showPageStrokes(path: string, page: number): Promise<boolean> {
  const t0 = Date.now();
  const shown = await withStrokes(path, page, undefined, async els => {
    const ok = await native!.setPageStrokes(els.map(e => e.uuid));
    log('page strokes shown', {strokes: els.length, ms: Date.now() - t0});
    return ok;
  });
  return shown ?? false;
}

/** The strokes of one layer of the page (page px). */
export const readStrokes = (path: string, page: number, layer: number): Promise<PageStrokeRef[] | null> =>
  withStrokes(path, page, layer, async els => {
    const read = await native!.strokePoints(els.map(e => e.uuid));
    return els.flatMap((e, i) => {
      const xy = read[i];
      const points = Array.from({length: xy.length / 2}, (_, k) => ({x: xy[2 * k], y: xy[2 * k + 1]}));
      const pen = {type: e.stroke!.penType, color: e.stroke!.penColor, thickness: e.thickness};
      return points.length > 1 ? [{num: e.numInPage, points, pressures: [], pen}] : [];
    });
  });

/** Whether the page's stroke [num] still is [points] (deletes go by num, which other edits shift). */
export async function strokeStillAt(path: string, page: number, num: number, points: readonly Point[]): Promise<boolean> {
  const res = await call<Element>(PluginFileAPI.getElement(path, page, num));
  if (!res.ok || !res.value) {
    return false;
  }
  try {
    const now = res.value.type === Element.TYPE_STROKE ? await strokePoints(res.value) : null;
    return !!now && sameStroke(now, points);
  } finally {
    recycle([res.value]);
  }
}

/** Hands the page's template (rendered by NOTE into the plugin directory) to the pane; resolves its rulings' ys (page px). */
export async function loadTemplate(path: string, page: number, pageWidth: number): Promise<number[]> {
  const dir = await PluginManager.getPluginDirPath();
  if (!dir || !native) {
    return [];
  }
  const png = `${dir}/${TEMPLATE_PNG}`;
  const made = await call<boolean>(PluginFileAPI.generateNoteTemplatePng(path, page, png));
  if (!made.ok || !made.value) {
    log('template png failed', made.ok ? 'false' : made.error);
    return [];
  }
  const ys = await native.loadTemplate(png, pageWidth);
  log('rulings', {count: ys.length, first: ys.slice(0, 4)});
  return ys;
}
