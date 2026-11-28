/**
 * Auto-map on the Drive screen (simulator): the dog explores the room by itself while this draws the
 * map it builds. The simulator's planner keeps a safe distance from everything solid, stays inside the
 * area we give it, and stops by itself when nothing reachable is left or time runs out. Touching the
 * joystick, STOP or the Map button cancels it.
 */

import type { MapData, SimPort } from '../../ai/sim-adapter';

const DEFAULT_WIDTH = 176;
const css = (name: string, dflt: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || dflt;

export class SimMapper {
  readonly el = document.createElement('div');
  private canvas = document.createElement('canvas');
  private label = document.createElement('div');
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: MapData | null = null;
  private running = false;
  private dead = false;

  private readonly width: number;

  constructor(private readonly port: SimPort, private readonly onEnded: () => void, opts: { width?: number; inline?: boolean } = {}) {
    this.width = opts.width ?? DEFAULT_WIDTH;
    this.el.className = 'pocket-sim-map';
    this.el.style.cssText = opts.inline
      ? `position:relative;width:100%;max-width:${this.width}px;margin:0 auto;background:var(--pocket-surface);padding:0;color:var(--pocket-ink)`
      : `position:absolute;left:max(14px,env(safe-area-inset-left));top:74px;z-index:6;width:${this.width}px;background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:16px;box-shadow:var(--pocket-shadow);padding:8px;pointer-events:none;color:var(--pocket-ink)`;
    this.canvas.style.cssText = 'width:100%;display:block;border-radius:10px;background:var(--pocket-bg)';
    this.label.style.cssText = `font-size:${opts.inline ? 14 : 12}px;margin-top:6px;color:var(--pocket-muted);line-height:1.3`;
    this.label.textContent = opts.inline ? 'No map yet. Tap Start auto-map.' : 'Starting…';
    this.el.append(this.canvas, this.label);
  }

  get active(): boolean { return this.running; }

  /** Show the simulator's most recent map, if it has one. */
  async peek(): Promise<void> {
    const m = await this.port.automapMap();
    if (!m || this.dead || m.state === 'idle') return;
    this.draw(m); this.label.textContent = `Last map: ${Math.round(m.explored * 100)}% seen`;
  }

  /** Begin exploring inside `area` (x0,y0,x1,y1 metres). Returns false if the simulator refused. */
  async start(area: number[]): Promise<boolean> {
    const ok = await this.port.automapStart(area, 150);
    if (!ok || this.dead) { this.label.textContent = 'The simulator could not start mapping.'; return false; }
    this.running = true;
    this.timer = setInterval(() => void this.poll(), 400); void this.poll();
    return true;
  }

  /** Stop the dog and keep the map on screen. */
  stop(reason = 'Stopped'): void {
    if (this.running) { this.port.automapStop(); this.port.drive(0, 0); this.running = false; this.label.textContent = reason; }
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private async poll(): Promise<void> {
    if (this.dead) return;
    const m = await this.port.automapMap();
    if (!m || this.dead) return;
    this.last = m; this.draw(m);
    const pct = Math.round(m.explored * 100);
    if (m.state === 'running') this.label.textContent = `Mapping… ${pct}% seen`;
    else {
      const why: Record<string, string> = { done: 'Done', stopped: 'Stopped', timeout: 'Time limit reached', error: 'Problem' };
      this.label.textContent = `${why[m.state] ?? m.state}: ${pct}% seen${m.message ? ` · ${m.message}` : ''}`;
      this.running = false; if (this.timer) { clearInterval(this.timer); this.timer = null; }
      this.onEnded();
    }
  }

  private draw(m: MapData): void {
    const [h, w] = m.shape; const scale = this.width / w;
    this.canvas.width = w; this.canvas.height = h; this.canvas.style.aspectRatio = `${w} / ${h}`;
    const g = this.canvas.getContext('2d')!;
    const ink = css('--pocket-ink', '#152f38'), soft = css('--pocket-soft', '#e9eeeb'), bg = css('--pocket-bg', '#f5f6f2'), accent = css('--pocket-accent', '#1d4d53');
    const raw = Uint8Array.from(atob(m.cells), c => c.charCodeAt(0));
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const v = raw[r * w + c]; if (v === 0) continue;
      g.fillStyle = v === 2 ? ink : soft; g.fillRect(c, h - 1 - r, 1, 1);          // row 0 is the bottom of the room
    }
    const px = (x: number): number => (x - m.origin[0]) / m.resolution, py = (y: number): number => h - (y - m.origin[1]) / m.resolution;
    g.strokeStyle = accent; g.lineWidth = Math.max(1, 1.2 / scale); g.beginPath();
    m.trail.forEach(([x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y)))); g.stroke();
    if (m.goal) { g.fillStyle = '#e8a33d'; g.beginPath(); g.arc(px(m.goal[0]), py(m.goal[1]), 2.2 / scale * 1.4, 0, 7); g.fill(); }
    // the dog: a triangle pointing the way it faces
    const dx = px(m.pose[0]), dy = py(m.pose[1]), a = -m.pose[2], s = 5 / scale * 1.3;
    g.fillStyle = accent; g.beginPath();
    g.moveTo(dx + Math.cos(a) * s * 1.4, dy + Math.sin(a) * s * 1.4);
    g.lineTo(dx + Math.cos(a + 2.5) * s, dy + Math.sin(a + 2.5) * s); g.lineTo(dx + Math.cos(a - 2.5) * s, dy + Math.sin(a - 2.5) * s); g.fill();
  }

  destroy(): void {
    this.dead = true; this.stop('Closed'); this.el.remove();
  }
}
