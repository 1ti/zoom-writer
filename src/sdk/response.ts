/** What every SDK call actually resolves to at runtime, whatever its declared type says. */
export type ApiResult<T> = {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: string};

interface RawResponse {
  success?: boolean;
  result?: unknown;
  error?: {code?: number; message?: string} | null;
}

const isRaw = (x: unknown): x is RawResponse => typeof x === 'object' && x !== null && 'success' in x;

/** Normalises an SDK promise into an `ApiResult`, never throwing. */
export async function call<T>(promise: Promise<unknown>): Promise<ApiResult<T>> {
  try {
    const raw = await promise;
    if (!isRaw(raw)) {
      return {ok: true, value: raw as T};
    }
    return raw.success
      ? {ok: true, value: raw.result as T}
      : {ok: false, error: `${raw.error?.code ?? '?'}: ${raw.error?.message ?? 'unknown'}`};
  } catch (e) {
    return {ok: false, error: e instanceof Error ? e.message : String(e)};
  }
}
