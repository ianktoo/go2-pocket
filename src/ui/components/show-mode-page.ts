/**
 * Show mode: one big-button screen for the check-in desk. A huge STOP, the stationary routines as large
 * buttons that run with a single tap, a live status strip, and a lock so nothing is tapped by accident.
 * It uses the same planner, safety gate, checklist question and sequencer as the rest of the AI features:
 * nothing here can move the robot in a way the Ask screen could not. Follows the app theme.
 */

import type { HostEvent, SimHost } from './sim-view';

export interface ShowController extends Pick<SimHost, 'routines' | 'routineBlocked' | 'desk' | 'setDesk' | 'mic' | 'subscribe'> {
  /** Run a routine at once (still asks first if the real dog's safety checklist is unfinished). */
  quick(id: string): void;
  /** STOP that always halts the robot, even when nothing is running. */
  stopAlways(reason: string): void;
  micSupported(): boolean;
  /** Run / drop a plan that is waiting for an OK (the Drive screen's voice card uses these). */
  runPending(): void;
  cancelPlan(): void;
}

export interface ShowOptions {
  controller: ShowController;
  status(): { usingSim: boolean; connected: boolean; battery: number; estopped: boolean };
  checklist(): { ready: boolean; done: number; total: number };
  openChecklist(): void;
  exit(): void;
}

const CSS = `
.show{position:fixed;inset:0;z-index:9700;background:var(--pocket-bg);color:var(--pocket-ink);display:flex;flex-direction:column;gap:12px;padding:calc(env(safe-area-inset-top,0px) + 12px) max(14px,env(safe-area-inset-right)) calc(env(safe-area-inset-bottom,0px) + 14px) max(14px,env(safe-area-inset-left));overflow:auto;-webkit-user-select:none;user-select:none}
.show *{box-sizing:border-box}
.show-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.show-chip{display:inline-flex;align-items:center;gap:7px;font-size:15px;font-weight:650;padding:8px 14px;border-radius:999px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);font-family:inherit;min-height:42px}
.show-chip i{width:10px;height:10px;border-radius:50%;background:var(--pocket-muted);display:inline-block}
.show-chip.ok i{background:var(--pocket-accent)}.show-chip.ok{color:var(--pocket-accent)}
.show-chip.bad i{background:var(--pocket-danger)}.show-chip.bad{color:var(--pocket-danger)}
button.show-chip{cursor:pointer}
.show-exit{margin-left:auto}
.show-body{display:flex;flex-direction:column;gap:12px;flex:1;min-height:0}
@media (orientation:landscape) and (max-height:560px){.show-body{display:grid;grid-template-columns:40% 1fr;gap:14px}}
.show-left{display:flex;flex-direction:column;gap:10px;min-height:0}
.show-stop{flex:1;min-height:min(26vh,200px);border:0;border-radius:28px;background:var(--pocket-danger);color:var(--pocket-danger-soft);font:900 clamp(40px,11vw,72px)/1 inherit;letter-spacing:.06em;cursor:pointer;box-shadow:0 8px 26px #0004;font-family:inherit}
.show-stop:active{transform:scale(.985)}
.show-say{min-height:86px;border-radius:22px;background:var(--pocket-surface);border:1px solid var(--pocket-line);padding:12px 16px;display:flex;flex-direction:column;justify-content:center}
.show-say b{font-size:clamp(20px,5vw,28px);line-height:1.2;font-weight:650}
.show-say small{font-size:15px;color:var(--pocket-muted);margin-top:3px}
.show-right{display:flex;flex-direction:column;gap:10px;min-height:0;position:relative}
.show-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.show-btn{min-height:104px;border-radius:24px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);padding:12px 14px;text-align:left;cursor:pointer;box-shadow:var(--pocket-shadow);font-family:inherit;display:flex;flex-direction:column;justify-content:center}
.show-btn b{font-size:clamp(19px,5vw,26px);font-weight:700;line-height:1.15}.show-btn small{font-size:14px;color:var(--pocket-muted);margin-top:4px;line-height:1.3}
.show-btn:disabled{opacity:.45;cursor:default}
.show-btn.active{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent);opacity:1}.show-btn.active small{color:inherit;opacity:.85}
.show-row{display:flex;gap:10px}
.show-row button{flex:1;min-height:56px;border-radius:18px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);font:650 17px inherit;font-family:inherit;cursor:pointer}
.show-row button.on{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.show-note{border-radius:16px;padding:10px 14px;background:var(--pocket-danger-soft);border:1px solid var(--pocket-danger);font-size:15px;display:flex;gap:10px;align-items:center;justify-content:space-between}
.show-note button{min-height:44px;padding:8px 14px;border-radius:12px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);font:650 15px inherit;font-family:inherit;cursor:pointer}
.show-lock{position:absolute;inset:0;border-radius:24px;border:2px dashed var(--pocket-line);background:color-mix(in srgb,var(--pocket-bg) 86%,transparent);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;font:650 22px inherit;font-family:inherit;color:var(--pocket-ink);cursor:pointer;overflow:hidden}
.show-lock i{position:absolute;left:0;bottom:0;height:8px;width:0;background:var(--pocket-accent);transition:width 0s}
.show-lock.holding i{width:100%;transition:width .9s linear}
`;

