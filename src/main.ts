import {Image} from 'react-native';
import {PluginManager, type Element} from 'sn-plugin-lib';
import {showSettings} from './App';
import {log} from './log';
import {closeSession, onNoteChanged, toggleSession} from './zoom/session';

const TOOLBAR = 1;
const ICON = Image.resolveAssetSource(require('../assets/icon.png')).uri;

const buttons: {id: number; name: string; showType: number; run: () => Promise<void>}[] = [
  {id: 13, name: 'Zoom Writer', showType: 0, run: toggleSession},
  {id: 14, name: 'Zoom Writer settings', showType: 1, run: openSettings},
];

/** In the plugin view; an open pane closes first (its windows sit above the view). */
async function openSettings(): Promise<void> {
  await closeSession();
  showSettings(true);
  await PluginManager.showPluginView();
}

export async function start(): Promise<void> {
  await PluginManager.init();
  for (const {id, name, showType} of buttons) {
    await PluginManager.registerButton(TOOLBAR, ['NOTE'], {id, name, icon: ICON, showType});
  }
  PluginManager.registerButtonListener({
    onButtonPress: ({id}) => {
      log('button', {id});
      buttons
        .find(b => b.id === id)
        ?.run()
        .catch(e => log(`button ${id} failed`, String(e)));
    },
  });
  // Any NOTE pen-up (writing or erasing on the page) may change what the box shows.
  PluginManager.registerEventListener('event_pen_up', 1, {
    onMsg: (msg: Element[]) => {
      onNoteChanged(msg ?? []).catch(e => log('note change failed', String(e)));
    },
  });
  log('started');
}
