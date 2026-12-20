import { partyPairs, partyProps, type PartyInteractionCommand, type PartyInteractions } from './partyInteractions';

export class PartyMenu {
  readonly element = document.createElement('section');
  private readonly title = document.createElement('strong');
  private readonly actions = document.createElement('div');
  private readonly status = document.createElement('output');
  private pending = '';
  private opened = 0;
  private point = { x: 0, y: 0 };

  constructor(private readonly stage: HTMLElement, private readonly onRegionsChanged: () => void,
    private readonly send: (command: PartyInteractionCommand) => Promise<string>,
    private readonly onNativeMenu: (ownCat: boolean) => void) {
    this.element.className = 'party-interaction-menu';
    this.element.setAttribute('aria-label', '聚会互动');
    this.element.hidden = true;
    this.status.setAttribute('aria-live', 'polite');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'party-interaction-close';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭');
    close.onclick = () => this.close();
    this.element.append(this.title, close, this.actions, this.status);
    this.element.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); });
    stage.append(this.element);
  }

  open(target: string, name: string, localId: string, interactions: PartyInteractions | undefined,
    busy: boolean, point: { x: number; y: number }) {
    this.opened++;
    this.pending = '';
    this.point = point;
    this.status.textContent = '';
    this.title.textContent = name;
    this.actions.replaceChildren();
    const own = target === localId;
    if (interactions) {
      const pair = interactions.pair;
      const participating = pair && (pair.actor === localId || pair.target === localId);
      if (participating) this.command('结束当前互动', { kind: 'pair_end', pair: pair.id });
      if (!own) {
        for (const [mode, text] of partyPairs) this.command(text, { kind: 'pair', mode, target }, busy);
      } else {
        for (const [mode, text] of partyProps) {
          const selected = (interactions.props[localId] ?? 'none') === mode;
          this.command(text, { kind: 'prop', mode }, selected).setAttribute('aria-pressed', String(selected));
        }
        if (interactions.yarn_owned) this.command('开始传毛线球', { kind: 'yarn_start' }, busy);
      }
    }
    this.button('更多设置', () => { this.close(); this.onNativeMenu(own); });
    this.element.hidden = false;
    this.place();
  }

  private button(text: string, action: () => void, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.disabled = disabled;
    button.onclick = action;
    this.actions.append(button);
    return button;
  }

  private command(text: string, command: PartyInteractionCommand, disabled = false) {
    return this.button(text, () => {
      if (this.pending) return;
      const current = this.opened;
      this.pending = 'sending';
      this.status.textContent = '同步中…';
      void this.send(command).then(id => {
        if (current === this.opened) this.pending = id;
      }, error => {
        if (current !== this.opened) return;
        this.pending = '';
        this.showStatus(error instanceof Error ? error.message : String(error));
      });
    }, disabled);
  }

  applyResult(id: string | undefined, message: string | undefined, results: Record<string, string> | undefined) {
    if (!this.pending || this.element.hidden) return;
    const result = results?.[this.pending] ?? (id === this.pending ? message : undefined);
    if (!result) return;
    this.pending = '';
    if (result === '操作成功') this.close();
    else this.showStatus(result);
  }

  showStatus(text: string) {
    if (this.element.hidden) return;
    this.status.textContent = text;
    this.place();
  }

  private place() {
    const bounds = this.stage.getBoundingClientRect();
    const x = Math.max(4, Math.min(bounds.width - this.element.offsetWidth - 4, this.point.x - bounds.left));
    const y = Math.max(4, Math.min(bounds.height - this.element.offsetHeight - 4, this.point.y - bounds.top));
    this.element.style.left = `${x}px`;
    this.element.style.top = `${y}px`;
    this.onRegionsChanged();
  }

  close() {
    if (this.element.hidden) return;
    this.opened++;
    this.element.hidden = true;
    this.onRegionsChanged();
  }

  destroy() { this.element.remove(); }
}
