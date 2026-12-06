// Memory and idle CPU with many terminals open. Run through tests/e2e/load.sh.
// Usage (Windows node): node load.mjs <RickSSH.exe> [terminals]
import { spawn, execSync } from 'node:child_process';
const [,, exe, count = '12'] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { execSync('taskkill /IM RickSSH.exe /T /F', { stdio: 'ignore' }); } catch {}
await sleep(1500);
spawn(exe, [], { detached: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333' } }).unref();
let page; while (!page) { try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.url.includes('rickssh.local')); } catch {} if (!page) await sleep(50); }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const w = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (w.has(d.id)) { w.get(d.id)(d); w.delete(d.id); } };
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; w.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async (e) => (await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
while (!(await js('!!window.rickssh'))) await sleep(20);

// RickSSH.exe and every process it started (Edge's browser, GPU, renderer...): private memory and CPU time each.
const ps = `$root=(Get-Process RickSSH).Id; $all=Get-CimInstance Win32_Process; $ids=@($root); do { $n=$ids.Count; $ids += @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }) } while ($ids.Count -gt $n); $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { $_.Name -replace '.exe','' }; '{0} {1} {2} {3}' -f $_.ProcessId, $t, $_.PrivatePageCount, ([long]$_.KernelModeTime + [long]$_.UserModeTime) }`;
const procs = () => execSync(`powershell -NoProfile -Command "${ps.replace(/"/g, '\\"')}"`).toString().trim().split(/\r?\n/).map((l) => { const [pid, type, mem, cpu] = l.trim().split(' '); return { pid, type, mem: Number(mem), cpu: Number(cpu) }; });
const heap = async () => Math.round((await cdp('Runtime.getHeapUsage')).result.usedSize / 1048576);
const report = async (label) => {
  const a = procs(); const t = Date.now(); await sleep(10000); const b = procs(); const ms = Date.now() - t;
  const rows = b.map((p) => ({ ...p, pct: ((p.cpu - (a.find((x) => x.pid === p.pid)?.cpu ?? p.cpu)) / 1e4 / ms) * 100 }));
  const mb = (x) => Math.round(x / 1048576), sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  console.log(`${label}: memory ${mb(sum('mem'))} MB, JS heap ${await heap()} MB, idle CPU ${sum('pct').toFixed(1)} % of one core`);
  console.log('   ' + rows.filter((r) => r.mem > 20 * 1048576 || r.pct >= 0.1).map((r) => `${r.type} ${mb(r.mem)} MB ${r.pct.toFixed(1)}%`).join(' · '));
};

await sleep(2000); await report('empty');
await js(`new MutationObserver(() => { const b = document.querySelector('.overlay .hostkey') && document.querySelector('.overlay .btn.primary'); if (b) b.click(); }).observe(document.body, { childList: true, subtree: true }), 1`);
const ids = ['web1', 'web2', 'api1', 'db1', 'pihole', 'nas', 'mac'];
await js(`rickssh.setViewMode('split')`);
for (let i = 0; i < Number(count); i++) await js(`rickssh.open('${ids[i % ids.length]}'), 1`);
await js(`(async () => { while (rickssh.views.filter(v => v.state === 'open').length < ${count}) await new Promise(r => setTimeout(r, 50)); })()`);
await sleep(1500); await report(`${count} terminals, side by side`);
// Fill every scrollback (20 000 lines by default).
await js(`rickssh.views.forEach(v => v.term.input('seq 1 30000\\r', true)), 1`);
await js(`(async () => { const done = (v) => { const b = v.term.buffer.active; return b.length > 20000 && /[$#%] ?$/.test(b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? ''); }; const end = Date.now() + 60000; while (Date.now() < end && !rickssh.views.every(done)) await new Promise(r => setTimeout(r, 200)); })()`);
await sleep(3000); await report(`${count} terminals, full scrollback`);
await js(`rickssh.setViewMode('tabs')`); await sleep(1500); await report(`${count} terminals, one at a time`);
await sleep(25000); await report(`${count} terminals, one at a time, 40 s later (hidden ones release the GPU)`);
console.log('GPU renderers in use: ' + await js('rickssh.views.filter(v => v.gpu).length'));
if (process.env.RICKSSH_PROFILE === '1') {
  // Where the idle time goes: a 6 s CPU profile of the UI, top functions by self time.
  await cdp('Profiler.enable'); await cdp('Profiler.start'); await sleep(6000); const prof = (await cdp('Profiler.stop')).result.profile;
  const self = new Map(); const dt = prof.timeDeltas; const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  prof.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0)); });
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${(v / 1000).toFixed(0)} ms ${k}`).join('\n'));
}
try { execSync('taskkill /IM RickSSH.exe /T /F', { stdio: 'ignore' }); } catch {}
process.exit(0);
