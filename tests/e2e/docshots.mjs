// Documentation screenshots (docs/screenshots). Run through tests/e2e/docshots.sh, one phase per app launch.
// Usage: node docshots.mjs <phase> <outDir>. Phases: split, trust, panel, themes, termthemes.
// Personal data never reaches the pictures: before each shot, the local user name, the test-server folder and
// this machine's WSL address are replaced in the window's text by the demo identity ("admin", /home/admin,
// 10.0.0.12) that the demo prompt already uses.
import fs from 'node:fs';
const [,, phase, out] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page; for (let i = 0; i < 100 && !page; i++) { try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.url.includes('rickssh.local')); } catch {} if (!page) await sleep(200); }
if (!page) { console.log('FAIL no devtools page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const w = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (w.has(d.id)) { w.get(d.id)(d); w.delete(d.id); } };
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async (e) => { const r = await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(e.slice(0, 80) + ' -> ' + (r.result.exceptionDetails.exception?.description ?? '')); return r.result?.result?.value; };
const until = async (e, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(e)) return; await sleep(50); } throw new Error('timeout ' + e); };

const redact = () => js(`(() => {
  const user = ${JSON.stringify(process.env.RICKSSH_SHOT_USER ?? '')}, dir = ${JSON.stringify(process.env.RICKSSH_SHOT_DIR ?? '')}, ip = ${JSON.stringify(process.env.RICKSSH_SHOT_IP ?? '')};
  const base = dir.split('/').pop();
  const fix = (s) => { if (dir) s = s.split(dir).join('/home/admin').split('/' + base + '/').join('/admin/'); if (user) s = s.split(user).join('admin'); if (ip) s = s.split(ip).join('10.0.0.12'); return s; };
  // This PC's own addresses (top right): placeholders in the documentation.
  for (const ip of document.querySelectorAll('.my-ips .ip')) { const k = ip.querySelector('.ip-kind'); ip.replaceChildren(...(k ? [k] : []), '192.168.1.20'); }
  // Breadcrumbs: drop the test folder's own path segments so it reads / home / admin / demo-home.
  if (dir) for (const c of document.querySelectorAll('.crumbs')) {
    const segs = dir.split('/').filter(Boolean), crumbs = [...c.querySelectorAll('.crumb')], k = crumbs.findIndex((b) => b.textContent === segs[0]);
    if (k >= 0 && segs.every((s, i) => crumbs[k + i]?.textContent === s))
      for (const b of crumbs.slice(k + 2, k + segs.length)) { b.previousElementSibling?.classList.contains('crumb-sep') && b.previousElementSibling.remove(); b.remove(); }
    // A long path starts with "…": the test folder's name reads as the demo user's home.
    for (const b of crumbs) if (b.textContent === base) b.textContent = 'admin';
    for (const b of crumbs) if (b.title) b.title = fix(b.title);
  }
  const fixText = (root) => {
    if (root.nodeType === Node.TEXT_NODE) { const t = fix(root.nodeValue); if (t !== root.nodeValue) root.nodeValue = t; return; }
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) { const t = fix(n.nodeValue); if (t !== n.nodeValue) n.nodeValue = t; }
  };
  fixText(document.body);
  // Parts that redraw on their own (the status bar's live numbers rebuild it every second) are redacted as they
  // change, before the next paint, so a screenshot taken at any moment never shows the real values.
  if (!window.__redactObserver) {
    window.__redactObserver = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') fixText(m.target);
        else for (const n of m.addedNodes) fixText(n);
      }
    });
    window.__redactObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  }
  for (const i of document.querySelectorAll('input, textarea')) i.value = fix(i.value);
})()`);
const shot = async (n) => { await redact(); await sleep(50); fs.writeFileSync(`${out}/${n}.png`, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); console.log('shot', n); };
const autoTrust = () => js(`new MutationObserver(() => { const b = document.querySelector('.overlay .hostkey') && document.querySelector('.overlay .btn.primary'); if (b) b.click(); }).observe(document.body, { childList: true, subtree: true })`);
const openAll = async (ids) => { for (const s of ids) await js(`rickssh.open('${s}')`); await until(`rickssh.views.length === ${ids.length} && rickssh.views.every(v => v.state === 'open')`); await sleep(1500); };
const typeIn = (cmds) => js(`rickssh.views.forEach((v, i) => ${JSON.stringify(cmds)}[i] && v.term.input(${JSON.stringify(cmds)}[i] + '\\r', true))`);
const settings = async (sel) => { await js(`void rickssh.run('settings'), 1`); await until(`!!document.querySelector('${sel}')`); };
const footer = (label) => js(`[...document.querySelectorAll('.modal-footer .btn')].find(b => b.textContent === '${label}').click()`);
const pickTheme = (cls, name) => js(`[...document.querySelectorAll('.${cls}')].find(c => c.querySelector('.theme-name')?.textContent === '${name}').click()`);

await until('!!window.rickssh');

if (phase === 'split') {
  await autoTrust(); await js(`rickssh.setSpace('swork'); rickssh.setViewMode('split')`);
  await openAll(['web1', 'web2', 'api1', 'db1']);
  await typeIn(['clear; cat README.md; ls projects', 'clear; uptime -p; echo; tail -4 logs/app.log', 'clear; echo "deploy v2.4.1"; date -u +%FT%TZ; ls backups', 'clear; ls -1 projects/web projects/api']);
  await sleep(800); await js(`rickssh.setActive(rickssh.views[0])`); await sleep(300);
  await shot('split');
}

