/**
 * "Start the simulator first": a short, clear guide that appears when you choose the Simulator and the
 * app cannot reach it. It shows the commands to run on your computer, you tap OK, and the app checks
 * the connection and says plainly whether it worked. Follows the app theme.
 */

import { simSession } from '../../ai/sim-session';
import { native } from '../../mobile/platform';

const CSS = `
.simsetup-back{position:fixed;inset:0;z-index:13000;background:rgba(10,20,24,.55);display:flex;align-items:flex-end;justify-content:center}
.simsetup{width:min(560px,100%);max-height:92vh;overflow:auto;background:var(--pocket-surface);color:var(--pocket-ink);border-radius:28px 28px 0 0;padding:22px 20px calc(env(safe-area-inset-bottom,0px) + 20px);box-shadow:0 -10px 40px #0005;font-size:16px;line-height:1.45}
.simsetup *{box-sizing:border-box}
.simsetup h2{margin:0 0 4px;font-size:24px;font-weight:650;letter-spacing:-.01em}
.simsetup p.lead{margin:0 0 14px;color:var(--pocket-muted)}
.simsetup ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:14px}
.simsetup li{display:flex;gap:12px;align-items:flex-start}
.simsetup .n{flex-shrink:0;width:30px;height:30px;border-radius:50%;background:var(--pocket-accent);color:var(--pocket-on-accent);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;margin-top:1px}
.simsetup b{display:block;font-weight:650}
.simsetup small{display:block;color:var(--pocket-muted);font-size:14px;margin-top:2px}
.simsetup .cmd{display:flex;gap:8px;align-items:stretch;margin-top:8px}
.simsetup code{flex:1;min-width:0;background:var(--pocket-bg);border:1px solid var(--pocket-line);border-radius:12px;padding:9px 11px;font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-x:auto;white-space:pre;color:var(--pocket-ink)}
.simsetup button{font:inherit;font-weight:650;border-radius:14px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);min-height:46px;padding:10px 16px;cursor:pointer}
.simsetup .cmd button{min-height:0;padding:8px 12px;font-size:14px}
.simsetup .seg{display:flex;gap:6px;background:var(--pocket-soft);border-radius:12px;padding:4px;margin:10px 0 4px}
.simsetup .seg button{flex:1;min-height:38px;border:0;background:transparent;font-size:14px}
.simsetup .seg button[aria-pressed=true]{background:var(--pocket-accent);color:var(--pocket-on-accent)}
.simsetup .actions{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap}
.simsetup .actions .ok{flex:1;min-width:180px;min-height:54px;font-size:18px;background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.simsetup .status{margin-top:14px;border-radius:14px;padding:11px 14px;font-size:15px;background:var(--pocket-soft)}
.simsetup .status.bad{background:var(--pocket-danger-soft);color:var(--pocket-ink);border:1px solid var(--pocket-danger)}
.simsetup .status.good{color:var(--pocket-accent);font-weight:650}
.simsetup .status ul{margin:6px 0 0;padding-left:20px}
`;

const NAME = 'go2_sim_setup_os_v1';
const CMD = {
  win: '.venv\\Scripts\\python.exe -m go2.service --port 8399 --width 1280 --height 720 --fps 20 --world lobby',
  mac: '.venv/bin/python -m go2.service --port 8399 --width 1280 --height 720 --fps 20 --world lobby',
};

/** Wait until the simulator answers (or time runs out). */
export async function waitForSim(ms: number): Promise<boolean> {
  const port = simSession.port();
  const t0 = Date.now();
  for (;;) {
    if (port.snapshot().connected) return true;
    if (Date.now() - t0 > ms) return false;
    await new Promise(r => setTimeout(r, 150));
  }
}

let open: Promise<boolean> | null = null;

