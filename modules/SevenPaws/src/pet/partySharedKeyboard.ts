import { getKeyboardLayout, type KeyboardLayoutId } from '../../vendor/kurocat/src/keyboardLayout';

export type PartyKeyboardSide = 'left' | 'right';

const palettes = {
  normal: ['#f7eddc', '#ac9883'],
  mod: ['#d7c2b7', '#967d71'],
  orange: ['#efab79', '#aa694f'],
} as const;

export class PartySharedKeyboard {
  private readonly root = document.createElement('div');
  private readonly keys: Record<PartyKeyboardSide, HTMLElement[]> = { left: [], right: [] };
  private readonly animations = new Map<HTMLElement, Animation>();

  constructor(private readonly stage: HTMLElement, layout: KeyboardLayoutId) {
    const { totalUnits, totalRows, keys } = getKeyboardLayout(layout);
    this.root.className = 'visit-party-shared-keyboard';
    this.root.setAttribute('aria-hidden', 'true');
    this.root.style.cssText = 'position:absolute;z-index:0;transform:translate(-50%,-50%);pointer-events:none;' +
      'box-sizing:border-box;border:2px solid #b5a08e;border-radius:8px;background:#d5bda8;' +
      'box-shadow:0 3px 0 #907864,0 6px 10px #35251645';
    for (const key of keys) {
      const cap = document.createElement('span');
      const [color, lower] = palettes[key.accent ?? 'normal'];
      // KuroCat presents the keyboard from the cat's perspective.
      const x = 1 - (key.uStart + key.uWidth) / totalUnits;
      const y = 1 - ((key.rowY ?? key.row) + (key.rowSpan ?? 1)) / totalRows;
      const width = key.uWidth / totalUnits;
      const height = (key.rowSpan ?? 1) / totalRows;
      cap.style.cssText = `position:absolute;left:${x * 100}%;top:${y * 100}%;` +
        `width:${width * 100}%;height:${height * 100}%;border:1px solid #b5a08e;` +
        `box-sizing:border-box;border-radius:4px;background:${color};box-shadow:inset 0 -2px ${lower}`;
      this.root.append(cap);
      if (/^[A-Z]$/.test(key.label)) this.keys[x + width / 2 < .5 ? 'left' : 'right'].push(cap);
    }
    stage.append(this.root);
  }

  place(centerX: number, ownerBounds: DOMRect) {
    const stage = this.stage.getBoundingClientRect();
    const width = Math.min(stage.width * .65, ownerBounds.width * 1.35);
    this.root.style.left = `${centerX - stage.left}px`;
    this.root.style.top = `${ownerBounds.top + ownerBounds.height / 2 - stage.top}px`;
    this.root.style.width = `${width}px`;
    this.root.style.height = `${Math.max(18, ownerBounds.height * .93)}px`;
  }

  press(side: PartyKeyboardSide) {
    const candidates = this.keys[side];
    const key = candidates[Math.floor(Math.random() * candidates.length)];
    if (!key || !this.root.isConnected) return null;
    this.animations.get(key)?.cancel();
    const bounds = key.getBoundingClientRect();
    const animation = key.animate([
      { transform: 'translateY(2px)', backgroundColor: '#f4c477', boxShadow: 'none', offset: 0 },
      { transform: 'translateY(2px)', backgroundColor: '#f4c477', boxShadow: 'none', offset: .6 },
      { transform: 'translateY(0)', offset: 1 },
    ], 180);
    this.animations.set(key, animation);
    animation.onfinish = () => { if (this.animations.get(key) === animation) this.animations.delete(key); };
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 + 2 };
  }

  destroy() {
    this.animations.forEach(animation => animation.cancel());
    this.animations.clear();
    this.root.remove();
  }
}