if (phase === 'trust') {
  await js(`document.querySelector('.row.session[data-id=web1]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until(`!!document.querySelector('.overlay .hostkey')`); await sleep(200);
  // The terminal is a canvas, so its one line is rewritten with the demo identity instead of redacted as text.
  await js(`(() => { const v = rickssh.active, p = v.profile; v.term.reset(); v.writeNotice('Connecting to admin@' + p.host + ':' + p.port + '...'); })()`); await sleep(200);
  await shot('hostkey');
  await js(`document.querySelector('.overlay .btn.primary').click()`); await until(`rickssh.active?.state === 'open'`);
  await sleep(1500); await js(`rickssh.active.term.input('clear; cd projects; ls\\r', true)`); await sleep(1200);
  await js(`void rickssh.newSession('fprod'), 1`); await until(`!!document.querySelector('.editor')`);
  await js(`(() => { const set = (l, v) => { const f = [...document.querySelectorAll('.editor .field')].find(x => x.querySelector('span')?.textContent.startsWith(l)); const i = f.querySelector('input,select'); i.value = v; i.dispatchEvent(new Event('input')); }; set('Name', 'mail-01'); set('Host name', '10.20.0.15'); set('Username', 'deploy'); })()`);
  await sleep(200); await shot('editor');
  await js(`[...document.querySelectorAll('.editor .nav-item')].find(b => b.textContent === 'Authentication').click()`); await sleep(200); await shot('editor-auth');
  await footer('Cancel'); await sleep(200);
  await autoTrust(); await js(`rickssh.setViewMode('split')`); for (const s of ['web2', 'api1', 'db1']) await js(`rickssh.open('${s}')`);
  await until(`rickssh.views.length === 4 && rickssh.views.every(v => v.state === 'open')`); await sleep(1500);
  await js(`rickssh.views.forEach(v => v.term.input('clear\\r', true)); rickssh.toggleMultiExec(); rickssh.views.forEach(v => v.selected = true); rickssh.multi.render(); rickssh.renderTabs()`);
  await js(`(() => { const i = document.querySelector('.multi-input input'); i.value = 'uptime -p'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); i.value = 'systemctl status nginx'; })()`); await sleep(900);
  await shot('multiexec');
  await js(`rickssh.toggleMultiExec()`);
  await js(`document.querySelectorAll('.drop-before,.drop-after').forEach(e => e.classList.remove('drop-before', 'drop-after')); document.querySelectorAll('.pane.dragging').forEach(e => e.classList.remove('dragging')); rickssh.setSpace(null); rickssh.sftp.show(false)`); await sleep(300);
  await shot('tabs-all');
}

if (phase === 'panel') {
  await autoTrust(); await js(`rickssh.setSpace('swork')`);
  await js(`rickssh.open('web1')`); await until(`rickssh.views[0]?.state === 'open'`); await sleep(1400);
  await js(`rickssh.views[0].term.input('clear; cd projects; ls -F\\r', true)`); await until(`document.querySelectorAll('.file-row').length > 0`); await sleep(900);
  await shot('files');
  // Quick connect: the ⚡ button above the session list, then user@host.
  await js(`document.querySelector('.sidebar-header .icon-btn[title^="Quick connect"]').click()`); await until(`!!document.querySelector('.quick-open input')`);
  await cdp('Input.insertText', { text: 'deploy@10.20.0.15' }); await sleep(300); await shot('quick-connect');
  await js(`document.querySelector('.quick-open input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
}

if (phase === 'themes') {
  await autoTrust(); await js(`rickssh.setSpace('swork'); rickssh.setViewMode('split')`);
  await openAll(['web1', 'web2', 'api1']);
  await typeIn(['clear; cd projects; ls -F', 'clear; tail -4 logs/app.log', 'clear; echo deploy ok; ls backups']); await sleep(900);
  await js(`rickssh.setActive(rickssh.views[0], true)`); await sleep(500);
  await settings('.theme-grid'); await pickTheme('theme-card', 'Daylight'); await sleep(400); await js(`document.querySelector('.theme-grid').scrollIntoView({ block: 'center' })`); await sleep(200); await shot('settings-themes');
  await footer('Save'); await sleep(500); await shot('theme-daylight');
  await js(`rickssh.sftp.show(false)`); await sleep(200); await js(`document.querySelector('.sidebar-header .icon-btn[title^="Sorted"]').click()`); await sleep(200); await shot('sort-menu');
  await js(`document.querySelector('.context-menu')?.remove()`);
  await settings('.theme-grid'); await pickTheme('theme-card', 'Midnight'); await footer('Save');
}

if (phase === 'termthemes') {
  await autoTrust(); await js(`rickssh.setSpace('swork')`); await js(`rickssh.open('web1')`); await until(`rickssh.views[0]?.state === 'open'`); await sleep(1400);
  await js(`rickssh.views[0].term.input('clear; ls -F; cat README.md\\r', true)`); await sleep(800);
  await settings('.term-card'); await js(`document.querySelector('.theme-grid.term').scrollIntoView({ block: 'start' })`); await sleep(300);
  await shot('settings-terminal-themes');
  await footer('Cancel');
}
process.exit(0);
