import {PluginCommAPI, PluginFileAPI} from 'sn-plugin-lib';
import type {Pen, Size} from '../core/transform';
import {call, type ApiResult} from './response';

export const currentFilePath = () => call<string>(PluginCommAPI.getCurrentFilePath());
export const currentPageNum = () => call<number>(PluginCommAPI.getCurrentPageNum());

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The pen selected in NOTE, or null if the host's answer isn't one. */
export async function currentPen(): Promise<Pen | null> {
  const info = await call<unknown>(PluginCommAPI.getPenInfo());
  if (!info.ok || typeof info.value !== 'object' || info.value === null) {
    return null;
  }
  const {type, color, width} = info.value as Record<string, unknown>;
  return finite(type) && finite(color) && finite(width) ? {type, color, thickness: width} : null;
}

/** The layer id selected in NOTE; the main layer's 0 for the background (−1), which takes no inserts. Null if unknown. */
export async function currentLayer(path: string, page: number): Promise<number | null> {
  const layers = await call<unknown>(PluginFileAPI.getLayers(path, page));
  const current = layers.ok && Array.isArray(layers.value) ? layers.value.find(l => l?.isCurrentLayer) : undefined;
  return finite(current?.layerId) ? Math.max(0, current.layerId) : null;
}

/** `getPageSize` was refused on some firmware; the deprecated display size is the fallback. */
export async function pageSize(path: string, page: number): Promise<ApiResult<Size>> {
  const exact = await call<Size>(PluginFileAPI.getPageSize(path, page));
  return exact.ok ? exact : call<Size>(PluginCommAPI.getPageDisplaySize());
}