export function renderShowMode(parent: HTMLElement, o: ShowOptions): { destroy(): void } {
  if (!document.getElementById('show-style')) { const st = document.createElement('style'); st.id = 'show-style'; st.textContent = CSS; document.head.appendChild(st); }
  const c = o.controller;
  const page = document.createElement('main'); page.className = 'show'; page.setAttribute('aria-label', 'Show mode');
  page.innerHTML = `
    <div class="show-top"><span class="show-chip" data-conn><i></i><span></span></span><span class="show-chip" data-bat><i></i><span></span></span><button type="button" class="show-chip" data-check><i></i><span></span></button><button type="button" class="show-chip show-exit" data-exit>Exit</button></div>
    <div class="show-note" data-note hidden></div>
    <div class="show-body">
      <div class="show-left"><button type="button" class="show-stop" data-stop aria-label="Stop">STOP</button>
        <div class="show-say" role="status"><b data-say>Ready</b><small data-prog>Tap a routine.</small></div></div>
      <div class="show-right"><div class="show-grid" data-grid></div>
        <div class="show-row"><button type="button" data-lock>Lock</button><button type="button" data-mic>Talk</button></div>
        <div class="show-lock" data-lockscreen hidden><span>Locked</span><span style="font-size:16px;font-weight:500">Press and hold to unlock</span><i></i></div></div>
    </div>`;
  parent.appendChild(page);
  const q = <T extends HTMLElement>(s: string): T => page.querySelector(s) as T;
  let busy = false, activeId = '', locked = false;
  let last = { say: 'Ready', prog: 'Tap a routine.' };

  const grid = q<HTMLElement>('[data-grid]');
  const drawGrid = (): void => {
    grid.replaceChildren(...c.routines.filter(r => !c.routineBlocked(r.id)).map(r => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'show-btn'; b.dataset.id = r.id;
      b.innerHTML = '<b></b><small></small>'; (b.querySelector('b') as HTMLElement).textContent = r.name; (b.querySelector('small') as HTMLElement).textContent = r.blurb;
      b.disabled = busy || locked; if (busy && activeId === r.id) b.classList.add('active');
      b.addEventListener('click', () => { if (busy || locked) return; activeId = r.id; c.quick(r.id); });
      return b;
    }));
  };
  const say = (s: string, p: string): void => { last = { say: s, prog: p }; q<HTMLElement>('[data-say]').textContent = s; q<HTMLElement>('[data-prog]').textContent = p; };

  const chip = (sel: string, cls: 'ok' | 'bad' | '', text: string): void => { const el = q<HTMLElement>(sel); el.className = `show-chip ${cls}`; el.querySelector('span')!.textContent = text; };
  const refresh = (): void => {
    const st = o.status(); const ck = o.checklist();
    chip('[data-conn]', st.usingSim ? '' : st.connected ? 'ok' : 'bad', st.usingSim ? 'Simulator' : st.connected ? 'Dog connected' : 'Dog not connected');
    chip('[data-bat]', st.usingSim ? '' : st.battery <= 0 ? '' : st.battery >= 30 ? 'ok' : 'bad', st.usingSim ? 'Practice' : st.battery > 0 ? `Battery ${Math.round(st.battery)}%` : 'Battery ?');
    chip('[data-check]', ck.ready ? 'ok' : 'bad', ck.ready ? 'Checklist ready' : `Checklist: ${ck.total - ck.done} left`);
    const note = q<HTMLElement>('[data-note]'); const msgs: string[] = [];
    if (st.estopped) msgs.push('The e-stop is engaged. Release it on the Drive screen.');
    note.hidden = true; note.replaceChildren();
    if (!c.desk()) {
      note.hidden = false; note.innerHTML = '<span><b>Desk mode is off.</b> Go may walk and dance.</span><button type="button" data-deskon>Turn on</button>';
      note.querySelector('[data-deskon]')!.addEventListener('click', () => { c.setDesk(true); refresh(); drawGrid(); });
    } else if (msgs.length) { note.hidden = false; note.textContent = msgs[0]; }
  };

  const setProg = (t: string): void => { last = { ...last, prog: t }; q<HTMLElement>('[data-prog]').textContent = t; };
  const unsub = c.subscribe((e: HostEvent) => {
    switch (e.t) {
      case 'busy': busy = e.busy; if (!busy) activeId = ''; drawGrid(); break;
      case 'desk': drawGrid(); refresh(); break;
      case 'log':
        if (e.kind === 'go') say(e.text, 'Starting…');
        else if (e.kind === 'sys' && !/^Type a request/.test(e.text)) setProg(/^Done/.test(e.text) ? 'Done.' : e.text);
        break;
      case 'plan': {
        const i = e.steps.findIndex(st => st.status === 'running');
        if (i >= 0) setProg(`Step ${i + 1} of ${e.steps.length}: ${e.steps[i].text}`);
        break;
      }
      case 'voice': q<HTMLElement>('[data-mic]').textContent = e.state === 'once' ? 'Listening…' : 'Talk'; q<HTMLElement>('[data-mic]').classList.toggle('on', e.state === 'once'); break;
    }
  });

  q<HTMLElement>('[data-stop]').addEventListener('click', () => { c.stopAlways('Stopped by user'); say('Stopped', 'Go has halted.'); });
  q<HTMLElement>('[data-exit]').addEventListener('click', () => o.exit());
  q<HTMLElement>('[data-check]').addEventListener('click', () => o.openChecklist());
  const mic = q<HTMLButtonElement>('[data-mic]'); if (!c.micSupported()) mic.hidden = true; mic.addEventListener('click', () => { if (!locked) c.mic(); });

  // lock: nothing but STOP responds until it is held for a moment
  const lockBtn = q<HTMLElement>('[data-lock]'), lockScreen = q<HTMLElement>('[data-lockscreen]');
  const setLocked = (v: boolean): void => { locked = v; lockScreen.hidden = !v; lockBtn.textContent = v ? 'Locked' : 'Lock'; lockBtn.classList.toggle('on', v); drawGrid(); };
  lockBtn.addEventListener('click', () => setLocked(true));
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  const endHold = (): void => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } lockScreen.classList.remove('holding'); };
  lockScreen.addEventListener('pointerdown', () => { lockScreen.classList.add('holding'); holdTimer = setTimeout(() => { endHold(); setLocked(false); }, 900); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave'] as const) lockScreen.addEventListener(ev, endHold);

  // keep the screen on while the show screen is open (best effort)
  let wake: { release(): Promise<void> } | null = null;
  const nav = navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
  const keepAwake = (): void => { void nav.wakeLock?.request('screen').then(w => { wake = w; }).catch(() => { /* not available */ }); };
  keepAwake();
  const onVis = (): void => { if (!document.hidden) keepAwake(); };
  document.addEventListener('visibilitychange', onVis);

  drawGrid(); refresh();
  const timer = setInterval(() => { if (!page.isConnected) { clearInterval(timer); return; } refresh(); }, 1000);
  return { destroy(): void {
    clearInterval(timer); unsub(); endHold(); document.removeEventListener('visibilitychange', onVis);
    void wake?.release().catch(() => { /* ignore */ }); page.remove();
  } };
}
