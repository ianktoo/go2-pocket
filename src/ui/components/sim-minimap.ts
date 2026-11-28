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
    // High resolution: the occupancy grid is painted once at its own resolution, then scaled up smoothly onto a
    // canvas sized for this screen's pixel density, so walls stay crisp and free space has soft edges.
    const [h, w] = m.shape; const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cw = Math.round(this.width * dpr), ch = Math.round(cw * h / w), k = cw / w;   // k: canvas px per grid cell
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    this.canvas.style.aspectRatio = `${w} / ${h}`;
    const g = this.canvas.getContext('2d')!;
    const ink = css('--pocket-ink', '#152f38'), soft = css('--pocket-soft', '#e9eeeb'), bg = css('--pocket-bg', '#f5f6f2'), accent = css('--pocket-accent', '#1d4d53'), line = css('--pocket-line', '#c9d3cf');
    const raw = Uint8Array.from(atob(m.cells), c => c.charCodeAt(0));
    const grid = document.createElement('canvas'); grid.width = w; grid.height = h;
    const gg = grid.getContext('2d')!, img = gg.createImageData(w, h);
    const rgb = (hex: string): number[] => { const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    const free = rgb(soft), wall = rgb(ink), none = rgb(bg);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const v = raw[r * w + c], o = ((h - 1 - r) * w + c) * 4;          // row 0 is the bottom of the room
      const col = v === 2 ? wall : v === 1 ? free : none;
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
    }
    gg.putImageData(img, 0, 0);
    g.fillStyle = bg; g.fillRect(0, 0, cw, ch);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(grid, 0, 0, cw, ch);
    const cellsPerM = 1 / m.resolution;
    // metre grid, so distances can be read off the map
    g.strokeStyle = line; g.globalAlpha = 0.5; g.lineWidth = Math.max(1, dpr * 0.6); g.beginPath();
    for (let x = Math.ceil(m.origin[0]); (x - m.origin[0]) * cellsPerM < w; x++) { const X = (x - m.origin[0]) * cellsPerM * k; g.moveTo(X, 0); g.lineTo(X, ch); }
    for (let y = Math.ceil(m.origin[1]); (y - m.origin[1]) * cellsPerM < h; y++) { const Y = ch - (y - m.origin[1]) * cellsPerM * k; g.moveTo(0, Y); g.lineTo(cw, Y); }
    g.stroke(); g.globalAlpha = 1;
    const px = (x: number): number => (x - m.origin[0]) * cellsPerM * k, py = (y: number): number => ch - (y - m.origin[1]) * cellsPerM * k;
    // the path walked, fading from old to new
    const n = m.trail.length;
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = accent; g.lineWidth = Math.max(1.5, dpr * 1.6);
    for (let i = 1; i < n; i += 1) { g.globalAlpha = 0.25 + 0.75 * (i / n); g.beginPath(); g.moveTo(px(m.trail[i - 1][0]), py(m.trail[i - 1][1])); g.lineTo(px(m.trail[i][0]), py(m.trail[i][1])); g.stroke(); }
    g.globalAlpha = 1;
    if (m.goal) { g.fillStyle = '#e8a33d'; g.beginPath(); g.arc(px(m.goal[0]), py(m.goal[1]), 3.2 * dpr, 0, 7); g.fill(); }
    // the dog: a triangle pointing the way it faces, with a soft halo
    const dx = px(m.pose[0]), dy = py(m.pose[1]), a = -m.pose[2], s = 6 * dpr;
    g.fillStyle = accent; g.globalAlpha = 0.18; g.beginPath(); g.arc(dx, dy, s * 1.9, 0, 7); g.fill(); g.globalAlpha = 1;
    g.beginPath(); g.moveTo(dx + Math.cos(a) * s * 1.5, dy + Math.sin(a) * s * 1.5);
    g.lineTo(dx + Math.cos(a + 2.5) * s, dy + Math.sin(a + 2.5) * s); g.lineTo(dx + Math.cos(a - 2.5) * s, dy + Math.sin(a - 2.5) * s); g.closePath(); g.fill();
    // scale bar (1 m) and north arrow (+x is "forward" at start)
    const bar = cellsPerM * k, bx = 10 * dpr, by = ch - 10 * dpr;
    g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 2 * dpr; g.beginPath(); g.moveTo(bx, by); g.lineTo(bx + bar, by); g.moveTo(bx, by - 3 * dpr); g.lineTo(bx, by + 3 * dpr); g.moveTo(bx + bar, by - 3 * dpr); g.lineTo(bx + bar, by + 3 * dpr); g.stroke();
    g.font = `${600} ${10 * dpr}px system-ui, sans-serif`; g.textBaseline = 'bottom'; g.fillText('1 m', bx + bar + 5 * dpr, by + 4 * dpr);
    g.textAlign = 'right'; g.fillText(`${Math.round(m.resolution * 100)} cm cells`, cw - 8 * dpr, ch - 6 * dpr); g.textAlign = 'left';
  }

  destroy(): void {
    this.dead = true; this.stop('Closed'); this.el.remove();
  }
}
