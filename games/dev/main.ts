/** Dev-box entry point. The consuming game repos have their own equivalent. */

import { runGame } from '../../src/index.js';
import { DEV_GAME } from './dev.js';

const params = new URLSearchParams(location.search);

const handle = runGame(DEV_GAME, {
  seed: Number(params.get('seed') ?? 1),
  // ?auto=1 boots straight into a running match with no gesture, which is how
  // the capture and perf tools drive it.
  autoStart: params.get('auto') === '1',
});

const boot = document.getElementById('boot');
if (boot) {
  if (params.get('auto') === '1') boot.remove();
  else {
    const dismiss = (): void => boot.remove();
    boot.addEventListener('click', dismiss, { once: true });
    window.addEventListener('keydown', dismiss, { once: true });
  }
}

// Handy in the console; the automated tools use window.__game instead.
Object.assign(window, { handle });
