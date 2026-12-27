// End-to-end checks of what a unit test can't show: persistent sessions, enhanced keys, pictures, agent keys,
// local shells and sync, in the real app. Run through tests/e2e/run-features.sh. Usage: node features.mjs <syncFolder> <outDir>
import fs from 'node:fs';
import { watch } from './watchdog.mjs';
const [,, syncDir, shotDir] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;
for (let i = 0; i < 100 && !page; i++) { try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page' && t.url.includes('rickssh.local')); } catch {} if (!page) await sleep(200); }
if (!page) { console.log('FAIL no devtools page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiters = new Map(); const errors = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { waiters.get(d.id)?.(d); waiters.delete(d.id); }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map(a => a.value ?? a.description).join(' '));
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !d.params.entry.url?.endsWith('/favicon.ico')) errors.push(d.params.entry.text + ' ' + (d.params.entry.url ?? '')); };
const cdp = (method, params = {}) => new Promise(r => { const i = ++id; waiters.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(expr.slice(0, 90) + ' -> ' + (r.result.exceptionDetails.exception?.description ?? '').slice(0, 300)); return r.result?.result?.value; };
const screen = () => js(`(() => { const b = rickssh.active.term.buffer.active, o = []; for (let i = Math.max(0, b.length - 14); i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.filter(Boolean).join('\\n'); })()`);
const until = async (expr, ms = 10000, what = expr) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(expr)) return true; await sleep(40); } throw new Error('timeout: ' + what + '\n' + await screen().catch(() => '')); };
const shot = async (name) => fs.writeFileSync(`${shotDir}/${name}.png`, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
let fails = 0;
const check = async (name, fn) => { try { console.log('PASS', name, '—', (await fn()) ?? 'ok'); } catch (e) { fails++; console.log('FAIL', name, '—', e.message.slice(0, 900)); await shot('fail-' + name.replace(/\W+/g, '-').slice(0, 40)); } };
const rpc = (method, params = {}) => js(`new Promise((res, rej) => { const rid = 900000 + Math.floor(Math.random() * 99999); const h = (e) => { if (e.data?.op === 'rpcResult' && e.data.id === rid) { window.chrome.webview.removeEventListener('message', h); e.data.ok ? res(e.data.result ?? null) : rej(new Error(e.data.error)); } }; window.chrome.webview.addEventListener('message', h); window.chrome.webview.postMessage(JSON.stringify({ op: 'rpc', id: rid, method: ${JSON.stringify(method)}, params: ${JSON.stringify(params)} })); })`);
const has = (s) => `(() => { const b = rickssh.active.term.buffer.active; for (let i = 0; i < b.length; i++) if ((b.getLine(i)?.translateToString(true) ?? '').includes(${JSON.stringify(s)})) return true; return false; })()`;
const send = (s) => js(`rickssh.active.term.input(${JSON.stringify(s)}, true)`);
const press = async (k, mods, vk, text) => { await js('rickssh.active.focus()'); for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code: k, modifiers: mods, windowsVirtualKeyCode: vk, text: type === 'keyDown' ? text : undefined }); };
const open = async (sid, ms = 15000) => { await js(`void rickssh.open('${sid}'), 1`); await until(`rickssh.active?.profile.id === '${sid}' && rickssh.active.state === 'open'`, ms, sid + ' open'); await sleep(900); };

await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Log.enable');
for (let i = 0; i < 200 && !(await js('!!window.rickssh')); i++) await sleep(50);
await js(`new MutationObserver(() => { const b = document.querySelector('.overlay .hostkey') && document.querySelector('.overlay .btn.primary'); if (b) b.click(); }).observe(document.body, { childList: true, subtree: true })`);
watch(js, sleep);
await js(`rickssh.setViewMode('tabs')`);

await check('Shift+Enter reaches a program that asked for it (Kitty protocol), and plain Enter stays Enter', async () => {
  await open('web1'); await send("printf '\\033[>1u'; cat -v\r"); await sleep(400); await press('Enter', 8, 13, '\r'); await until(has('^[[13;2u'), 4000, 'CSI 13;2u');
  await press('Escape', 0, 27); await until(has('^[[27u'), 4000, 'CSI 27u'); await send('\x03'); await sleep(400);
  const back = await js('rickssh.active.keyboard.kitty'); if (back !== 0) throw new Error('still on at the prompt'); await send('echo plain-$((40+2))'); await press('Enter', 0, 13, '\r'); await until(has('plain-42'), 4000); });
