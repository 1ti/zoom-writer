import {Element, PluginCommAPI, PluginNoteAPI} from 'sn-plugin-lib';
import {pageToEmr, type InkStroke, type PageStroke, type Pen, type Size} from '../core/transform';
import {log} from '../log';
import {ZoomWriterNative as native} from '../native/ZoomWriterNative';
import {openNote} from './note';
import {call, type ApiResult} from './response';

/** Bridged elements are plain objects (no `recycle()`): their native cache entries go by uuid. */
export const recycle = (elements: readonly Element[]): void => elements.forEach(e => PluginCommAPI.recycleElement(e.uuid));

/** A stroke element in the native cache, read back to confirm what it stored; nothing touches a page. */
async function createStroke({points, pressures}: PageStroke, pen: Pen): Promise<ApiResult<Element>> {
  if (points.length === 0 || points.length !== pressures.length) {
    return {ok: false, error: `bad stroke: ${points.length} points, ${pressures.length} pressures`};
  }
  const created = await call<Element>(PluginCommAPI.createElement(Element.TYPE_STROKE));
  if (!created.ok) {
    return created;
  }
  const el = created.value;
  try {
    const stroke = el.stroke;
    if (!stroke) {
      throw new Error('element has no stroke');
    }
    stroke.penType = pen.type;
    stroke.penColor = pen.color;
    el.thickness = pen.thickness;
    const last = points.length - 1;
    // The SDK keeps whole page px and would cut the fraction off.
    await stroke.points.setRange(
      0,
      last,
      points.map(p => ({x: Math.round(p.x), y: Math.round(p.y)})),
    );
    await stroke.pressures.setRange(0, last, [...pressures]);
    const [nPoints, nPressures] = await Promise.all([stroke.points.size(), stroke.pressures.size()]);
    if (nPoints !== points.length || nPressures !== pressures.length) {
      throw new Error(`read back ${nPoints}/${nPressures} of ${points.length}`);
    }
    return {ok: true, value: el};
  } catch (e) {
    recycle([el]);
    return {ok: false, error: e instanceof Error ? e.message : String(e)};
  }
}

/** A tap (an i-dot, a full stop): NOTE needs two samples. */
const twoSamples = (s: InkStroke): InkStroke =>
  s.points.length === 1 ? {...s, points: [s.points[0], s.points[0]], pressures: [s.pressures[0], s.pressures[0]]} : s;

/**
 * Inserts strokes with one call (NOTE redraws the page after each). They go in NOTE's own units; through
 * the SDK, in whole page px, only where that isn't possible. `rotation` is the pane's.
 */
export async function insertStrokes(
  strokes: readonly InkStroke[],
  page: number,
  layer: number,
  rotation: number,
  pageSize: Size,
): Promise<ApiResult<boolean>> {
  const inks = strokes.map(twoSamples);
  const exact = inks.flatMap(s => {
    const emr = pageToEmr(s, s.pen.thickness, rotation, pageSize);
    return emr ? [{...emr, type: s.pen.type, color: s.pen.color}] : [];
  });
  if (native && exact.length === inks.length) {
    try {
      const error = await native.insertStrokes(exact, page, layer, rotation);
      return error === null ? {ok: true, value: true} : {ok: false, error};
    } catch (e) {
      log('exact insert not possible', String(e)); // nothing was sent
    }
  }
  const built = await Promise.all(inks.map(s => createStroke(s, s.pen)));
  const elements = built.flatMap(b => (b.ok ? [b.value] : []));
  try {
    const failed = built.find(b => !b.ok);
    return failed && !failed.ok ? failed : await call<boolean>(PluginCommAPI.insertPageElements(elements, page, layer));
  } finally {
    recycle(elements);
  }
}

/** By in-page num (1-based), de-duplicated and highest first, so one removal can't shift the others. */
export const deleteOnPage = (nums: number[], page: number, layer: number) =>
  call<boolean>(
    PluginCommAPI.deletePageElements(
      [...new Set(nums)].sort((a, b) => b - a),
      page,
      layer,
    ),
  );

/** NOTE renders pages from the saved file. Refused unless [path] is still the open note, checked right before. */
export async function saveNote(path: string): Promise<ApiResult<boolean>> {
  return (await openNote()) === path ? call<boolean>(PluginNoteAPI.saveCurrentNote()) : {ok: false, error: 'not the open note'};
}
