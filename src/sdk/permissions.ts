import {PluginManager} from 'sn-plugin-lib';
import {log} from '../log';
import {sleep} from '../native/timers';

export type Permission = 'FILE:READ' | 'FILE:WRITE' | 'FILE:DELETE';

const GRANTED = 1;
const ALLOW_ONCE = 1;
const ALLOW_ALWAYS = 2;
const POLL_MS = 500;
const ASK_TIMEOUT_MS = 60_000;

const held = async (name: string) => (await PluginManager.hasPermission(name)) === GRANTED;

async function grantedWithin(name: string): Promise<boolean> {
  for (const t0 = Date.now(); Date.now() - t0 < ASK_TIMEOUT_MS; ) {
    await sleep(POLL_MS);
    if (await held(name)) {
      return true;
    }
  }
  return false;
}

/**
 * True if the permission is held, asking the user (host dialog) when it is not. On first use after
 * an install the host's answer only reaches requestPermission's promise on the next button press
 * (observed on device), so the grant is also polled.
 */
export async function ensurePermission(p: Permission): Promise<boolean> {
  const name = `plugin.permission.${p}`;
  if (await held(name)) {
    return true;
  }
  log('asking permission', {p});
  const asked = PluginManager.requestPermission(name).then(c => {
    log('permission answer', {p, c});
    return c === ALLOW_ONCE || c === ALLOW_ALWAYS;
  });
  return Promise.race([asked, grantedWithin(name)]);
}

/** What a button press may do about permissions: the host shows only one prompt per press. */
export type PermissionsState = 'held' | 'askAgain' | 'denied';

/**
 * Asks for at most one missing permission per press (the host shows no second prompt in the same
 * press, observed on device): 'held' once all are held, 'askAgain' after a grant with more missing.
 */
export async function ensurePermissions(ps: readonly Permission[]): Promise<PermissionsState> {
  const missing: Permission[] = [];
  for (const p of ps) {
    if (!(await held(`plugin.permission.${p}`))) {
      missing.push(p);
    }
  }
  if (missing.length === 0) {
    return 'held';
  }
  if (!(await ensurePermission(missing[0]))) {
    return 'denied';
  }
  return missing.length === 1 ? 'held' : 'askAgain';
}