await check('Ctrl+C still interrupts at a normal prompt', async () => { await send('sleep 60\r'); await sleep(300); await press('c', 2, 67); await send('echo back-$((1+1))\r'); await until(has('back-2'), 4000); });

const layer = `(() => { const c = rickssh.active.body.querySelector('canvas.xterm-image-layer'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })()`;
await check('Sixel picture is drawn', async () => { await send(`clear; printf '\\033Pq#0;2;100;0;0#0!80~-!80~-!80~\\033\\\\\\n'\r`); await until(`${layer} > 500`, 5000, 'pixels'); return (await js(layer)) + ' px'; });
await check('iTerm2 picture (PNG) is drawn', async () => { await send('clear\r'); await sleep(500); const png = await js(`(() => { const c = document.createElement('canvas'); c.width = 60; c.height = 40; const x = c.getContext('2d'); x.fillStyle = '#0a0'; x.fillRect(0, 0, 60, 40); return c.toDataURL('image/png').split(',')[1]; })()`); const size = Buffer.from(png, 'base64').length;
  await send(`printf '\\033]1337;File=inline=1;size=${size}:${png}\\a\\n'\r`); await until(`${layer} > 500`, 5000, 'pixels'); await shot('picture'); return (await js(layer)) + ' px'; });

await check('a persistent session survives a lost connection, with its keys working', async () => {
  await open('keep'); await send('KEPT=still-$((6*7)); echo set-$((1+1))\r'); await until(has('set-2'), 5000);
  const first = await js('rickssh.active.info.id'); fs.writeFileSync(`${shotDir}/kill.flag`, ''); await until(`rickssh.active.state === 'open' && rickssh.active.info.id !== '${first}'`, 20000, 'reconnected'); await sleep(1200);
  await send('clear; echo "$KEPT"\r'); await until(has('still-42'), 5000, 'the same shell');
  await send("printf '\\033[>4;2m'; cat -v\r"); await sleep(500); await press('Enter', 8, 13, '\r'); await until(`${has('^[[27;2;13~')} || ${has('^[[13;2u')}`, 4000, 'Shift+Enter through tmux'); await send('\x03'); await sleep(200);
  await rpc('term.endPersistent', { term: await js('rickssh.active.info.id') }); });

await check('SSH agent: its keys are listed, and one logs in (Ed25519 and RSA)', async () => {
  const keys = await rpc('keys.agent'); if (keys.length !== 2) throw new Error(JSON.stringify(keys));
  await open('agent-ed'); await send('echo ed-$((1+1))\r'); await until(has('ed-2'), 5000); await open('agent-rsa'); await send('echo rsa-$((1+1))\r'); await until(has('rsa-2'), 5000); return keys.map(k => k.type).join(', '); });
await check('SSH agent: a chosen key that is not there says so', async () => { await js(`void rickssh.open('agent-gone'), 1`); await until(has('does not hold'), 5000, 'message'); await js('rickssh.close(rickssh.active)'); });

