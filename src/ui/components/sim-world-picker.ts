/**
 * "Change scene": a sheet listing the simulator's worlds. Choosing one asks the simulator service to load
 * it (the dog starts again at the origin) and resolves with the new world's name.
 */

import type { SimPort } from '../../ai/sim-adapter';

const LABELS: Record<string, [string, string]> = {
  lobby: ['Check-in lobby', 'A desk, a rug, plants and posts. Where Go greets people.'],
  stage: ['Theatre stage', 'Curtains, spotlights, crates and a moon.'],
  course: ['Obstacle course', 'Cones to weave through, with lanes and a gate.'],
  junkyard: ['CATS junkyard', 'Tyres, barrels, a car and a street lamp.'],
  arena: ['Classic arena', 'The plain training floor with a few boxes.'],
};

const CSS = `
.simworld-back{position:fixed;inset:0;z-index:13000;background:rgba(10,20,24,.55);display:flex;align-items:flex-end;justify-content:center}
.simworld{width:min(560px,100%);max-height:92vh;overflow:auto;background:var(--pocket-surface);color:var(--pocket-ink);border-radius:28px 28px 0 0;padding:22px 20px calc(env(safe-area-inset-bottom,0px) + 20px);box-shadow:0 -10px 40px #0005;line-height:1.4}
.simworld h2{margin:0 0 4px;font-size:24px;font-weight:650}
.simworld p{margin:0 0 12px;color:var(--pocket-muted)}
.simworld .list{display:flex;flex-direction:column;gap:8px}
.simworld button{font:inherit;text-align:left;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);padding:12px 16px;min-height:60px;cursor:pointer}
.simworld button b{display:block;font-size:17px}.simworld button small{display:block;color:var(--pocket-muted);font-size:14px;margin-top:2px}
.simworld button[aria-current=true]{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.simworld button[aria-current=true] small{color:inherit;opacity:.85}
.simworld button:disabled{opacity:.55;cursor:default}
.simworld .msg{margin-top:12px;font-size:14px;min-height:20px;color:var(--pocket-muted)}
.simworld .close{margin-top:12px;width:100%;text-align:center;min-height:50px}
`;

/** Show the picker. Resolves with the chosen world's name once it has loaded, or null if cancelled or it failed. */
export function pickWorld(port: SimPort): Promise<string | null> {
  return new Promise(resolve => {
    if (!document.getElementById('simworld-style')) { const st = document.createElement('style'); st.id = 'simworld-style'; st.textContent = CSS; document.head.appendChild(st); }
    const back = document.createElement('div'); back.className = 'simworld-back';
    const sheet = document.createElement('div'); sheet.className = 'simworld'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', 'Change scene');
    sheet.innerHTML = '<h2>Change scene</h2><p>Go starts again at the middle of the new room.</p><div class="list"></div><div class="msg" role="status"></div><button type="button" class="close">Cancel</button>';
    const list = sheet.querySelector<HTMLElement>('.list')!; const msg = sheet.querySelector<HTMLElement>('.msg')!;
    const done = (v: string | null): void => { document.removeEventListener('keydown', onKey); back.remove(); resolve(v); };
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', e => { if (e.target === back) done(null); });
    sheet.querySelector('.close')!.addEventListener('click', () => done(null));
    back.appendChild(sheet); document.body.appendChild(back);

    void port.world().then(w => {
      const names = w?.worlds?.length ? w.worlds : Object.keys(LABELS);
      const current = (w?.name ?? '').replace(/^go2\s*/i, '').toLowerCase();
      for (const n of names) {
        const [title, blurb] = LABELS[n] ?? [n, ''];
        const b = document.createElement('button'); b.type = 'button'; b.dataset.world = n;
        b.innerHTML = '<b></b><small></small>'; (b.querySelector('b') as HTMLElement).textContent = title; (b.querySelector('small') as HTMLElement).textContent = blurb;
        if (n === current || (n === 'arena' && current === 'arena')) b.setAttribute('aria-current', 'true');
        b.addEventListener('click', () => {
          list.querySelectorAll('button').forEach(x => { (x as HTMLButtonElement).disabled = true; }); msg.textContent = `Loading ${title.toLowerCase()}…`;
          void port.loadWorld(n).then(loaded => {
            if (loaded) { done(n); return; }
            msg.textContent = 'The simulator could not load that scene. Is it still running?';
            list.querySelectorAll('button').forEach(x => { (x as HTMLButtonElement).disabled = false; });
          });
        });
        list.appendChild(b);
      }
      if (!w) msg.textContent = 'Could not reach the simulator. Start it first.';
    });
  });
}
