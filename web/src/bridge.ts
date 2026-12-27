// The UI's only channel to the .NET host.
//
// Hot path (plain strings, no JSON): input, multi-exec input, render acks, resizes, output.
// Everything else is JSON: rpc calls, host->UI questions (ask/answer) and pushed events.

interface WebViewBridge {
  postMessage(message: unknown): void;
  postMessageWithAdditionalObjects(message: unknown, objects: ArrayLike<unknown>): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

interface PhotinoExternal {
  sendMessage(message: string): void;
  receiveMessage(callback: (message: string) => void): void;
}

declare global {
  interface Window {
    chrome?: { webview?: WebViewBridge };
  }
}

const SOH = '\u0001';
const photino = (window as unknown as { external?: Partial<PhotinoExternal> }).external;
/** Linux/macOS host (Photino): strings only, and dropped files come without paths. */
export const isPhotino = typeof photino?.sendMessage === 'function';
const wv: WebViewBridge = isPhotino ? photinoBridge(photino as PhotinoExternal) : window.chrome?.webview ?? createDevBridge();

function photinoBridge(ext: PhotinoExternal): WebViewBridge {
  return {
    postMessage: (m) => ext.sendMessage(String(m)),
    postMessageWithAdditionalObjects: (m) => ext.sendMessage(String(m)),
    addEventListener: (_t, listener) =>
      ext.receiveMessage((msg) => listener({ data: msg.charCodeAt(0) === 123 ? JSON.parse(msg) : msg } as MessageEvent)),
  };
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
const pending = new Map<number, Pending>();
const listeners = new Map<string, Set<(data: any) => void>>();
let seq = 0;
let outputHandler: (id: string, data: string) => void = () => {};
let askHandler: (kind: string, data: any) => Promise<unknown> = async () => null;

wv.addEventListener('message', (e: MessageEvent) => {
  const d = e.data;
  if (typeof d === 'string') {
    if (d.charCodeAt(0) === 1 && d[1] === 'o') {
      const sep = d.indexOf(SOH, 2);
      outputHandler(d.slice(2, sep), d.slice(sep + 1));
    }
    return;
  }
  onJson(d);
});

function onJson(m: any): void {
  switch (m.op) {
    case 'rpcResult': {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.result);
      else p.reject(new Error(m.error));
      return;
    }
    case 'ask':
      askHandler(m.kind, m.data)
        .catch(() => null)
        .then((value) => wv.postMessage(JSON.stringify({ op: 'answer', id: m.id, value: value ?? null })));
      return;
    case 'dropBytes':
      dropBytes(m.data?.token);
      return;
    default:
      listeners.get(m.op)?.forEach((fn) => fn(m.data !== undefined ? m.data : m));
  }
}

export function rpc<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    wv.postMessage(JSON.stringify({ op: 'rpc', id, method, params }));
  });
}

export const sendInput = (id: string, data: string) => wv.postMessage(SOH + 'i' + id + SOH + data);
export const sendInputMany = (ids: string[], data: string) => wv.postMessage(SOH + 'm' + ids.join(',') + SOH + data);
export const sendAck = (id: string, chars: number) => wv.postMessage(SOH + 'a' + id + SOH + chars);
export const sendResize = (id: string, cols: number, rows: number) => wv.postMessage(SOH + 'r' + id + SOH + cols + ',' + rows);

/** announce: the host answers with a "dropped" event (paths on the server) when the upload is complete. */
type DropMeta = { term: string; dir?: string | null; fallbackDir?: string | null; announce?: boolean };

/**
 * Files dropped from the file manager.
 * - Windows (WebView2): the host receives their real paths with the message.
 * - Linux: file managers also offer file:// URIs, which are real paths too.
 * - Otherwise (macOS): stream the bytes to the host in 1 MiB chunks, folders included.
 */
export function sendDrop(meta: DropMeta, data: DataTransfer): void {
  if (!isPhotino) {
    // Photos dragged from a browser, WhatsApp, Outlook or the Photos app are "virtual" files with no
    // path on disk. Keep their bytes: the host asks for them (dropBytes) when a path is missing.
    const token = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const files = [...data.files];
    pendingDrops.set(token, { meta, files });
    setTimeout(() => pendingDrops.delete(token), 60_000);
    try {
      wv.postMessageWithAdditionalObjects(JSON.stringify({ op: 'drop', token, count: files.length, ...meta }), data.files);
    } catch {
      dropBytes(token); // the web view would not pass these files on: send the bytes
    }
    return;
  }
  const uris = data.getData('text/uri-list');
  const paths = uris.split(/\r?\n/).filter((l) => l.startsWith('file://')).map((l) => decodeURIComponent(new URL(l).pathname));
  if (paths.length) {
    wv.postMessage(JSON.stringify({ op: 'dropPaths', ...meta, paths }));
    return;
  }
  const entries = [...data.items].map((i) => i.webkitGetAsEntry()).filter((e): e is FileSystemEntry => !!e);
  void streamEntries(meta, entries.length ? entries : null, [...data.files]);
}

