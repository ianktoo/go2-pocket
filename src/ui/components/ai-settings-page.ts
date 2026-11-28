/**
 * AI companion settings: the approved design. Switches for how Go is controlled and how it listens,
 * plus the AI provider. No emulator here: the simulator is chosen with a switch and shown on the
 * Drive screen. Follows the app theme through the --pocket-* variables.
 */

import { clearAiSettings, loadAiSettings, maskKey, saveAiSettings, type AiSettings } from '../../ai/ai-settings';
import { createProvider, PRESETS } from '../../ai/llm';
import { planFromText } from '../../ai/planner';
import { DEFAULT_SIM_URL, simSession } from '../../ai/sim-session';
import { gfx, autoPreset, type Preset } from '../gfx-settings';
import { ITEMS, loadTicks } from '../../ai/safety-check';

/** Preferences shared with the Ask screen (plain localStorage, read when that screen opens). */
export const AI_PREFS = { desk: 'go2_ai_desk_v1', speak: 'go2_ai_speak_v1', tap: 'go2_ai_tap_v1', wake: 'go2_ai_wake_v1' } as const;
export const prefOn = (key: string, dflt: boolean): boolean => { const v = localStorage.getItem(key); return v === null ? dflt : v === '1'; };
const setPref = (key: string, on: boolean): void => { localStorage.setItem(key, on ? '1' : '0'); window.dispatchEvent(new Event('go2-ai-prefs')); };

