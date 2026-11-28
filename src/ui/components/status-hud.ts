/**
 * The Drive screen's status HUD: one frosted strip across the top, like the readout a car projects on its
 * windscreen. Four groups (link, power and lights, sensors, audio, safety), each icon with its value or state
 * printed underneath so nothing needs a tap. Tap it to spell every icon out in plain words.
 * Display only. Icons are updated in place (not rebuilt), so the speaker waveform keeps animating.
 */

import { buildHud, summarizeHud, type HudData, type HudItem } from '../../ai/hud-model';

const ICONS: Record<string, string> = {
  battery: '<rect x="2.5" y="7" width="16" height="10" rx="2.5"/><path d="M21.5 10.5v3"/>',
  lamp: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/>',
  led: '',
  volume: '<path d="m11 5-5 4H3v6h3l5 4z"/><path d="M15 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.6a8 8 0 0 1 0 10.8"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  lidar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12 18.4 5.6"/>',
  avoid: '<path d="M12 3 4.5 6v5.5c0 4.6 3.1 7.7 7.5 9 4.4-1.3 7.5-4.4 7.5-9V6z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  desk: '<rect x="4.5" y="11" width="15" height="9.5" rx="2.2"/><path d="M8 11V8.2a4 4 0 0 1 8 0V11"/>',
  voice: '<path d="M4 15.5V8.5l5 3.5zM12.5 8a5 5 0 0 1 0 8"/>',
  check: '<path d="M5 12.5 10 17.5 19.5 7"/>',
};
const SLASH_WHEN_OFF = new Set(['lidar', 'avoid', 'lamp', 'voice', 'volume', 'mic']);
/** Which group an icon belongs to; a thin divider is drawn between groups. */
const GROUP: Record<string, number> = { mode: 0, estop: 0, battery: 1, lamp: 1, led: 1, volume: 1, lidar: 2, avoid: 2, mic: 3, wave: 3, desk: 4, voice: 4, check: 4 };

/** The caption printed under each icon. */
function caption(it: HudItem): string {
  const v = it.value;
  switch (it.id) {
    case 'mode': return it.state === 'warn' ? 'Offline' : 'Linked';
    case 'estop': return 'Engaged';
    case 'battery': return v || '--';
    case 'lamp': return v ? `Lamp ${v}` : 'Lamp';
    case 'led': return it.state === 'on' ? (v ? v[0].toUpperCase() + v.slice(1) : 'LED') : 'LED';
    case 'volume': return it.state === 'off' && it.detail.includes('muted') ? 'Muted' : v ? `Vol ${v}` : 'Volume';
    case 'lidar': return 'Lidar';
    case 'avoid': return 'Avoid';
    case 'mic': return it.state === 'off' ? 'Mic' : v === 'DOG MIC' ? 'Dog mic' : v === 'TALKING' ? 'Talking' : 'Listening';
    case 'wave': return 'Sound';
    case 'desk': return it.state === 'warn' ? 'Desk off' : 'Desk';
    case 'voice': return v === 'LISTENING' ? 'Listening' : 'Voice';
    case 'check': return it.state === 'warn' ? 'Open' : 'Checked';
    default: return it.label;
  }
}

