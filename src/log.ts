const TAG = '[ZoomWriter]';

export const log = (...parts: unknown[]): void =>
  console.log(TAG, ...parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))));