const CSS = `
.aiset{max-width:640px;padding-bottom:120px}
.aiset *{box-sizing:border-box}
.aiset h1{margin:0}
.aiset-back{width:48px;height:48px;border-radius:16px;border:1px solid var(--pocket-line);background:var(--pocket-surface);color:var(--pocket-ink);display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;margin-bottom:14px}
.aiset-card{background:var(--pocket-surface);border:1px solid var(--pocket-line);border-radius:24px;box-shadow:var(--pocket-shadow);overflow:hidden;margin-top:16px}
.aiset-head{display:flex;align-items:center;gap:12px;padding:16px 18px 8px}
.aiset-head h2{margin:0;font-size:19px;font-weight:650}
.aiset-tile{width:40px;height:40px;border-radius:13px;display:flex;align-items:center;justify-content:center;color:var(--pocket-ink);flex-shrink:0}
.aiset-tile svg{width:22px;height:22px}
.aiset-tile.sand{background:#f1e9d2}.aiset-tile.mint{background:#d9ece3}.aiset-tile.peach{background:#f7e2d3}.aiset-tile.lilac{background:#e4dff3}
html[data-theme=dark] .aiset-tile.sand{background:#4d4630}html[data-theme=dark] .aiset-tile.mint{background:#2e5a50}html[data-theme=dark] .aiset-tile.peach{background:#5b4034}html[data-theme=dark] .aiset-tile.lilac{background:#4a4468}
.aiset-status{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--pocket-accent)}
.aiset-status i{width:8px;height:8px;border-radius:50%;background:var(--pocket-accent);display:inline-block}
.aiset-status.off{color:var(--pocket-muted)}.aiset-status.off i{background:var(--pocket-muted)}
.aiset-row{display:flex;align-items:center;gap:14px;padding:14px 18px;border:0;border-top:1px solid var(--pocket-line);background:transparent;color:var(--pocket-ink);text-align:left;width:100%;min-height:72px;font:inherit}
button.aiset-row{cursor:pointer;min-height:64px}
.aiset-row .t{flex:1;min-width:0}
.aiset-row b{display:block;font-size:17px;font-weight:600}
.aiset-row small{display:block;font-size:14px;line-height:1.4;color:var(--pocket-muted);margin-top:2px}
.aiset-row .v{font-size:15px;color:var(--pocket-muted)}
.aiset-row svg.chev{width:18px;height:18px;color:var(--pocket-muted);flex-shrink:0}
.aiset-sw{flex-shrink:0;width:56px;height:34px;border-radius:17px;border:0;padding:4px;display:flex;align-items:center;justify-content:flex-start;background:#c3cfcb;cursor:pointer;transition:background .15s}
html[data-theme=dark] .aiset-sw{background:#46616a}
.aiset-sw i{width:26px;height:26px;border-radius:50%;display:block;background:#fff;box-shadow:0 1px 3px #0003}
html[data-theme=dark] .aiset-sw i{background:#dfe9e6}
.aiset-sw[aria-checked=true]{background:var(--pocket-accent);justify-content:flex-end}
.aiset-sw[aria-checked=true] i{background:var(--pocket-on-accent)}
.aiset-note{margin:0 18px 16px;padding:10px 14px;border-radius:14px;background:#f1e9d2;color:var(--pocket-ink);font-size:14px;line-height:1.45}
html[data-theme=dark] .aiset-note{background:#4d4630}
.aiset-stop{display:flex;align-items:center;gap:14px;background:var(--pocket-danger-soft);border:1px solid var(--pocket-line);border-radius:24px;padding:16px 18px;margin-top:16px}
.aiset-stop .ic{width:44px;height:44px;border-radius:14px;background:var(--pocket-danger);color:var(--pocket-danger-soft);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.aiset-stop .ic svg{width:24px;height:24px}
.aiset-stop span{font-size:15px;line-height:1.45}
.aiset-ask{width:100%;min-height:72px;border:0;border-radius:20px;background:var(--pocket-accent);color:var(--pocket-on-accent);display:flex;align-items:center;gap:16px;padding:14px 20px;margin-top:18px;text-align:left;box-shadow:var(--pocket-shadow);cursor:pointer;font:inherit}
.aiset-ask span{font-size:19px;font-weight:650;flex:1}.aiset-ask small{display:block;font-size:14px;font-weight:450;margin-top:3px}
.aiset-ask svg{width:30px;height:30px;flex-shrink:0}.aiset-ask svg.go{width:22px;height:22px}
.aiset-seg{display:flex;gap:6px;background:var(--pocket-soft);border-radius:14px;padding:4px;margin-top:10px}
.aiset-seg button{flex:1;min-height:42px;border:0;border-radius:11px;background:transparent;color:var(--pocket-ink);font:inherit;font-size:15px;font-weight:600;cursor:pointer}
.aiset-seg button[aria-pressed=true]{background:var(--pocket-accent);color:var(--pocket-on-accent)}
.aiset-block{padding:14px 18px;border-top:1px solid var(--pocket-line)}
.aiset-block b{display:block;font-size:17px;font-weight:600}.aiset-block small{display:block;font-size:14px;line-height:1.4;color:var(--pocket-muted);margin-top:2px}
.aiset-edit{padding:4px 18px 16px;border-top:1px solid var(--pocket-line)}
.aiset-edit label{display:block;font-size:13px;color:var(--pocket-muted);margin:12px 0 4px}
.aiset-edit input,.aiset-edit select{width:100%;font:inherit;font-size:16px;padding:11px 12px;border-radius:14px;border:1px solid var(--pocket-line);background:var(--pocket-bg);color:var(--pocket-ink)}
.aiset-edit .btns{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
.aiset-edit button{min-height:46px;padding:10px 16px;border-radius:14px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);font:inherit;font-weight:600;cursor:pointer}
.aiset-edit button.primary{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.aiset-edit .msg{margin-top:10px;font-size:14px;color:var(--pocket-muted);min-height:20px}
`;

const I = {
  back: '<path d="m15 5-7 7 7 7"/>',
  chev: '<path d="m9 5 7 7-7 7"/>',
  brain: '<path d="M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M18 6l-2 2M8 16l-2 2"/><circle cx="12" cy="12" r="3.2"/>',
  control: '<rect x="3" y="6" width="18" height="13" rx="4"/><path d="M7 10v5m-2-2h4m7-2h.01m2 4h.01"/>',
  voice: '<path d="m11 4-6 5H2v6h3l6 5zM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  stop: '<path d="m8 2 8 0 6 6v8l-6 6H8l-6-6V8z"/><rect x="8" y="8" width="8" height="8" rx="1" fill="currentColor" stroke="none"/>',
  go: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m12 12 8-4.5M12 12v9M12 12 4 7.5"/>',
};
const svg = (p: string, cls = ''): string => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

