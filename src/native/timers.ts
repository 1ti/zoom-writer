import {ZoomWriterNative as native} from './ZoomWriterNative';

export interface Timer {
  cancel(): void;
}

/**
 * setTimeout on Android's main looper. React Native pauses its own timers while the host is
 * paused, and the plugin host never resumes them after NOTE's Files screen (seen on device: no
 * timer fired after returning, while native callbacks still arrived).
 */
export function later(fn: () => void, ms: number): Timer {
  let live = true;
  const fire = () => live && fn();
  if (native) {
    native.delay(ms).then(fire, fire);
  } else {
    setTimeout(fire, ms);
  }
  return {cancel: () => (live = false)};
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => later(resolve, ms));

export function repeat(fn: () => void, ms: number): Timer {
  let current: Timer;
  const tick = () => {
    current = later(tick, ms);
    fn();
  };
  current = later(tick, ms);
  return {cancel: () => current.cancel()};
}
