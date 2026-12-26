import {NativeEventEmitter, NativeModules} from 'react-native';
import type {EmrStroke, PaneStroke, ScrollbarProbe, Size} from '../core/transform';

/** The pane's writing area (`width`, `height`) and where things are on screen (screen px). */
export interface PaneInfo extends Size {
  readonly top: number;
  readonly writingTop: number;
  /** Surface.ROTATION_*: 0 upright, 2 upside down, 1 and 3 landscape. */
  readonly rotation: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
}

export type PaneControl = 'BACK_BOX' | 'BACK' | 'FORWARD' | 'FORWARD_BOX' | 'UP' | 'DOWN' | 'NEW_LINE';

/** `com.zoomwriter.pane.ZoomWriterModule`. Pens are SDK codes; sizes and positions screen px. */
interface ZoomWriterSpec {
  /** [zoom]: pane px per page px; [notePage] is NOTE's own (1-based) number, under which page ink is handed to NOTE. */
  openPane(writingHeight: number, zoom: number, sectionFrac: number, notePage: number, noteLayer: number): Promise<PaneInfo>;
  closePane(): Promise<boolean>;
  /** NOTE's selected pen, which inks the page while the pane is open and is handed back on close. */
  setNotePen(type: number, width: number, color: number): Promise<boolean>;
  /** NOTE's selected layer, which page ink is recorded on while the pane is open. */
  setNoteLayer(layer: number): Promise<boolean>;
  /** NOTE's pen as the pane's live pen (zoomed). */
  setLiveInk(type: number, color: number, thickness: number): Promise<boolean>;
  /** The page's strokes (elements the SDK read, by uuid), drawn by the pane and the lift from their next picture on. */
  setPageStrokes(uuids: string[]): Promise<boolean>;
  /** The points of elements the SDK read: per uuid `x, y, x, y…` (page px), empty for anything but a stroke. */
  strokePoints(uuids: string[]): Promise<number[][]>;
  /** Strokes more, as records (see pageRecords). */
  addStrokes(records: number[]): Promise<boolean>;
  removeStrokes(records: number[]): Promise<boolean>;
  /** Paints the strokes sent since the last picture under the live ink. */
  repaintPane(): Promise<boolean>;
  /** The pane shows the page from the box's origin (page px). `wipe`: the live ink goes, as the content moved. */
  setBoxView(left: number, top: number, wipe: boolean): Promise<boolean>;
  /** The page lifted above the pane from page y `top` at NOTE's `scale`; a negative `top` lowers it. */
  setLift(top: number, scale: number): Promise<boolean>;
  /** Shows or moves the box and clears its preview. */
  showBox(left: number, top: number, width: number, height: number): Promise<boolean>;
  hideBox(): Promise<boolean>;
  dropPreview(strokeId: number): Promise<boolean>;
  /** Takes NOTE's template image of the page (drawn under the strokes); resolves its rulings' ys (page px). */
  loadTemplate(pngPath: string, pageWidth: number): Promise<number[]>;
  /**
   * Inserts strokes in NOTE's units; resolves its error, or null. Rejects without having sent
   * anything if the host can't take them or the display is no longer at `rotation`.
   */
  insertStrokes(
    strokes: (EmrStroke & {type: number; color: number})[],
    page: number,
    layer: number,
    rotation: number,
  ): Promise<string | null>;
  probeScrollbar(): Promise<ScrollbarProbe | null>;
  isNoteInFront(): Promise<boolean>;
  toast(text: string): Promise<boolean>;
  loadPref(key: string): Promise<string | null>;
  savePref(key: string, json: string): Promise<boolean>;
  /** Resolves after `ms` on Android's main looper (see timers.ts). */
  delay(ms: number): Promise<null>;
}

export const ZoomWriterNative: ZoomWriterSpec | undefined = NativeModules.ZoomWriter;

const emitter = ZoomWriterNative ? new NativeEventEmitter(NativeModules.ZoomWriter) : null;

export const nativeEvents = {
  stroke: (h: (s: PaneStroke) => void) => emitter?.addListener('ZoomWriterStroke', h),
  penDown: (h: () => void) => emitter?.addListener('ZoomWriterPenDown', h),
  control: (h: (c: PaneControl) => void) => emitter?.addListener('ZoomWriterControl', h),
  /** The box was dropped at a new screen position by its grip. */
  boxMoved: (h: (p: {x: number; y: number}) => void) => emitter?.addListener('ZoomWriterBoxMoved', h),
  closed: (h: (reason: string) => void) => emitter?.addListener('ZoomWriterClosed', h),
  /** NOTE's page editor came to or left the front (e.g. Files opened). */
  foreground: (h: (inFront: boolean) => void) => emitter?.addListener('ZoomWriterForeground', h),
};
