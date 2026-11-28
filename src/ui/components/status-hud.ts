/**
 * The Drive screen's status HUD: tiny icons across the top of the view, like the readout a car projects
 * on its windscreen. Display only. Tap it to spell each icon out. Follows the app theme.
 * Icons are updated in place (not rebuilt), so the speaker waveform keeps animating smoothly.
 */

import { buildHud, summarizeHud, type HudData, type HudItem } from '../../ai/hud-model';

const ICONS: Record<string, string> = {
  mode: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="M8 12h2m4 0h2"/>',
  battery: '<rect x="2.5" y="7" width="16" height="10" rx="2.5"/><path d="M21.5 10.5v3"/>',
  estop: '<path d="m8 2 8 0 6 6v8l-6 6H8l-6-6V8z"/><rect x="8.5" y="8.5" width="7" height="7" rx="1" fill="currentColor" stroke="none"/>',
  lamp: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/>',
  led: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.1V16h5v-.1c0-.8.4-1.6 1.1-2.1A6 6 0 0 0 12 3z"/>',
  volume: '<path d="m11 5-5 4H3v6h3l5 4z"/><path d="M15 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.6a8 8 0 0 1 0 10.8"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  lidar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12 18.4 5.6"/>',
  avoid: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 7.7 7.5 9 4.4-1.3 7.5-4.4 7.5-9V6z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  desk: '<rect x="4.5" y="11" width="15" height="9.5" rx="2.2"/><path d="M8 11V8.2a4 4 0 0 1 8 0V11"/>',
  voice: '<path d="M4 15.5V8.5l5 3.5zM12.5 8a5 5 0 0 1 0 8"/>',
  check: '<path d="M5 12.5 10 17.5 19.5 7"/>',
};
const SLASH_WHEN_OFF = new Set(['lidar', 'avoid', 'lamp', 'voice', 'volume', 'mic']);

const CSS = `
.pocket-hud{position:absolute;left:50%;transform:translateX(-50%);top:68px;z-index:5;display:flex;align-items:center;gap:9px;max-width:calc(100% - 24px);flex-wrap:wrap;justify-content:center;padding:4px 11px;border-radius:999px;background:color-mix(in srgb,var(--pocket-surface) 58%,transparent);border:1px solid color-mix(in srgb,var(--pocket-line) 70%,transparent);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);color:var(--pocket-ink);font-family:inherit;cursor:pointer;-webkit-user-select:none;user-select:none}
.pocket-hud.open{border-radius:16px;padding:8px 12px;gap:6px 14px}
.pocket-hud .hi{display:inline-flex;align-items:center;gap:3px;line-height:1}
.pocket-hud .hi svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.pocket-hud .hi b{font-size:10.5px;font-weight:700;letter-spacing:.02em}
.pocket-hud .hi .t{display:none;font-size:12px;font-weight:550}
.pocket-hud.open .hi .t{display:inline}
.pocket-hud .hi.off{opacity:.5}
.pocket-hud .hi.unknown{opacity:.3}
.pocket-hud .hi.warn,.pocket-hud .hi.warn svg,.pocket-hud .hi.warn b{color:var(--pocket-danger)}
.pocket-hud .hi .slash{display:none;stroke:var(--pocket-danger);stroke-width:2}
.pocket-hud .hi.off .slash{display:inline}
.pocket-hud .hi .fillbar{fill:currentColor;stroke:none}
.pocket-hud .hi .sw{width:7px;height:7px;border-radius:50%;border:1px solid color-mix(in srgb,var(--pocket-ink) 45%,transparent);flex-shrink:0}
.pocket-hud .hi.blink .sw{animation:hudblink 1s steps(2,jump-none) infinite}
.pocket-hud .hi.pulse svg{animation:hudpulse 1s ease-in-out infinite}
.pocket-hud .wave{display:inline-flex;align-items:center;gap:1.5px;height:15px}
.pocket-hud .wave i{display:block;width:2px;height:15px;border-radius:2px;background:currentColor;transform:scaleY(.18);transform-origin:center;opacity:.5}
.pocket-hud .hi.on .wave i{opacity:1;animation:hudwave .8s ease-in-out infinite}
.pocket-hud .hi.on .wave i:nth-child(2){animation-delay:-.15s}.pocket-hud .hi.on .wave i:nth-child(3){animation-delay:-.3s}.pocket-hud .hi.on .wave i:nth-child(4){animation-delay:-.45s}.pocket-hud .hi.on .wave i:nth-child(5){animation-delay:-.6s}
@keyframes hudwave{0%,100%{transform:scaleY(calc(.18 + .1*var(--lvl,.5)))}50%{transform:scaleY(calc(.35 + .65*var(--lvl,.5)))}}
@keyframes hudblink{50%{opacity:.15}}
@keyframes hudpulse{50%{opacity:.35}}
`;

