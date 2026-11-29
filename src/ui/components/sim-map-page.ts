/**
 * Maps screen when the Simulator is selected: a large map the dog builds by itself, with Start / Stop.
 * The dog stays inside the room's walls, keeps clear of obstacles, stops after 150 s or when nothing
 * reachable is left, and any manual input or STOP cancels it. The robot's own mapping (when a real dog
 * is selected) is the existing Maps page.
 */

import { worldBounds } from '../../ai/sim-adapter';
import { simSession } from '../../ai/sim-session';
import { SimMapper } from './sim-minimap';
import { showSimSetup, waitForSim } from './sim-setup';

const CSS = `
.simmap{max-width:640px;padding-bottom:120px}
.simmap-card{background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:24px;box-shadow:var(--pocket-shadow);padding:16px;margin-top:16px}
.simmap-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.simmap button{font:inherit;font-weight:650;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);min-height:52px;padding:10px 18px;cursor:pointer}
.simmap button.primary{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent);flex:1;min-width:160px}
.simmap button:disabled{opacity:.5;cursor:default}
.simmap .chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.simmap .chip{font-size:13px;padding:4px 11px;border-radius:999px;background:var(--pocket-soft);color:var(--pocket-muted)}
.simmap .chip.ok{color:var(--pocket-accent);font-weight:650}.simmap .chip.bad{color:var(--pocket-danger);font-weight:650}
.simmap .note{font-size:14px;color:var(--pocket-muted);margin-top:12px;line-height:1.5}
`;

export function renderSimMapPage(parent: HTMLElement, navigate: (screen: string) => void): { destroy(): void } {
  if (!document.getElementById('simmap-style')) { const st = document.createElement('style'); st.id = 'simmap-style'; st.textContent = CSS; document.head.appendChild(st); }
  const page = document.createElement('main'); page.className = 'pocket-tools simmap';
  page.innerHTML = `
    <div class="pocket-eyebrow">A ROOM, MAPPED BY GO.</div>
    <h1>Simulator map</h1>
    <p class="pocket-subtitle" style="margin-bottom:0">Go explores the room on its own and draws what its lidar sees.</p>
    <section class="simmap-card" aria-label="Map">
      <div data-map></div>
      <div class="chips"><span class="chip" data-conn>Checking…</span><span class="chip" data-world></span></div>
      <div class="simmap-row"><button type="button" class="primary" data-start>Start auto-map</button><button type="button" data-stop disabled>Stop</button></div>
      <p class="note">Go stays inside the room's walls, keeps a safe distance from everything solid, and stops by itself after 150 seconds or when there is nothing left to explore. Touch a joystick or press STOP to cancel.</p>
    </section>
    <div class="simmap-row" style="margin-top:16px"><button type="button" data-drive>Open Drive</button><button type="button" data-scene>Change scene</button><button type="button" data-real>Use the robot's own maps</button></div>`;
  parent.appendChild(page);
  const q = <T extends HTMLElement>(s: string): T => page.querySelector(s) as T;
  const start = q<HTMLButtonElement>('[data-start]'), stop = q<HTMLButtonElement>('[data-stop]');
  const port = simSession.port();
  let mapper: SimMapper | null = null;
  let bounds: number[] = [-3.5, -3, 5.5, 3.5];
  let dead = false;

  const buttons = (running: boolean): void => { start.disabled = running; stop.disabled = !running; start.textContent = running ? 'Mapping…' : 'Start auto-map'; };
  const make = (): SimMapper => {
    const m = new SimMapper(port, () => buttons(false), { width: 560, inline: true });
    q<HTMLElement>('[data-map]').replaceChildren(m.el); return m;
  };
  mapper = make(); void mapper.peek();

  void port.world().then(w => {
    if (dead) return;
    if (w) { bounds = worldBounds(w) ?? bounds; q<HTMLElement>('[data-world]').textContent = `World: ${w.name.replace(/^go2\s*/i, '')}`; }
  });
  const loadInfo = (): void => {
    void port.world().then(w => { if (dead || !w) return; bounds = worldBounds(w) ?? bounds; q<HTMLElement>('[data-world]').textContent = `World: ${w.name.replace(/^go2\s*/i, '')}`; });
  };
  q<HTMLElement>('[data-scene]').addEventListener('click', () => {
    void import('./sim-world-picker').then(m => m.pickWorld(port)).then(name => {
      if (!name || dead) return;
      mapper?.destroy(); mapper = make(); buttons(false); loadInfo();
    });
  });
  const refresh = (): void => {
    const ok = port.snapshot().connected; const c = q<HTMLElement>('[data-conn]');
    c.className = `chip ${ok ? 'ok' : 'bad'}`; c.textContent = ok ? 'Simulator connected' : 'Simulator not running';
  };
  refresh();
  const timer = setInterval(() => { if (!page.isConnected) { clearInterval(timer); return; } refresh(); }, 1000);

  start.addEventListener('click', () => {
    void (async () => {
      if (!(await waitForSim(1200)) && !(await showSimSetup())) return;
      mapper?.destroy(); mapper = make(); buttons(true);
      const ok = await mapper.start(bounds); if (!ok) buttons(false);
    })();
  });
  stop.addEventListener('click', () => { mapper?.stop('Stopped'); buttons(false); });
  q<HTMLElement>('[data-drive]').addEventListener('click', () => navigate('control'));
  q<HTMLElement>('[data-real]').addEventListener('click', () => { mapper?.stop('Stopped'); simSession.set('real'); navigate('mapping'); });

  return { destroy(): void { dead = true; clearInterval(timer); mapper?.stop('Left the map screen'); mapper?.destroy(); page.remove(); } };
}