interface SwitchRow { id: string; label: string; sub: string; get(): boolean; set(on: boolean): void }

export function renderAiSettings(parent: HTMLElement, navigate: (screen: string) => void): void {
  if (!document.getElementById('aiset-style')) { const st = document.createElement('style'); st.id = 'aiset-style'; st.textContent = CSS; document.head.appendChild(st); }
  const page = document.createElement('main'); page.className = 'pocket-tools aiset';
  const rows: Record<'control' | 'voice' | 'gfx', SwitchRow[]> = {
    control: [
      { id: 'sim', label: 'Use the simulator', sub: 'Drive a virtual Go2 on your laptop instead of the robot.', get: () => simSession.active, set: on => { if (!on) { simSession.set('real'); return; } void import('./sim-setup').then(m => m.startSim()).then(() => refresh()); } },
      { id: 'desk', label: 'Desk mode', sub: 'Stays in place. No walking, turning or dancing.', get: () => prefOn(AI_PREFS.desk, true), set: on => setPref(AI_PREFS.desk, on) },
      { id: 'ask', label: 'Ask before moving', sub: 'Preview each plan and tap Run.', get: () => !loadAiSettings().autoRun, set: on => { const s = loadAiSettings(); s.autoRun = !on; saveAiSettings(s); window.dispatchEvent(new Event('go2-ai-prefs')); } },
    ],
    voice: [
      { id: 'tap', label: 'Tap to talk', sub: 'A mic button for one spoken request.', get: () => prefOn(AI_PREFS.tap, true), set: on => setPref(AI_PREFS.tap, on) },
      { id: 'wake', label: 'Wake word', sub: 'Say “Hey Go” or “Hi five” to start.', get: () => prefOn(AI_PREFS.wake, false), set: on => setPref(AI_PREFS.wake, on) },
      { id: 'speak', label: 'Speak replies', sub: 'Go answers out loud on this phone.', get: () => prefOn(AI_PREFS.speak, true), set: on => setPref(AI_PREFS.speak, on) },
    ],
    gfx: [
      { id: 'shadows', label: 'Shadows', sub: 'Soft shadows under Go and the furniture.', get: () => gfx.effective.shadows, set: on => gfx.set('shadows', on) },
      { id: 'reflections', label: 'Reflections', sub: 'A glossy floor and shiny surfaces.', get: () => gfx.effective.reflections, set: on => gfx.set('reflections', on) },
      { id: 'antialias', label: 'Smooth edges', sub: 'Takes effect the next time a 3D view opens.', get: () => gfx.effective.antialias, set: on => gfx.set('antialias', on) },
      { id: 'fog', label: 'Distance haze', sub: 'Fades the far end of the room.', get: () => gfx.effective.fog, set: on => gfx.set('fog', on) },
      { id: 'fps60', label: '60 frames per second', sub: 'Off saves battery and heat (30).', get: () => gfx.effective.fps === 60, set: on => gfx.set('fps', on ? 60 : 30) },
      { id: 'showfps', label: 'Show frame rate', sub: 'A small readout, to help you tune.', get: () => gfx.saved.showFps, set: on => gfx.set('showFps', on) },
    ],
  };

  page.innerHTML = `
    <button class="aiset-back" type="button" aria-label="Back" data-back>${svg(I.back)}</button>
    <div class="pocket-eyebrow">YOUR ROBOT, YOUR WORDS.</div>
    <h1>AI companion</h1>
    <p class="pocket-subtitle" style="margin-bottom:0">Say or type what you want. Go plans it, you check it, then it moves.</p>
    <button class="aiset-ask" type="button" data-show>${svg(I.control)}<span>Show mode<small>Big buttons for the check-in desk.</small></span>${svg(I.go, 'go')}</button>
    <button class="aiset-ask" type="button" data-ask>${svg(I.brain)}<span>Ask Go something<small>Type, talk, or run a show routine.</small></span>${svg(I.go, 'go')}</button>

    <button class="aiset-card aiset-row" type="button" data-check style="width:100%;text-align:left;margin-top:16px;border-top:1px solid var(--pocket-line)">
      <span class="aiset-tile peach">${svg(I.stop)}</span>
      <span class="t"><b>Safety checklist</b><small data-check-note>Go through it before the dog moves.</small></span>${svg(I.chev, 'chev')}
    </button>

    <section class="aiset-card" aria-labelledby="ai-brain">
      <div class="aiset-head"><span class="aiset-tile mint">${svg(I.brain)}</span><h2 id="ai-brain">Brain</h2><span class="aiset-status" data-brain-status><i></i>Ready</span></div>
      <button class="aiset-row" type="button" data-edit><span class="t"><b>Provider</b><small>Works with any AI service</small></span><span class="v" data-provider></span>${svg(I.chev, 'chev')}</button>
      <button class="aiset-row" type="button" data-edit><span class="t"><b>Model</b><small>Fast and light is best</small></span><span class="v" data-model></span>${svg(I.chev, 'chev')}</button>
      <button class="aiset-row" type="button" data-edit><span class="t"><b>API key</b><small>Stored only on this phone</small></span><span class="v" data-key></span>${svg(I.chev, 'chev')}</button>
      <div class="aiset-edit" data-editor hidden></div>
    </section>

    <section class="aiset-card" aria-labelledby="ai-control">
      <div class="aiset-head"><span class="aiset-tile peach">${svg(I.control)}</span><h2 id="ai-control">Control</h2><span class="aiset-status" data-sim-status hidden><i></i>Simulator connected</span></div>
      <div data-rows="control"></div>
    </section>

    <section class="aiset-card" aria-labelledby="ai-voice">
      <div class="aiset-head"><span class="aiset-tile lilac">${svg(I.voice)}</span><h2 id="ai-voice">Voice</h2></div>
      <div data-rows="voice"></div>
      <div class="aiset-note" data-wake-note hidden>Wake word listens all the time. In loud rooms, like a theatre lobby, use tap to talk instead.</div>
    </section>

    <section class="aiset-card" aria-labelledby="ai-gfx">
      <div class="aiset-head"><span class="aiset-tile sand">${svg(I.cube)}</span><h2 id="ai-gfx">3D graphics</h2><span class="aiset-status" data-gfx-status></span></div>
      <div class="aiset-block"><b>Quality</b><small data-gfx-note>Pick what suits this device.</small>
        <div class="aiset-seg" role="group" aria-label="Quality" data-seg="preset"></div></div>
      <div class="aiset-block"><b>Resolution</b><small>Lower is smoother on slower devices.</small>
        <div class="aiset-seg" role="group" aria-label="Resolution" data-seg="res"></div></div>
      <div data-rows="gfx"></div>
    </section>

    <div class="aiset-stop"><span class="ic">${svg(I.stop)}</span><span><b style="font-weight:650">Say “stop” any time.</b> The STOP button stays on screen while Go moves.</span></div>`;

  const q = <T extends HTMLElement>(sel: string): T => page.querySelector(sel) as T;

  // switch rows
  const simStatus = q<HTMLElement>('[data-sim-status]'); const wakeNote = q<HTMLElement>('[data-wake-note]');
  const seg = (name: string, items: Array<[string, string]>, current: () => string, pick: (v: string) => void): void => {
    const host = q<HTMLElement>(`[data-seg="${name}"]`);
    for (const [v, label] of items) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.dataset.v = v;
      b.addEventListener('click', () => { pick(v); refresh(); }); host.appendChild(b);
    }
    segs.push(() => host.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === current()))));
  };
  const segs: Array<() => void> = [];
  const gfxStatus = q<HTMLElement>('[data-gfx-status]'); const gfxNote = q<HTMLElement>('[data-gfx-note]');
  const refresh = (): void => {
    segs.forEach(f => f());
    const sv = gfx.saved; const names: Record<Preset, string> = { auto: 'Auto', low: 'Low', medium: 'Medium', high: 'High', custom: 'Custom' };
    gfxStatus.textContent = sv.preset === 'auto' ? `Auto · ${names[autoPreset()]}` : names[sv.preset]; gfxStatus.classList.remove('off');
    gfxNote.textContent = sv.preset === 'auto' ? `Auto chose ${names[autoPreset()]} for this device.` : sv.preset === 'custom' ? 'Your own mix of options.' : 'Pick what suits this device.';
    page.querySelectorAll<HTMLButtonElement>('button[role=switch]').forEach(b => { b.setAttribute('aria-checked', String(findRow(b.dataset.id!)!.get())); });
    simStatus.hidden = !simSession.active;
    if (simSession.active) {
      const ok = simSession.port().snapshot().connected;
      simStatus.classList.toggle('off', !ok); simStatus.lastChild!.textContent = ok ? 'Simulator connected' : 'Simulator not running';
    }
    wakeNote.hidden = !prefOn(AI_PREFS.wake, false);
  };
  seg('preset', [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], () => gfx.saved.preset, v => gfx.setPreset(v as Preset));
  seg('res', [['0.75', 'Light'], ['1', 'Normal'], ['2', 'Sharp']], () => String(gfx.effective.resolution), v => gfx.set('resolution', Number(v) as 0.75 | 1 | 2));
  const findRow = (id: string): SwitchRow | undefined => [...rows.control, ...rows.voice, ...rows.gfx].find(r => r.id === id);
  for (const group of ['control', 'voice', 'gfx'] as const) {
    const host = q<HTMLElement>(`[data-rows="${group}"]`);
    for (const r of rows[group]) {
      const row = document.createElement('div'); row.className = 'aiset-row';
      row.innerHTML = `<span class="t"><b></b><small></small></span>`;
      (row.querySelector('b') as HTMLElement).textContent = r.label; (row.querySelector('small') as HTMLElement).textContent = r.sub;
      const sw = document.createElement('button'); sw.type = 'button'; sw.className = 'aiset-sw'; sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-label', r.label); sw.dataset.id = r.id; sw.innerHTML = '<i></i>';
      sw.addEventListener('click', () => { r.set(!r.get()); refresh(); });
      row.appendChild(sw); host.appendChild(row);
    }
  }

  // brain summary + editor
  const editor = q<HTMLElement>('[data-editor]');
  const fillSummary = (): void => {
    const s = loadAiSettings(); const preset = PRESETS.find(p => p.id === s.presetId) ?? PRESETS[0];
    q<HTMLElement>('[data-provider]').textContent = preset.label.replace(/ \(.*\)/, '');
    q<HTMLElement>('[data-model]').textContent = s.provider.model || 'not set';
    q<HTMLElement>('[data-key]').textContent = s.provider.apiKey ? maskKey(s.provider.apiKey) : 'not set';
    const ready = !!s.provider.model && (!!s.provider.apiKey || s.provider.kind === 'openai-compatible');
    const st = q<HTMLElement>('[data-brain-status]'); st.classList.toggle('off', !ready); st.lastChild!.textContent = ready ? 'Ready' : 'Set up';
  };
  const buildEditor = (): void => {
    const s = loadAiSettings();
    editor.innerHTML = `
      <label for="ai-preset">Provider</label><select id="ai-preset"></select><div class="msg" data-note></div>
      <div data-basewrap><label for="ai-base">Server address</label><input id="ai-base" type="text" autocomplete="off" placeholder="https://…/v1"></div>
      <label for="ai-model">Model</label><input id="ai-model" type="text" autocomplete="off" placeholder="model name">
      <label for="ai-key">API key (stored only on this device)</label><input id="ai-key" type="password" autocomplete="off">
      <label for="ai-sim">Simulator address</label><input id="ai-sim" type="text" autocomplete="off" placeholder="${DEFAULT_SIM_URL}">
      <div class="btns"><button class="primary" type="button" data-save>Save</button><button type="button" data-test>Test</button><button type="button" data-forget>Forget key</button><button type="button" data-close>Close</button></div>
      <div class="msg" data-msg role="status"></div>`;
    const preset = editor.querySelector<HTMLSelectElement>('#ai-preset')!; const base = editor.querySelector<HTMLInputElement>('#ai-base')!;
    const model = editor.querySelector<HTMLInputElement>('#ai-model')!; const key = editor.querySelector<HTMLInputElement>('#ai-key')!;
    const sim = editor.querySelector<HTMLInputElement>('#ai-sim')!; const msg = editor.querySelector<HTMLElement>('[data-msg]')!;
    for (const p of PRESETS) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.label; preset.appendChild(o); }
    preset.value = PRESETS.some(p => p.id === s.presetId) ? s.presetId : 'anthropic';
    base.value = s.provider.baseUrl ?? ''; model.value = s.provider.model; sim.value = simSession.url;
    key.placeholder = s.provider.apiKey ? `saved: ${maskKey(s.provider.apiKey)} (leave blank to keep)` : 'API key';
    const applyPreset = (initial: boolean): void => {
      const p = PRESETS.find(x => x.id === preset.value)!;
      editor.querySelector<HTMLElement>('[data-note]')!.textContent = p.note;
      editor.querySelector<HTMLElement>('[data-basewrap]')!.hidden = p.kind === 'anthropic';
      if (!initial) { base.value = p.baseUrl; model.value = p.model; }
    };
    const collect = (): AiSettings => {
      const cur = loadAiSettings(); const p = PRESETS.find(x => x.id === preset.value)!;
      return { presetId: p.id, autoRun: cur.autoRun, provider: { kind: p.kind, apiKey: key.value.trim() || cur.provider.apiKey, model: model.value.trim(), baseUrl: p.kind === 'anthropic' ? '' : base.value.trim() } };
    };
    preset.addEventListener('change', () => applyPreset(false)); applyPreset(true);
    editor.querySelector('[data-save]')!.addEventListener('click', () => {
      saveAiSettings(collect()); if (sim.value.trim() !== simSession.url) simSession.setUrl(sim.value);
      key.value = ''; msg.textContent = 'Saved.'; fillSummary(); buildEditorKeepOpen(msg.textContent);
    });
    editor.querySelector('[data-test]')!.addEventListener('click', () => {
      void (async () => {
        try {
          msg.textContent = 'Asking the AI to say hello…';
          const r = await planFromText(createProvider(collect().provider), 'Say hello in five words. Do not move.', { posture: 'unknown', batteryPercent: 0, history: [] });
          msg.textContent = r.ok ? `Works. It said: “${r.plan.say || '(nothing)'}”` : r.message;
        } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Test failed.'; }
      })();
    });
    editor.querySelector('[data-forget]')!.addEventListener('click', () => { clearAiSettings(); key.value = ''; key.placeholder = 'API key'; msg.textContent = 'Key removed from this device.'; fillSummary(); });
    editor.querySelector('[data-close]')!.addEventListener('click', () => { editor.hidden = true; });
  };
  const buildEditorKeepOpen = (note: string): void => { const open = !editor.hidden; buildEditor(); editor.hidden = !open; const m = editor.querySelector<HTMLElement>('[data-msg]'); if (m) m.textContent = note; };
  page.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => { if (editor.hidden) buildEditor(); editor.hidden = !editor.hidden; if (!editor.hidden) editor.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }));

  q<HTMLElement>('[data-back]').addEventListener('click', () => navigate('tools'));
  q<HTMLElement>('[data-show]').addEventListener('click', () => navigate('show'));
  q<HTMLElement>('[data-ask]').addEventListener('click', () => navigate('ai-ask'));
  q<HTMLElement>('[data-check]').addEventListener('click', () => navigate('ai-check'));
  { const manual = ITEMS.filter(i => i.kind === 'manual'); const done = manual.filter(i => loadTicks().done[i.id]).length; q<HTMLElement>('[data-check-note]').textContent = done === 0 ? 'Go through it before the dog moves.' : `${done} of ${manual.length} tests ticked. Open to finish.`; }
  fillSummary(); refresh();
  const timer = setInterval(() => { if (!page.isConnected) { clearInterval(timer); return; } refresh(); }, 1000);
  parent.appendChild(page);
}
