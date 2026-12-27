// Stops a test run when the app is stuck: every 2 s it asks the .NET side something trivial, through the page.
// No answer for 10 s means one of the two hangs, or an error box is waiting for a click. Exit code 3 tells the
// run script to print that box's text.
const LIMIT = 10_000;
export function watch(js, sleep) {
  const ping = `new Promise((res) => { const rid = 800000 + Math.floor(Math.random() * 99999); const h = (e) => { if (e.data?.op === 'rpcResult' && e.data.id === rid) { window.chrome.webview.removeEventListener('message', h); res(true); } }; window.chrome.webview.addEventListener('message', h); window.chrome.webview.postMessage(JSON.stringify({ op: 'rpc', id: rid, method: 'net.addresses', params: {} })); })`;
  void (async () => {
    for (;;) {
      const answered = await Promise.race([js(ping).then(() => true, () => true), sleep(LIMIT).then(() => false)]);
      if (!answered) { console.log(`FAIL the app is stuck: no answer for ${LIMIT / 1000} s`); process.exit(3); }
      await sleep(2000);
    }
  })();
}