const pendingDrops = new Map<string, { meta: DropMeta; files: File[] }>();

/** Host: the dropped files have no paths (virtual files), send their bytes instead. */
function dropBytes(token: string): void {
  const d = pendingDrops.get(token);
  pendingDrops.delete(token);
  if (d) void streamEntries(d.meta, null, d.files);
}

/** Uploads in-memory files (an image pulled out of a web page, for example) like dropped files. */
export function sendFiles(meta: DropMeta, files: File[]): void {
  void streamEntries(meta, null, files);
}

async function streamEntries(meta: DropMeta, entries: FileSystemEntry[] | null, files: File[]): Promise<void> {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const list: { file: File; path: string }[] = [];
  const walk = async (e: FileSystemEntry, prefix: string): Promise<void> => {
    if (e.isFile) {
      list.push({ file: await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)), path: prefix + e.name });
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      let batch: FileSystemEntry[];
      do {
        batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        for (const child of batch) await walk(child, prefix + e.name + '/');
      } while (batch.length);
    }
  };
  if (entries) for (const e of entries) await walk(e, '');
  else files.forEach((f) => list.push({ file: f, path: f.name }));

  const CHUNK = 1 << 20;
  for (const { file, path } of list) {
    for (let off = 0; off < file.size || off === 0; off += CHUNK) {
      const bytes = new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      wv.postMessage(JSON.stringify({ op: 'blob', id, path, data: btoa(bin), last: off + CHUNK >= file.size }));
      if (file.size === 0) break;
    }
  }
  const roots = [...new Set(list.map((l) => l.path.split('/')[0]))];
  wv.postMessage(JSON.stringify({ op: 'blobEnd', id, roots, ...meta }));
}

export const onOutput = (fn: (id: string, data: string) => void) => (outputHandler = fn);
export const onAsk = (fn: (kind: string, data: any) => Promise<unknown>) => (askHandler = fn);

export function on(op: string, fn: (data: any) => void): void {
  if (!listeners.has(op)) listeners.set(op, new Set());
  listeners.get(op)!.add(fn);
}

export const isDev = !isPhotino && !window.chrome?.webview;

/** Lets `npm run dev` render the UI in a normal browser with a local echo "server". */
function createDevBridge(): WebViewBridge {
  let handler: (e: MessageEvent) => void = () => {};
  const emit = (data: unknown) => setTimeout(() => handler({ data } as MessageEvent), 0);
  const doc = { version: 1, folders: [{ id: 'f1', name: 'Demo', parentId: null, expanded: true }], sessions: [] as any[] };
  return {
    addEventListener: (_t, l) => (handler = l),
    postMessageWithAdditionalObjects: () => {},
    postMessage(message: unknown) {
      const m = String(message);
      if (m.charCodeAt(0) === 1) {
        const sep = m.indexOf(SOH, 2);
        if (m[1] === 'i') emit(SOH + 'o' + m.slice(2, sep) + SOH + m.slice(sep + 1).replace(/\r/g, '\r\n$ '));
        return;
      }
      const req = JSON.parse(m);
      if (req.op !== 'rpc') return;
      let result: unknown = null;
      if (req.method === 'app.init') result = { doc, settings: null, version: 'dev' };
      if (req.method === 'profiles.save') {
        doc.sessions = doc.sessions.filter((s) => s.id !== req.params.profile.id).concat(req.params.profile);
        result = req.params.profile;
        emit({ op: 'profiles', data: { doc } });
      }
      if (req.method === 'term.open') {
        const p = doc.sessions.find((s) => s.id === req.params.profileId);
        const id = 't' + Math.random().toString(36).slice(2, 8);
        result = { id, profileId: p?.id, name: p?.name, host: p?.host, groupAddress: p?.host, serverVersion: 'dev', cipher: 'none', shellIntegration: false };
        emit(SOH + 'o' + id + SOH + 'RickSSH dev mode (local echo)\r\n$ ');
      }
      emit({ op: 'rpcResult', id: req.id, ok: true, result });
    },
  };
}