interface Slot { el: HTMLElement; value: HTMLElement; text: HTMLElement; fill?: SVGRectElement; sw?: HTMLElement; wave?: HTMLElement }

export class StatusHud {
  readonly el = document.createElement('div');
  private timer: ReturnType<typeof setInterval>;
  private open = false;
  private slots = new Map<string, Slot>();
  private order = '';

  constructor(parent: HTMLElement, private readonly read: () => HudData) {
    if (!document.getElementById('pocket-hud-style')) { const st = document.createElement('style'); st.id = 'pocket-hud-style'; st.textContent = CSS; document.head.appendChild(st); }
    this.el.className = 'pocket-hud'; this.el.setAttribute('role', 'group'); this.el.setAttribute('aria-label', 'Status'); this.el.title = 'Tap to spell out each icon';
    this.el.addEventListener('click', () => { this.open = !this.open; this.el.classList.toggle('open', this.open); });
    parent.appendChild(this.el);
    this.draw(); this.timer = setInterval(() => this.draw(), 300);
  }

  private make(id: string): Slot {
    const el = document.createElement('span'); el.dataset.id = id;
    let art: string;
    if (id === 'wave') art = '<span class="wave"><i></i><i></i><i></i><i></i><i></i></span>';
    else art = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] ?? ''}${id === 'battery' ? '<rect class="fillbar" x="4.5" y="9" width="0" height="6" rx="1"/>' : ''}${SLASH_WHEN_OFF.has(id) ? '<path class="slash" d="M4 4 20 20"/>' : ''}</svg>`;
    el.innerHTML = art;
    const slot: Slot = { el, value: document.createElement('b'), text: document.createElement('span') };
    if (id === 'led') { slot.sw = document.createElement('i'); slot.sw.className = 'sw'; el.appendChild(slot.sw); }
    slot.text.className = 't'; el.append(slot.value, slot.text);
    slot.fill = el.querySelector('.fillbar') as SVGRectElement | undefined;
    slot.wave = el.querySelector('.wave') as HTMLElement | undefined;
    return slot;
  }

  private apply(it: HudItem, s: Slot): void {
    const blink = it.id === 'led' && it.state === 'on' && /blinking/.test(it.detail);
    s.el.className = `hi ${it.state}${blink ? ' blink' : ''}${it.id === 'mic' && it.state === 'on' ? ' pulse' : ''}`;
    s.el.title = it.detail;
    s.value.textContent = it.id === 'led' ? '' : it.value; s.value.hidden = !s.value.textContent;
    s.text.textContent = `${it.label}${it.id === 'led' && it.value ? `: ${it.value}` : ''}`;
    if (s.fill) s.fill.setAttribute('width', String((12 * Math.max(0, Math.min(100, parseInt(it.value, 10) || 0))) / 100));
    if (s.sw) { s.sw.style.background = it.swatch ?? 'transparent'; s.sw.hidden = !it.swatch; }
  }

  private draw(): void {
    if (!this.el.isConnected) return;
    const data = this.read();
    const items = buildHud(data);
    const order = items.map(i => i.id).join(',');
    for (const it of items) { let s = this.slots.get(it.id); if (!s) { s = this.make(it.id); this.slots.set(it.id, s); } this.apply(it, s); }
    if (order !== this.order) {                     // only touch the DOM order when icons appear or disappear
      for (const [id, s] of this.slots) if (!items.some(i => i.id === id)) { s.el.remove(); this.slots.delete(id); }
      this.el.replaceChildren(...items.map(i => this.slots.get(i.id)!.el)); this.order = order;
    }
    const w = this.slots.get('wave')?.wave; if (w) w.style.setProperty('--lvl', String(data.sound.level ?? 0.55));
    this.el.setAttribute('aria-label', `Status. ${summarizeHud(items)}`);
  }

  destroy(): void { clearInterval(this.timer); this.el.remove(); }
}
