/**
 * The Sim workspace: the simulator's 3D world (SimStage) with joysticks over it and a side rail with
 * Drive / Ask / Routines. Landscape: world left, rail right. Portrait: world on top, rail below.
 * Chrome follows the app theme (CSS variables); the 3D world uses the simulator's own colours.
 */

import { Joystick } from './joystick';
import { SimStage, type CamMode } from './sim-stage';
import type { SimPort } from '../../ai/sim-adapter';

export type HostEvent =
  | { t: 'log'; kind: 'you' | 'go' | 'sys'; text: string }
  | { t: 'plan'; steps: Array<{ text: string; status: string }>; canRun: boolean }
  | { t: 'busy'; busy: boolean }
  | { t: 'voice'; state: string }
  | { t: 'desk'; on: boolean };

/** What the workspace needs from the AI controller. */
export interface SimHost {
  routines: Array<{ id: string; name: string; blurb: string }>;
  routineBlocked(id: string): boolean;
  desk(): boolean; setDesk(on: boolean): void;
  ask(text: string): void; routine(id: string): void;
  mic(): void; wake(on: boolean): void;
  runPending(): void; cancelPlan(): void;
  subscribe(fn: (e: HostEvent) => void): () => void;
}

export interface SimViewOptions {
  port: SimPort;
  host: SimHost;
  onClose(): void;
  onGoto(x: number, y: number): void;
  onManual(): void;
  onStop(): void;
  onReset(): void;
  onPosture(kind: 'stand' | 'sit'): void;
}

const STYLE = `
.go2sim{position:fixed;inset:0;z-index:12050;background:var(--pocket-bg);color:var(--pocket-ink);display:grid;grid-template-columns:minmax(0,1fr) 340px;touch-action:none}
.go2sim *{box-sizing:border-box}
.go2sim-stage{position:relative;overflow:hidden;min-height:0}
.go2sim-top{position:absolute;left:0;right:0;top:0;display:flex;gap:8px;align-items:center;padding:calc(env(safe-area-inset-top,0px) + 8px) 10px 0;pointer-events:none}
.go2sim-top>*{pointer-events:auto}
.go2sim-top .t{flex:1;pointer-events:none;font-weight:650;font-size:15px;text-shadow:0 1px 3px var(--pocket-bg);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.go2sim button{min-height:42px;padding:7px 13px;border-radius:13px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);font:600 14px inherit;cursor:pointer;box-shadow:var(--pocket-shadow)}
.go2sim button.on{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.go2sim button:disabled{opacity:.45;cursor:default}
.go2sim button.stop{background:var(--pocket-danger);color:var(--pocket-danger-soft);border-color:var(--pocket-danger);font-weight:800;letter-spacing:.06em;min-width:92px;min-height:46px}
.go2sim-info{position:absolute;left:10px;top:calc(env(safe-area-inset-top,0px) + 58px);font-size:12px;color:var(--pocket-muted);background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:10px;padding:3px 9px;pointer-events:none;opacity:.92}
.go2sim-js{position:absolute;bottom:calc(env(safe-area-inset-bottom,0px) + 14px)}
.go2sim-js.l{left:max(12px,env(safe-area-inset-left))}.go2sim-js.r{right:12px}
.go2sim-hint{position:absolute;left:50%;transform:translateX(-50%);bottom:10px;font-size:12px;color:var(--pocket-muted);background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:999px;padding:4px 12px;pointer-events:none;white-space:nowrap;opacity:.9}
.go2sim-rail{display:flex;flex-direction:column;min-height:0;background:var(--pocket-surface);border-left:1px solid var(--pocket-line)}
.go2sim-tabs{display:flex;gap:6px;padding:calc(env(safe-area-inset-top,0px) + 8px) 10px 8px}
.go2sim-tabs button{flex:1;box-shadow:none;background:var(--pocket-soft)}
.go2sim-pane{flex:1;min-height:0;overflow:auto;padding:4px 12px 14px;display:none}
.go2sim-pane.on{display:block}
.go2sim-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0}
.go2sim-sec{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--pocket-muted);margin:12px 0 4px}
.go2sim-chip{display:inline-block;font-size:12px;padding:3px 10px;border-radius:999px;background:var(--pocket-soft);color:var(--pocket-muted);margin:2px 4px 2px 0}
.go2sim-chip.cur{background:var(--pocket-accent);color:var(--pocket-on-accent)}
.go2sim input[type=text]{width:100%;font-size:16px;padding:10px 12px;border-radius:13px;border:1px solid var(--pocket-line);background:var(--pocket-bg);color:var(--pocket-ink)}
.go2sim input[type=checkbox]{width:20px;height:20px;accent-color:var(--pocket-accent)}
.go2sim .row{display:flex;gap:8px;align-items:center;margin:8px 0;flex-wrap:wrap}
.go2sim .plan{background:var(--pocket-soft);border:1px solid var(--pocket-line);border-radius:14px;padding:8px 12px;margin:8px 0}
.go2sim .plan div{padding:2px 0;font-size:14px}
.go2sim .log{font-size:13px;background:var(--pocket-soft);border-radius:12px;padding:8px 10px;max-height:150px;overflow:auto}
.go2sim .log .go{color:var(--pocket-accent);font-weight:600}.go2sim .log .sys{color:var(--pocket-muted)}
.go2sim .rt{width:100%;text-align:left;margin:4px 0}.go2sim .rt small{display:block;font-weight:400;color:var(--pocket-muted)}
@media (orientation:portrait){
  .go2sim{grid-template-columns:1fr;grid-template-rows:minmax(0,52%) minmax(0,1fr)}
  .go2sim-rail{border-left:0;border-top:1px solid var(--pocket-line)}
  .go2sim-tabs{padding-top:8px}
}
`;

