// Startup and first-connection timings of the real app. Run through tests/e2e/perf.sh.
// Usage (Windows node): node perf.mjs <RickSSH.exe> <runs>
import { spawn, execSync } from 'node:child_process';
const [,, exe, runs = '3'] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
for (let run = 0; run < Number(runs); run++) {
  try { execSync('taskkill /IM RickSSH.exe /T /F', { stdio: 'ignore' }); } catch {}
  await sleep(1500);
  const t0 = Date.now();
  spawn(exe, [], { detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333' } }).unref();
  let page; while (!page) { try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.url.includes('rickssh.local')); } catch {} if (!page) await sleep(20); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const w = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (w.has(d.id)) { w.get(d.id)(d); w.delete(d.id); } };
  const js = async (e) => { const i = ++id; const r = await new Promise((res) => { w.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: e, awaitPromise: true, returnByValue: true } })); }); return r.result?.result?.value; };
  while (!(await js('!!window.rickssh'))) await sleep(10);
  const m = await js(`(() => { const nav = performance.getEntriesByType('navigation')[0]; const mk = (n) => performance.getEntriesByName(n)[0]?.startTime ?? -1; return { origin: performance.timeOrigin, dom: nav.domContentLoadedEventEnd, init: mk('rickssh:init'), fonts: mk('rickssh:fonts'), ready: mk('rickssh:ready') }; })()`);
  // First connection: double-click equivalent, until the shell prompt is on screen.
  await js(`new MutationObserver(() => { const b = document.querySelector('.overlay .hostkey') && document.querySelector('.overlay .btn.primary'); if (b) b.click(); }).observe(document.body, { childList: true, subtree: true }), 1`);
  const c = await js(`(async () => { const t = performance.now(); const pending = rickssh.open('web1'); const rpcAt = performance.getEntriesByName('rickssh:term.open').at(-1)?.startTime - t; await pending; const v = rickssh.views.at(-1);
    while (v.state !== 'open') await new Promise((r) => setTimeout(r, 5)); const open = performance.now() - t;
    const promptSeen = () => { const b = v.term.buffer.active; for (let y = 0; y < b.length; y++) if (/[$#%] ?$/.test(b.getLine(y)?.translateToString(true) ?? '')) return true; return false; };
    while (!promptSeen()) await new Promise((r) => setTimeout(r, 5)); const prompt = performance.now() - t;
    const t2 = performance.now(); await rickssh.open('web1'); const v2 = rickssh.views.at(-1); while (v2.state !== 'open') await new Promise((r) => setTimeout(r, 5));
    return { open, prompt, second: performance.now() - t2, rpcAt }; })()`);
  const r = { window: Math.round(m.origin - t0), dom: Math.round(m.origin + m.dom - t0), init: Math.round(m.origin + m.init - t0), ready: Math.round(m.origin + m.ready - t0), connect: Math.round(c.open), prompt: Math.round(c.prompt), sameServer: Math.round(c.second), uiBeforeRpc: Math.round(c.rpcAt) };
  console.log(`run ${run + 1}: ` + JSON.stringify(r)); results.push(r); ws.close();
}
const med = (k) => results.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(results.length / 2)];
console.log('median: ' + JSON.stringify(Object.fromEntries(Object.keys(results[0]).map((k) => [k, med(k)]))));
try { execSync('taskkill /IM RickSSH.exe /T /F', { stdio: 'ignore' }); } catch {}
process.exit(0);
