import type { App } from '../app';
import { rpc } from '../bridge';
import { clear, h, iconButton } from '../dom';
import type { TermView } from '../terminals';
import { newId, type TunnelKind, type TunnelStatus } from '../types';
import { modal, toast } from './dialogs';

/** Live tunnels of one connection: list, start and stop without reconnecting. */
export async function openTunnelsDialog(_app: App, view: TermView): Promise<void> {
  if (!view.info) return;
  const term = view.info.id;
  const list = h('div', { class: 'tunnel-live' });
  const refresh = async () => {
    const tunnels = await rpc<TunnelStatus[]>('tunnels.list', { term });
    clear(list);
    if (tunnels.length === 0) list.append(h('p', { class: 'hint' }, 'No tunnels running on this connection.'));
    for (const t of tunnels) {
      const s = t.spec;
      const desc = s.kind === 'Dynamic'
        ? `SOCKS proxy on ${s.bindHost}:${t.boundPort}`
        : s.kind === 'Local'
          ? `${s.bindHost}:${t.boundPort} (this PC) → ${s.destHost}:${s.destPort} (from server)`
          : `${s.bindHost}:${s.bindPort} (server) → ${s.destHost}:${s.destPort} (from this PC)`;
      list.append(h('div', { class: 'tunnel-row' },
        h('span', { class: 'badge ' + (t.running && !t.error ? 'ok' : 'bad') }, t.error ? 'error' : t.running ? 'running' : 'stopped'),
        h('span', { class: 'grow' }, s.description ? `${s.description}: ${desc}` : desc),
        t.error ? h('span', { class: 'form-error' }, t.error) : null,
        iconButton('close', 'Stop', async () => {
          await rpc('tunnels.stop', { term, id: s.id });
          void refresh();
        })));
    }
  };

  const kind = h('select', { class: 'input' }, h('option', { value: 'Local' }, 'Local (-L)'), h('option', { value: 'Remote' }, 'Remote (-R)'), h('option', { value: 'Dynamic' }, 'SOCKS (-D)'));
  const bindHost = h('input', { class: 'input host', value: '127.0.0.1' });
  const bindPort = h('input', { class: 'input num', type: 'number', value: 8080 });
  const destHost = h('input', { class: 'input host', value: 'localhost' });
  const destPort = h('input', { class: 'input num', type: 'number', value: 80 });
  const add = async () => {
    try {
      const r = await rpc<TunnelStatus>('tunnels.start', { term, spec: {
        id: newId(), kind: kind.value as TunnelKind, bindHost: bindHost.value, bindPort: Number(bindPort.value),
        destHost: destHost.value, destPort: Number(destPort.value), autoStart: false,
      } });
      if (r.error) toast(r.error, 'error');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
    void refresh();
  };

  await refresh();
  await modal(`Tunnels: ${view.title}`, h('div', { class: 'form' },
    list,
    h('h3', {}, 'Start a tunnel'),
    h('div', { class: 'tunnel-row' }, kind, bindHost, bindPort, '→', destHost, destPort, h('button', { class: 'btn primary small', onClick: () => void add() }, 'Start')),
    h('p', { class: 'hint' }, 'Tunnels started here last until the connection closes. Save permanent ones in the session editor.')), [{ label: 'Close', kind: 'primary' }], { wide: true });
}