export class SimView {
  private root = document.createElement('div');
  private stageEl = document.createElement('div');
  private stage: SimStage;
  private info = document.createElement('div');
  private title = document.createElement('div');
  private camBtns: Record<CamMode, HTMLButtonElement> = {} as Record<CamMode, HTMLButtonElement>;
  private lidarBtn!: HTMLButtonElement;
  private sticks = { f: 0, t: 0 };
  private joysticks: Joystick[] = [];
  private unsub: () => void;
  private panes: Record<string, HTMLElement> = {};
  private tabBtns: Record<string, HTMLButtonElement> = {};
  private worldNames: string[] = [];
  private worldName = '';
  private rail = { plan: document.createElement('div'), log: document.createElement('div'), desk: document.createElement('input'),
    input: document.createElement('input'), mic: document.createElement('button'), send: document.createElement('button'),
    routines: [] as HTMLButtonElement[], busy: false, worldInfo: document.createElement('div') };

  constructor(private readonly o: SimViewOptions) {
    if (!document.getElementById('go2sim-style')) {
      const st = document.createElement('style'); st.id = 'go2sim-style'; st.textContent = STYLE; document.head.appendChild(st);
    }
    this.root.className = 'go2sim'; this.root.setAttribute('role', 'dialog'); this.root.setAttribute('aria-label', 'Simulator workspace');
    this.stageEl.className = 'go2sim-stage';
    this.stage = new SimStage(this.stageEl, {
      port: o.port, onTap: (x, y) => o.onGoto(x, y), onInfo: t => { this.info.textContent = t; },
      onWorld: (name, all) => { this.worldName = name; this.worldNames = all; this.title.textContent = `Simulator · ${name}`; this.paintWorldInfo(); },
      onCamMode: m => { for (const k of Object.keys(this.camBtns) as CamMode[]) this.camBtns[k].classList.toggle('on', k === m); },
    });
    this.buildStageUi();
    const rail = this.buildRail();
    this.root.append(this.stageEl, rail);
    document.body.appendChild(this.root);
    this.unsub = o.host.subscribe(e => this.onHost(e));
  }

  private paintWorldInfo(): void {
    const box = this.rail.worldInfo; box.innerHTML = '';
    for (const n of this.worldNames) {
      const c = document.createElement('span'); c.className = 'go2sim-chip' + (this.worldName.toLowerCase().includes(n) ? ' cur' : ''); c.textContent = n; box.appendChild(c);
    }
    const change = this.btn('Change scene', () => {
      void import('./sim-world-picker').then(m => m.pickWorld(this.o.port)).then(name => { if (name) { this.stage.clearTrail(); void this.stage.reloadWorld(); } });
    });
    change.style.marginTop = '8px'; box.appendChild(change);
  }

