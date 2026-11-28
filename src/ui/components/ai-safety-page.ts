/**
 * The safety checklist screen, and the "finish the checklist first?" question shown before a plan runs on
 * the real dog. Items the app can check turn green by themselves; the rest are ticked by you. Follows the
 * app theme.
 */

import { loadAiSettings } from '../../ai/ai-settings';
import {
  ITEMS, autoStatus, loadTicks, resetTicks, setTick, summarize,
  type AutoInputs, type CheckItem, type Group,
} from '../../ai/safety-check';
import { AI_PREFS, prefOn } from './ai-settings-page';

/** What the caller knows about the robot; the rest is read here. */
export type BaseInputs = Pick<AutoInputs, 'usingSim' | 'connected' | 'dogBattery' | 'estopped'>;

let phoneBattery: number | null = null;
let batteryWatch = false;
function watchPhoneBattery(): void {
  if (batteryWatch) return; batteryWatch = true;
  const nav = navigator as unknown as { getBattery?: () => Promise<{ level: number; addEventListener: (t: string, f: () => void) => void }> };
  void nav.getBattery?.().then(b => { const read = (): void => { phoneBattery = Math.round(b.level * 100); }; read(); b.addEventListener('levelchange', read); }).catch(() => { /* this device cannot say */ });
}

/** Everything the automatic items need, from the robot state plus the app's own settings. */
export function gatherInputs(base: BaseInputs): AutoInputs {
  watchPhoneBattery();
  return { ...base, usingSim: base.usingSim, phoneBattery, desk: prefOn(AI_PREFS.desk, true), askFirst: !loadAiSettings().autoRun, wake: prefOn(AI_PREFS.wake, false) };
}

const CSS = `
.aichk{max-width:640px;padding-bottom:120px}
.aichk *{box-sizing:border-box}
.aichk h1{margin:0}
.aichk-back{width:48px;height:48px;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;margin-bottom:14px}
.aichk-status{display:flex;align-items:center;gap:14px;border-radius:24px;padding:16px 18px;margin-top:16px;border:1px solid var(--pocket-line);background:var(--pocket-surface);box-shadow:var(--pocket-shadow)}
.aichk-status.ready{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.aichk-status .big{font-size:20px;font-weight:650;line-height:1.2}.aichk-status small{display:block;font-size:14px;opacity:.85;margin-top:2px}
.aichk-bar{height:8px;border-radius:99px;background:var(--pocket-soft);overflow:hidden;margin-top:12px}.aichk-bar i{display:block;height:100%;background:var(--pocket-accent);border-radius:99px;transition:width .2s}
.aichk-status.ready .aichk-bar{background:#fff3}.aichk-status.ready .aichk-bar i{background:var(--pocket-on-accent)}
.aichk-card{background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:24px;box-shadow:var(--pocket-shadow);overflow:hidden;margin-top:16px}
.aichk-card h2{margin:0;padding:16px 18px 8px;font-size:19px;font-weight:650}
.aichk-row{display:flex;align-items:flex-start;gap:14px;padding:14px 18px;border:0;border-top:1px solid var(--pocket-line);background:transparent;color:var(--pocket-ink);width:100%;text-align:left;font:inherit;min-height:68px}
button.aichk-row{cursor:pointer}
.aichk-row .ic{flex-shrink:0;width:30px;height:30px;border-radius:50%;border:2px solid var(--pocket-line);display:flex;align-items:center;justify-content:center;margin-top:1px;font-weight:800;font-size:16px;line-height:1}
.aichk-row.ok .ic{background:var(--pocket-accent);border-color:var(--pocket-accent);color:var(--pocket-on-accent)}
.aichk-row.bad .ic{border-color:var(--pocket-danger);color:var(--pocket-danger)}
.aichk-row b{display:block;font-size:17px;font-weight:600}.aichk-row small{display:block;font-size:14px;line-height:1.4;color:var(--pocket-muted);margin-top:2px}
.aichk-row .live{display:block;font-size:14px;font-weight:600;margin-top:3px}.aichk-row.ok .live{color:var(--pocket-accent)}.aichk-row.bad .live{color:var(--pocket-danger)}
.aichk-actions{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap}
.aichk-actions button{font:inherit;font-weight:650;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);min-height:50px;padding:10px 18px;cursor:pointer}
.aichk .simnote{margin-top:16px;padding:12px 16px;border-radius:16px;background:var(--pocket-soft);color:var(--pocket-ink);font-size:14px;line-height:1.45}
.aichk-gate-back{position:fixed;inset:0;z-index:13000;background:rgba(10,20,24,.55);display:flex;align-items:flex-end;justify-content:center}
.aichk-gate{width:min(560px,100%);background:var(--pocket-surface);color:var(--pocket-ink);border-radius:28px 28px 0 0;padding:22px 20px calc(env(safe-area-inset-bottom,0px) + 20px);box-shadow:0 -10px 40px #0005;line-height:1.45}
.aichk-gate h2{margin:0 0 6px;font-size:23px;font-weight:650}.aichk-gate p{margin:0 0 10px;color:var(--pocket-muted)}
.aichk-gate ul{margin:0 0 14px;padding-left:20px;font-size:15px}
.aichk-gate .btns{display:flex;flex-direction:column;gap:10px}
.aichk-gate button{font:inherit;font-weight:650;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);min-height:52px;padding:10px 16px;cursor:pointer}
.aichk-gate button.primary{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
`;
const ensureCss = (): void => { if (!document.getElementById('aichk-style')) { const st = document.createElement('style'); st.id = 'aichk-style'; st.textContent = CSS; document.head.appendChild(st); } };

