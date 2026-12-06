import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { App, type InitData } from './app';
import { rpc } from './bridge';

async function boot(): Promise<void> {
  performance.mark('rickssh:start');
  const root = document.getElementById('app')!;
  try {
    const init = await rpc<InitData>('app.init');
    performance.mark('rickssh:init');
    // Wait for the terminal font so the first fit measures the right cell size.
    await document.fonts.ready;
    performance.mark('rickssh:fonts');
    (window as unknown as { rickssh: App }).rickssh = new App(root, init);
    performance.mark('rickssh:ready'); // tests/e2e/perf.mjs reads these
  } catch (e) {
    root.textContent = 'RickSSH failed to start: ' + (e as Error).message;
  }
}

void boot();
