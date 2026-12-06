import type { App } from '../app';
import { sendInputMany } from '../bridge';
import { clear, h, iconButton } from '../dom';
import { groupColor } from '../layout';

/**
 * Multi-execution: run one command on many terminals at once, or mirror live typing
 * ("broadcast") from the focused terminal to every selected one.
 */
export class MultiExecBar {
  readonly el = h('div', { class: 'multiexec', hidden: true });
  private readonly input = h('input', { class: 'input mono', placeholder: 'Command to run on the selected terminals, then Enter', spellcheck: 'false' });
  private readonly history: string[] = [];
  private historyIndex = -1;

  constructor(private readonly app: App) {
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.send(this.input.value + '\r');
        if (this.input.value) this.history.unshift(this.input.value);
        this.historyIndex = -1;
        this.input.value = '';
      } else if (e.key === 'ArrowUp' && this.history.length) {
        this.historyIndex = Math.min(this.history.length - 1, this.historyIndex + 1);
        this.input.value = this.history[this.historyIndex];
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        this.historyIndex = Math.max(-1, this.historyIndex - 1);
        this.input.value = this.historyIndex >= 0 ? this.history[this.historyIndex] : '';
        e.preventDefault();
      } else if (e.key === 'c' && e.ctrlKey && !this.input.value) {
        this.send('\x03');
      }
    });
  }

  private targets(): string[] {
    return this.app.views.filter((v) => v.selected && v.state === 'open' && v.info).map((v) => v.info!.id);
  }

  private send(data: string): void {
    const ids = this.targets();
    if (ids.length) sendInputMany(ids, data);
  }

  render(): void {
    this.el.hidden = !this.app.multiExecOpen;
    if (!this.app.multiExecOpen) return;
    clear(this.el);
    const views = this.app.views;
    const groups = [...new Set(views.map((v) => v.group))];
    const selectWhere = (pred: (g: string) => boolean) => {
      for (const v of views) v.selected = pred(v.group);
      this.app.renderTabs();
      this.render();
    };
    const count = views.filter((v) => v.selected).length;
    this.el.append(
      h('div', { class: 'multi-top' },
        h('strong', {}, 'Multi-execution'),
        // The count is the select-all switch; the tab checkboxes pick single terminals.
        h('button', { class: 'chip count', title: count === views.length ? 'Select none' : 'Select all', onClick: () => selectWhere(() => count !== views.length) }, `${count} of ${views.length} selected`),
        ...groups.map((g) => h('button', { class: 'chip', title: 'Select only this host', onClick: () => selectWhere((x) => x === g) }, h('span', { class: 'dot', style: { background: groupColor(g) } }), g)),
        h('span', { class: 'spacer' }),
        h('label', { class: 'check' + (this.app.broadcast ? ' on' : ''), title: 'Keys typed in a selected terminal are sent to all selected terminals' },
          h('input', { type: 'checkbox', checked: this.app.broadcast, onChange: (e: Event) => {
            this.app.broadcast = (e.target as HTMLInputElement).checked;
            this.render();
          } }), h('span', {}, 'Broadcast typing')),
        iconButton('close', 'Close multi-execution', () => this.app.toggleMultiExec())),
      h('div', { class: 'multi-input' }, this.input,
        h('button', { class: 'btn primary small', disabled: count === 0, onClick: () => {
          this.send(this.input.value + '\r');
          this.input.value = '';
        } }, `Run on ${count}`)));
  }
}