const GROUPS: Group[] = ['Before you start', 'Test the dog', 'At the venue'];

export function renderSafetyPage(parent: HTMLElement, opts: { navigate: (screen: string) => void; base: () => BaseInputs }): { destroy(): void } {
  ensureCss();
  const page = document.createElement('main'); page.className = 'pocket-tools aichk';
  page.innerHTML = `
    <button class="aichk-back" type="button" aria-label="Back" data-back><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
    <div class="pocket-eyebrow">BEFORE THE DOG MOVES.</div>
    <h1>Safety checklist</h1>
    <p class="pocket-subtitle" style="margin-bottom:0">Go through this each time, in an open space. Ticks last 12 hours.</p>
    <p class="pocket-subtitle" style="margin:8px 0 0;font-size:15px">Items with a live result are checked by the app. Tap the others once you have done them.</p>
    <div class="aichk-status" data-status role="status"><div style="flex:1"><div class="big" data-big></div><small data-small></small><div class="aichk-bar"><i data-fill></i></div></div></div>
    <div data-sim class="simnote" hidden>You are using the simulator, so nothing real will move. This checklist is for the real dog.</div>
    <div data-groups></div>
    <div class="aichk-actions"><button type="button" data-reset>Reset checklist</button></div>`;
  parent.appendChild(page);
  const q = <T extends HTMLElement>(s: string): T => page.querySelector(s) as T;
  const groupsHost = q<HTMLElement>('[data-groups]');

  const rowFor = (it: CheckItem, a: AutoInputs, ticks: Record<string, boolean>): HTMLElement => {
    const auto = it.kind === 'auto' ? autoStatus(it.id, a) : null;
    const ok = auto ? auto.ok : ticks[it.id] === true;
    const el = document.createElement(it.kind === 'manual' ? 'button' : 'div');
    el.className = `aichk-row ${ok ? 'ok' : auto ? 'bad' : ''}`;
    if (it.kind === 'manual') { (el as HTMLButtonElement).type = 'button'; el.setAttribute('role', 'checkbox'); el.setAttribute('aria-checked', String(ok)); el.addEventListener('click', () => { setTick(it.id, !ok); render(); }); }
    el.innerHTML = `<span class="ic" aria-hidden="true">${ok ? '✓' : auto ? '!' : ''}</span><span style="flex:1;min-width:0"><b></b><small></small>${auto ? '<span class="live"></span>' : ''}</span>`;
    (el.querySelector('b') as HTMLElement).textContent = it.title;
    (el.querySelector('small') as HTMLElement).textContent = ok && auto ? '' : it.hint;
    if (auto) (el.querySelector('.live') as HTMLElement).textContent = auto.text;
    return el;
  };

  const render = (): void => {
    const a = gatherInputs(opts.base()); const t = loadTicks(); const s = summarize(a, t);
    const status = q<HTMLElement>('[data-status]'); status.classList.toggle('ready', s.ready);
    q<HTMLElement>('[data-big]').textContent = s.ready ? 'Ready to go' : `${s.total - s.done} left before you start`;
    q<HTMLElement>('[data-small]').textContent = `${s.done} of ${s.total} done`;
    q<HTMLElement>('[data-fill]').style.width = `${Math.round((s.done / s.total) * 100)}%`;
    q<HTMLElement>('[data-sim]').hidden = !a.usingSim;
    groupsHost.replaceChildren(...GROUPS.map(g => {
      const card = document.createElement('section'); card.className = 'aichk-card'; card.setAttribute('aria-label', g);
      const h = document.createElement('h2'); h.textContent = g; card.appendChild(h);
      for (const it of ITEMS.filter(i => i.group === g)) card.appendChild(rowFor(it, a, t.done));
      return card;
    }));
  };
  render();
  const timer = setInterval(() => { if (!page.isConnected) { clearInterval(timer); return; } render(); }, 1500);
  q<HTMLElement>('[data-back]').addEventListener('click', () => opts.navigate('ai'));
  q<HTMLElement>('[data-reset]').addEventListener('click', () => { resetTicks(); render(); });
  return { destroy(): void { clearInterval(timer); page.remove(); } };
}