const CSS = `
.pocket-hud{position:absolute;left:50%;transform:translateX(-50%);top:10px;z-index:5;display:flex;flex-direction:column;align-items:stretch;max-width:calc(100% - 330px);border-radius:18px;background:rgba(14,30,35,.64);border:1px solid rgba(255,255,255,.13);box-shadow:0 10px 28px -12px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.14);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#eaf4f0;font-family:inherit;cursor:pointer;-webkit-user-select:none;user-select:none}
.pocket-hud .hs{display:flex;align-items:stretch;height:52px;padding:0 6px;overflow-x:auto;scrollbar-width:none}
.pocket-hud .hs::-webkit-scrollbar{display:none}
.pocket-hud .hg{display:flex;align-items:center;gap:2px;padding:0 4px}
.pocket-hud .hsep{flex:0 0 1px;margin:9px 2px;background:rgba(255,255,255,.14)}
.pocket-hud .hi{flex:0 0 auto;width:46px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;color:#bfe6d4}
.pocket-hud .hi.off{color:rgba(234,244,240,.38)}
.pocket-hud .hi.unknown{color:rgba(234,244,240,.25)}
.pocket-hud .hi.warn{color:#ffb454}
.pocket-hud .hi.bad{color:#ff7a6b}
.pocket-hud .hi svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
.pocket-hud .hi .cap{font-weight:600;font-size:9px;line-height:1;font-family:inherit;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
.pocket-hud .hi.wide{width:auto;min-width:56px;padding:0 6px}
.pocket-hud .hi .lk{display:flex;align-items:center;gap:6px;font-weight:700;font-size:12px;line-height:1;letter-spacing:.08em}
.pocket-hud .hi .lk i{width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 24%,transparent)}
.pocket-hud .slash{display:none;stroke:#ff8a7a;stroke-width:2}
.pocket-hud .hi.off .slash{display:inline}
.pocket-hud .fillbar{fill:currentColor;stroke:none}
.pocket-hud .sw{display:block;width:14px;height:14px;border-radius:50%;margin:2px 0;border:1px solid rgba(255,255,255,.35)}
.pocket-hud .hi.blink .sw{animation:hudblink 1s steps(2,jump-none) infinite}
.pocket-hud .hi.pulse svg{animation:hudpulse 1s ease-in-out infinite}
.pocket-hud .wave{display:flex;align-items:center;gap:2px;height:18px}
.pocket-hud .wave i{display:block;width:2.5px;height:18px;border-radius:2px;background:currentColor;transform:scaleY(.18);transform-origin:center}
.pocket-hud .hi.on .wave i{animation:hudwave .8s ease-in-out infinite}
.pocket-hud .hi.on .wave i:nth-child(2){animation-delay:-.15s}.pocket-hud .hi.on .wave i:nth-child(3){animation-delay:-.3s}.pocket-hud .hi.on .wave i:nth-child(4){animation-delay:-.45s}.pocket-hud .hi.on .wave i:nth-child(5){animation-delay:-.6s}
.pocket-hud .hd{display:none;padding:8px 14px 11px;border-top:1px solid rgba(255,255,255,.12);font-weight:500;font-size:12.5px;line-height:1.65;font-family:inherit;color:#eaf4f0}
.pocket-hud.open .hd{display:block}
.pocket-hud .hd b{font-weight:700;color:#ffb454}
@keyframes hudwave{0%,100%{transform:scaleY(calc(.18 + .1*var(--lvl,.5)))}50%{transform:scaleY(calc(.35 + .65*var(--lvl,.5)))}}
@keyframes hudblink{50%{opacity:.15}}
@keyframes hudpulse{50%{opacity:.35}}
.pocket-hud .row{display:flex;align-items:stretch}
.pocket-hud .hx{flex:0 0 auto;width:30px;border:0;background:transparent;color:rgba(234,244,240,.6);display:flex;align-items:center;justify-content:center;cursor:pointer;border-left:1px solid rgba(255,255,255,.12);border-radius:0 18px 18px 0;position:relative}
.pocket-hud .hx svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;transition:transform .2s}
.pocket-hud .hx .dot{display:none;position:absolute;right:5px;top:6px;width:8px;height:8px;border-radius:50%;background:#ffb454;box-shadow:0 0 0 2px rgba(14,30,35,.8)}
.pocket-hud.collapsed .hs,.pocket-hud.collapsed .hd{display:none!important}
.pocket-hud.collapsed .hx{border-left:0;border-radius:18px;width:38px;height:38px}
.pocket-hud.collapsed .hx svg{transform:rotate(180deg)}
.pocket-hud.collapsed.attn .hx .dot{display:block}
@media (max-width:700px){.pocket-hud{max-width:calc(100% - 20px);top:64px}}
`;

interface Slot { el: HTMLElement; cap: HTMLElement; fill?: SVGRectElement; sw?: HTMLElement; wave?: HTMLElement }

export class StatusHud {
  readonly el = document.createElement('div');
  private strip = document.createElement('div');
  private detail = document.createElement('div');
  private timer: ReturnType<typeof setInterval>;
  private open = false;
  private collapsed = false;
  private hx = document.createElement('button');
  private slots = new Map<string, Slot>();
  private order = '';

  constructor(parent: HTMLElement, private readonly read: () => HudData) {
    if (!document.getElementById('pocket-hud-style')) { const st = document.createElement('style'); st.id = 'pocket-hud-style'; st.textContent = CSS; document.head.appendChild(st); }
    this.el.className = 'pocket-hud'; this.el.setAttribute('role', 'group'); this.el.setAttribute('aria-label', 'Status'); this.el.title = 'Tap to spell out each icon';
    this.strip.className = 'hs'; this.detail.className = 'hd';
    try { this.collapsed = localStorage.getItem('go2_hud_hidden_v1') === '1'; } catch { /* ignore */ }
    this.hx.type = 'button'; this.hx.className = 'hx';
    const paintHx = (): void => { this.el.classList.toggle('collapsed', this.collapsed); this.hx.setAttribute('aria-label', this.collapsed ? 'Show status icons' : 'Hide status icons'); this.hx.title = this.collapsed ? 'Show status icons' : 'Hide status icons'; };
    this.hx.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg><span class="dot"></span>';
    this.hx.addEventListener('click', e => { e.stopPropagation(); this.collapsed = !this.collapsed; try { localStorage.setItem('go2_hud_hidden_v1', this.collapsed ? '1' : '0'); } catch { /* ignore */ } paintHx(); });
    const row = document.createElement('div'); row.className = 'row'; row.append(this.strip, this.hx);
    this.el.append(row, this.detail); paintHx();
    this.el.addEventListener('click', () => { if (this.collapsed) return; this.open = !this.open; this.el.classList.toggle('open', this.open); });
    parent.appendChild(this.el);
    this.draw(); this.timer = setInterval(() => this.draw(), 300);
  }