/** Show the guide. Resolves true once the simulator is reachable, false if the user chooses "Not now". */
export function showSimSetup(): Promise<boolean> {
  if (open) return open;
  open = new Promise<boolean>(resolve => {
    if (!document.getElementById('simsetup-style')) { const st = document.createElement('style'); st.id = 'simsetup-style'; st.textContent = CSS; document.head.appendChild(st); }
    const back = document.createElement('div'); back.className = 'simsetup-back';
    const sheet = document.createElement('div'); sheet.className = 'simsetup'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', 'Start the simulator');
    let os: 'win' | 'mac' = localStorage.getItem(NAME) === 'mac' ? 'mac' : 'win';

    const render = (): void => {
      sheet.innerHTML = `
        <h2>Start the simulator first</h2>
        <p class="lead">The simulator runs on your computer. Do these steps, then tap OK.</p>
        <div class="seg" role="group" aria-label="Your computer"><button type="button" data-os="win">Windows</button><button type="button" data-os="mac">Mac / Linux</button></div>
        <ol>
          <li><span class="n">1</span><div style="flex:1;min-width:0"><b>Start the simulator</b><small>On your computer, open a terminal in the <b style="display:inline">MuJoCo-Go2</b> folder and run:</small>
            <div class="cmd"><code data-c1></code><button type="button" data-copy="1">Copy</button></div></div></li>
          <li><span class="n">2</span><div style="flex:1;min-width:0"><b>Link this phone to your computer</b><small>${native ? 'This lets the app see the simulator.' : ''} In the <b style="display:inline">go2-pocket</b> folder, with the phone connected by USB or wireless debugging, run:</small>
            <div class="cmd"><code data-c2>npm run phone</code><button type="button" data-copy="2">Copy</button></div></div></li>
          ${native ? '' : `<li><span class="n">3</span><div style="flex:1;min-width:0"><b>Start the app server</b><small>Also in the <b style="display:inline">go2-pocket</b> folder:</small><div class="cmd"><code data-c3>npm run dev</code><button type="button" data-copy="3">Copy</button></div></div></li>`}
          <li><span class="n">${native ? 3 : 4}</span><div style="flex:1"><b>Tap OK below</b><small>The app checks the connection and tells you if it worked.</small></div></li>
        </ol>
        <div class="status" data-status hidden role="status"></div>
        <div class="actions"><button type="button" class="ok" data-ok>OK, I started it</button><button type="button" data-skip>Not now</button></div>`;
      sheet.querySelector<HTMLElement>('[data-c1]')!.textContent = CMD[os];
      sheet.querySelectorAll<HTMLButtonElement>('[data-os]').forEach(b => {
        b.setAttribute('aria-pressed', String(b.dataset.os === os));
        b.addEventListener('click', () => { os = b.dataset.os as 'win' | 'mac'; localStorage.setItem(NAME, os); render(); });
      });
      sheet.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach(b => b.addEventListener('click', () => {
        const text = sheet.querySelector<HTMLElement>(`[data-c${b.dataset.copy}]`)!.textContent ?? '';
        void navigator.clipboard?.writeText(text).then(() => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1400); }).catch(() => { b.textContent = 'Press and hold to copy'; });
      }));
      const status = sheet.querySelector<HTMLElement>('[data-status]')!;
      const ok = sheet.querySelector<HTMLButtonElement>('[data-ok]')!;
      sheet.querySelector('[data-skip]')!.addEventListener('click', () => done(false));
      ok.addEventListener('click', () => {
        void (async () => {
          ok.disabled = true; ok.textContent = 'Checking…'; status.hidden = false; status.className = 'status'; status.textContent = 'Looking for the simulator…';
          const found = await waitForSim(6000);
          if (found) { status.className = 'status good'; status.textContent = 'Connected. The simulator is ready.'; setTimeout(() => done(true), 700); return; }
          ok.disabled = false; ok.textContent = 'Try again';
          status.className = 'status bad';
          status.innerHTML = `<b>I could not reach the simulator.</b><ul>
            <li>Is the simulator window still running on your computer? It should say it is listening on port 8399.</li>
            <li>Did step 2 finish? <code style="display:inline;padding:1px 6px">npm run phone</code> should say "Forwarded".</li>
            <li>Is the phone's wireless debugging still on, and on the same Wi-Fi?</li></ul>`;
        })();
      });
    };

    const done = (value: boolean): void => { document.removeEventListener('keydown', onKey); back.remove(); open = null; resolve(value); };
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', onKey);
    render(); back.appendChild(sheet); document.body.appendChild(back);
    sheet.querySelector<HTMLElement>('[data-ok]')?.focus();
  });
  return open;
}

/** Choose the Simulator: go straight there if it is reachable, otherwise show the guide first. */
export async function startSim(): Promise<boolean> {
  simSession.port();
  if (await waitForSim(1500)) { simSession.set('sim'); return true; }
  const ok = await showSimSetup();
  if (ok) simSession.set('sim');
  return ok;
}