/** Before a plan runs on the real dog with the checklist unfinished. */
export function confirmWithoutChecklist(pending: string[]): Promise<'run' | 'open' | 'cancel'> {
  ensureCss();
  return new Promise(resolve => {
    const back = document.createElement('div'); back.className = 'aichk-gate-back';
    const sheet = document.createElement('div'); sheet.className = 'aichk-gate'; sheet.setAttribute('role', 'alertdialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', 'Safety checklist not finished');
    sheet.innerHTML = '<h2>Safety checklist not finished</h2><p>These are still open:</p><ul></ul><div class="btns"><button type="button" class="primary" data-open>Open the checklist</button><button type="button" data-run>Run anyway</button><button type="button" data-cancel>Cancel</button></div>';
    const ul = sheet.querySelector('ul')!;
    for (const p of pending.slice(0, 6)) { const li = document.createElement('li'); li.textContent = p; ul.appendChild(li); }
    if (pending.length > 6) { const li = document.createElement('li'); li.textContent = `and ${pending.length - 6} more`; ul.appendChild(li); }
    const done = (v: 'run' | 'open' | 'cancel'): void => { document.removeEventListener('keydown', onKey); back.remove(); resolve(v); };
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') done('cancel'); };
    document.addEventListener('keydown', onKey);
    sheet.querySelector('[data-open]')!.addEventListener('click', () => done('open'));
    sheet.querySelector('[data-run]')!.addEventListener('click', () => done('run'));
    sheet.querySelector('[data-cancel]')!.addEventListener('click', () => done('cancel'));
    back.appendChild(sheet); document.body.appendChild(back); sheet.querySelector<HTMLElement>('[data-open]')!.focus();
  });
}

/** Whether the checklist is finished right now (for the real dog), given what the caller can see. */
export function checklistState(base: BaseInputs): { ready: boolean; pending: string[]; done: number; total: number } {
  const s = summarize(gatherInputs(base), loadTicks());
  return { ready: s.ready, pending: s.pending, done: s.done, total: s.total };
}