  private make(id: string): Slot {
    const el = document.createElement('div'); el.dataset.id = id;
    const cap = document.createElement('span'); cap.className = 'cap';
    const slot: Slot = { el, cap };
    if (id === 'wave') { el.innerHTML = '<span class="wave"><i></i><i></i><i></i><i></i><i></i></span>'; slot.wave = el.firstElementChild as HTMLElement; }
    else if (id === 'led') { slot.sw = document.createElement('i'); slot.sw.className = 'sw'; el.appendChild(slot.sw); }
    else if (id === 'mode' || id === 'estop') { el.innerHTML = '<span class="lk"><i></i><span class="lt"></span></span>'; }
    else el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] ?? ''}${id === 'battery' ? '<rect class="fillbar" x="4.5" y="9" width="0" height="6" rx="1"/>' : ''}${SLASH_WHEN_OFF.has(id) ? '<path class="slash" d="M4 4 20 20"/>' : ''}</svg>`;
    el.appendChild(cap);
    slot.fill = el.querySelector('.fillbar') as SVGRectElement | undefined;
    return slot;
  }

  private apply(it: HudItem, s: Slot): void {
    const blink = it.id === 'led' && it.state === 'on' && /blinking/.test(it.detail);
    const tone = it.state === 'warn' && it.id === 'estop' ? 'bad' : it.state;
    s.el.className = `hi ${tone}${blink ? ' blink' : ''}${it.id === 'mic' && it.state === 'on' ? ' pulse' : ''}${it.id === 'mode' || it.id === 'estop' ? ' wide' : ''}`;
    s.el.title = it.detail;
    s.cap.textContent = caption(it);
    const lt = s.el.querySelector('.lt'); if (lt) lt.textContent = it.id === 'estop' ? 'E-STOP' : it.value;
    if (s.fill) s.fill.setAttribute('width', String((12 * Math.max(0, Math.min(100, parseInt(it.value, 10) || 0))) / 100));
    if (s.sw) { s.sw.style.background = it.swatch ?? 'transparent'; s.sw.style.boxShadow = it.swatch ? `0 0 10px ${it.swatch}b3` : 'none'; }
  }

  private draw(): void {
    if (!this.el.isConnected) return;
    const data = this.read();
    const items = buildHud(data);
    const order = items.map(i => i.id).join(',');
    for (const it of items) { let s = this.slots.get(it.id); if (!s) { s = this.make(it.id); this.slots.set(it.id, s); } this.apply(it, s); }
    if (order !== this.order) {                     // only touch the DOM when icons appear or disappear
      for (const [id, s] of this.slots) if (!items.some(i => i.id === id)) { s.el.remove(); this.slots.delete(id); }
      const groups: HTMLElement[] = []; let last = -1; let cur: HTMLElement | null = null;
      for (const it of items) {
        const g = GROUP[it.id] ?? 9;
        if (g !== last) { if (cur) { const sep = document.createElement('div'); sep.className = 'hsep'; groups.push(sep); } cur = document.createElement('div'); cur.className = 'hg'; groups.push(cur); last = g; }
        cur!.appendChild(this.slots.get(it.id)!.el);
      }
      this.strip.replaceChildren(...groups); this.order = order;
    }
    const w = this.slots.get('wave')?.wave; if (w) w.style.setProperty('--lvl', String(data.sound.level ?? 0.55));
    if (this.open) this.detail.innerHTML = items.map(i => (i.state === 'warn' ? `<b>${esc(i.detail)}</b>` : esc(i.detail))).join(' &nbsp;·&nbsp; ');
    this.el.classList.toggle('attn', items.some(i => i.state === 'warn'));
    this.el.setAttribute('aria-label', `Status. ${summarizeHud(items)}`);
  }

  destroy(): void { clearInterval(this.timer); this.el.remove(); }
}

function esc(t: string): string { return t.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string)); }