const shells = await rpc('local.list'); console.log('local shells:', shells.map(s => s.key).join(', '));
for (const [key, cmd, want, drop] of [['powershell', 'echo "ps-$(6*7)"\r', 'ps-42', "'C:\\a b.png'"], ['cmd', 'set /a 6*7+1000\r', '1042', '"C:\\a b.png"'], [shells.find(s => s.key.startsWith('wsl:'))?.key, 'echo wsl-$((6*7))\r', 'wsl-42', '/mnt/c/a\\ b.png']]) {
  await check(`local shell ${key}: runs, takes a dropped file's path`, async () => { if (!shells.some(s => s.key === key)) return 'not installed';
    await js(`void rickssh.openLocal(${JSON.stringify(key)}), 1`); await until(`rickssh.active?.profile.localShell === ${JSON.stringify(key)} && rickssh.active.state === 'open'`, 8000, 'open'); await until(`rickssh.active.term.buffer.active.cursorX > 1`, 15000, 'prompt'); await sleep(500);
    await send(cmd); await until(has(want), 8000, want);
    await js(`(() => { const h = { term: rickssh.active.info.id, paths: ['C:\\\\a b.png'], local: true }; window.chrome.webview.dispatchEvent(new MessageEvent('message', { data: { op: 'dropped', data: h } })); })()`); await until(has(drop), 5000, 'path ' + drop);
    if (key === 'powershell') await shot('local'); });
}
await check('local shell: files panel explains itself, menu has no server items, exit closes', async () => {
  await js(`rickssh.sftp.show(true, 'files')`); await sleep(200); const text = await js(`document.querySelector('.leftcol').textContent`); if (!text.includes('runs on your computer')) throw new Error(text.slice(0, 200));
  await js(`rickssh.active.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 200 }))`); const menu = await js(`[...document.querySelectorAll('.context-menu .menu-item')].map(b => b.textContent).join('|')`); await js(`document.querySelector('.context-menu')?.remove()`); if (/SFTP|Tunnels|VS Code|Save as/.test(menu)) throw new Error(menu);
  await send('\x15exit\r'); await until(`rickssh.active.state === 'closed'`, 8000, 'closed'); await until(has('The shell ended'), 3000); });
await check('the session opener lists the shells of this computer', async () => { await js('rickssh.quickOpen()'); await until(`[...document.querySelectorAll('.qo-section')].some(s => s.textContent === 'This computer')`, 3000); await shot('opener'); const n = await js(`document.querySelectorAll('.qo-item').length`); await js(`document.querySelector('.quick-open').remove()`); return n + ' rows'; });

await check('sync: turns on, writes only ciphertext, follows a change, turns off', async () => {
  const st = await rpc('sync.enable', { folder: syncDir, passphrase: 'an e2e passphrase', includeSecrets: false }); if (!st.enabled) throw new Error(JSON.stringify(st));
  const file = `${syncDir}\\rickssh-sync.rickssh`; const a = fs.readFileSync(file, 'utf8'); if (a.includes('web-01')) throw new Error('plaintext'); await rpc('profiles.rename', { id: 'web2', name: 'web-02b' });
  for (let i = 0; i < 100 && fs.readFileSync(file, 'utf8') === a; i++) await sleep(100); if (fs.readFileSync(file, 'utf8') === a) throw new Error('the change was not written'); });
await check('settings show sync; the editor shows the agent', async () => {
  await js(`(() => { document.querySelectorAll('.context-menu').forEach(m => m.remove()); void rickssh.run('settings'); })()`); await until(`!!document.querySelector('.editor-nav .nav-item')`, 3000); await js(`[...document.querySelectorAll('.editor-nav .nav-item')].find(b => b.textContent === 'Sessions').click()`); await until(`document.querySelector('.editor-page').textContent.includes('Sync now')`, 3000); await shot('sync'); await js(`[...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent === 'Cancel').click()`); await sleep(200);
  await js(`void rickssh.editSession('agent-ed'), 1`); await until(`!!document.querySelector('.editor')`, 3000); await js(`[...document.querySelectorAll('.editor-nav .nav-item, .editor-nav button')].find(b => b.textContent === 'Authentication').click()`); await until(`[...document.querySelectorAll('.editor select option')].some(o => o.textContent.includes('e2e-rsa'))`, 3000, 'agent keys'); await shot('agent'); await js(`[...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent === 'Cancel').click()`); await rpc('sync.disable'); });
await check('saved commands and the risky paste question open', async () => { await js(`void rickssh.run('savedCommands'), 1`); await sleep(300); await shot('commands'); const n = await js(`document.querySelectorAll('.overlay, .quick-open').length`); if (!n) throw new Error('nothing opened'); await js(`document.querySelectorAll('.overlay, .quick-open').forEach(e => e.remove())`); });
await check('typing with instant echo always on leaves the screen right', async () => { await js(`rickssh.settings.localEcho = 'on'`); await open('web1'); for (const c of 'echo insta-') await cdp('Input.insertText', { text: c }); await send('$((6*7))\r'); await until(has('insta-42'), 4000); await sleep(200); const left = await js('rickssh.active.echo.predictor?.pending ?? false'); if (left) throw new Error('letters left on the overlay'); });
await check('no JavaScript or security-policy errors', async () => { if (errors.length) throw new Error(errors.join('\n')); });
console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