  private btn(text: string, on: () => void, cls = ''): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (cls) b.className = cls; b.addEventListener('click', on); return b;
  }

  private buildStageUi(): void {
    const top = document.createElement('div'); top.className = 'go2sim-top';
    this.title.className = 't'; this.title.textContent = 'Simulator';
    const stop = this.btn('STOP', () => { this.setSticks(0, 0); this.o.onStop(); }, 'stop'); stop.setAttribute('aria-label', 'Stop');
    top.append(this.btn('‹ Back', () => this.o.onClose()), this.title, stop);
    this.info.className = 'go2sim-info'; this.info.textContent = 'waiting for simulator…';
    const hint = document.createElement('div'); hint.className = 'go2sim-hint';
    hint.textContent = 'drag: orbit · 2 fingers: pan · pinch: zoom · tap floor: go there';
    const mk = (cls: string, onChange: (x: number, y: number) => void): void => {
      const w = document.createElement('div'); w.className = `go2sim-js ${cls}`; this.stageEl.appendChild(w);
      this.joysticks.push(new Joystick(w, out => { if (out.x !== 0 || out.y !== 0) this.o.onManual(); onChange(out.x, out.y); }, () => onChange(0, 0)));
    };
    this.stageEl.append(top, this.info, hint);
    mk('l', (_x, y) => this.setSticks(y, this.sticks.t));
    mk('r', x => this.setSticks(this.sticks.f, x));
  }

  private buildRail(): HTMLElement {
    const rail = document.createElement('aside'); rail.className = 'go2sim-rail';
    const tabs = document.createElement('div'); tabs.className = 'go2sim-tabs';
    const pane = (id: string, label: string): HTMLElement => {
      const p = document.createElement('div'); p.className = 'go2sim-pane'; this.panes[id] = p;
      const b = this.btn(label, () => this.showTab(id)); this.tabBtns[id] = b; tabs.appendChild(b); return p;
    };
    const drive = pane('drive', 'Drive'), ask = pane('ask', 'Ask'), rts = pane('routines', 'Routines');
    const sec = (t: string): HTMLElement => { const d = document.createElement('div'); d.className = 'go2sim-sec'; d.textContent = t; return d; };
    const posture = document.createElement('div'); posture.className = 'go2sim-grid';
    posture.append(this.btn('Stand', () => this.o.onPosture('stand')), this.btn('Sit', () => this.o.onPosture('sit')),
      this.btn('Reset', () => { this.stage.clearTrail(); this.o.onReset(); }));
    const cams = document.createElement('div'); cams.className = 'go2sim-grid';
    (['chase', 'top', 'free'] as CamMode[]).forEach(m => { this.camBtns[m] = this.btn(m[0].toUpperCase() + m.slice(1), () => this.stage.setCam(m)); cams.appendChild(this.camBtns[m]); });
    this.lidarBtn = this.btn('Lidar', () => this.lidarBtn.classList.toggle('on', this.stage.setLidar(!this.stage.lidarOn)));
    const lidarRow = document.createElement('div'); lidarRow.className = 'go2sim-grid'; lidarRow.appendChild(this.lidarBtn);
    drive.append(sec('Dog'), posture, sec('Camera'), cams, sec('Sensors'), lidarRow, sec('World'), this.rail.worldInfo);

    this.rail.desk.type = 'checkbox'; this.rail.desk.checked = this.o.host.desk(); this.rail.desk.id = 'go2sim-desk';
    this.rail.desk.addEventListener('change', () => this.o.host.setDesk(this.rail.desk.checked));
    const dl = document.createElement('label'); dl.htmlFor = 'go2sim-desk'; dl.textContent = 'Desk mode: stay in place'; dl.style.fontSize = '14px';
    const deskRow = document.createElement('div'); deskRow.className = 'row'; deskRow.append(this.rail.desk, dl);
    this.rail.input.type = 'text'; this.rail.input.placeholder = 'e.g. walk forward then sit'; this.rail.input.maxLength = 300;
    this.rail.input.addEventListener('keydown', e => { if (e.key === 'Enter') this.send(); });
    this.rail.send.type = 'button'; this.rail.send.textContent = 'Send'; this.rail.send.className = 'on'; this.rail.send.addEventListener('click', () => this.send());
    this.rail.mic.type = 'button'; this.rail.mic.textContent = 'Talk'; this.rail.mic.addEventListener('click', () => this.o.host.mic());
    const wake = document.createElement('input'); wake.type = 'checkbox'; wake.id = 'go2sim-wake'; wake.addEventListener('change', () => this.o.host.wake(wake.checked));
    const wl = document.createElement('label'); wl.htmlFor = 'go2sim-wake'; wl.textContent = 'Wake word (quiet rooms)'; wl.style.fontSize = '14px';
    const inRow = document.createElement('div'); inRow.className = 'row'; this.rail.input.style.flex = '1'; this.rail.input.style.width = 'auto'; inRow.append(this.rail.input, this.rail.send);
    const vRow = document.createElement('div'); vRow.className = 'row'; vRow.append(this.rail.mic, wake, wl);
    this.rail.plan.className = 'plan'; this.rail.plan.style.display = 'none'; this.rail.log.className = 'log';
    ask.append(deskRow, inRow, vRow, this.rail.plan, this.rail.log);

    for (const r of this.o.host.routines) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'rt'; b.dataset.id = r.id;
      b.innerHTML = '<span></span><small></small>'; (b.firstChild as HTMLElement).textContent = r.name; (b.querySelector('small') as HTMLElement).textContent = r.blurb;
      b.addEventListener('click', () => { this.o.host.routine(r.id); this.showTab('ask'); });
      this.rail.routines.push(b); rts.appendChild(b);
    }
    this.refreshRoutines();
    rail.append(tabs, drive, ask, rts);
    this.showTab('drive'); this.camBtns.chase.classList.add('on');
    return rail;
  }

  private showTab(id: string): void {
    for (const k of Object.keys(this.panes)) { this.panes[k].classList.toggle('on', k === id); this.tabBtns[k].classList.toggle('on', k === id); }
  }
  private send(): void {
    const t = this.rail.input.value.trim(); if (!t || this.rail.busy) return;
    this.rail.input.value = ''; this.showTab('ask'); this.o.host.ask(t);
  }
  private refreshRoutines(): void {
    for (const b of this.rail.routines) b.disabled = this.rail.busy || this.o.host.routineBlocked(b.dataset.id ?? '');
  }

  private onHost(e: HostEvent): void {
    switch (e.t) {
      case 'log': {
        const d = document.createElement('div'); d.className = e.kind; d.textContent = (e.kind === 'you' ? 'You: ' : e.kind === 'go' ? 'Go: ' : '') + e.text;
        this.rail.log.appendChild(d); while (this.rail.log.childElementCount > 30) this.rail.log.firstElementChild?.remove();
        this.rail.log.scrollTop = this.rail.log.scrollHeight; break;
      }
      case 'plan': {
        const p = this.rail.plan; p.innerHTML = ''; p.style.display = e.steps.length ? 'block' : 'none';
        const icon: Record<string, string> = { pending: '○', running: '▶', done: '✓', failed: '✕', stopped: '■' };
        for (const s of e.steps) { const d = document.createElement('div'); d.textContent = `${icon[s.status] ?? '○'} ${s.text}`; p.appendChild(d); }
        if (e.canRun) {
          const row = document.createElement('div'); row.className = 'row';
          row.append(this.btn('Run', () => this.o.host.runPending(), 'on'), this.btn('Cancel', () => this.o.host.cancelPlan())); p.appendChild(row);
        }
        break;
      }
      case 'busy': this.rail.busy = e.busy; this.rail.input.disabled = e.busy; this.rail.send.disabled = e.busy; this.refreshRoutines(); break;
      case 'voice': this.rail.mic.textContent = e.state === 'once' ? 'Listening…' : e.state === 'armed' ? 'Go ahead…' : 'Talk'; this.rail.mic.classList.toggle('on', e.state === 'once' || e.state === 'armed'); break;
      case 'desk': this.rail.desk.checked = e.on; this.refreshRoutines(); break;
    }
  }

  private setSticks(f: number, t: number): void {
    if (f === this.sticks.f && t === this.sticks.t) return;
    this.sticks = { f, t }; this.o.port.drive(f, t);
  }

  clearMarker(): void { this.stage.clearMarker(); }

  destroy(): void {
    this.unsub(); this.setSticks(0, 0);
    this.joysticks.forEach(j => j.destroy()); this.stage.destroy(); this.root.remove();
  }
}
