/**
 * The AI + show-mode panel: type (or later, say) what you want, preview the
 * plan, run it, and hit STOP at any time. Works against the real dog or the
 * MuJoCo simulator through the same RobotPort.
 *
 * Safety UI rules:
 *  - STOP is always one tap: a big button in the sheet, and a floating one
 *    that stays on screen while a plan runs, even with the sheet closed.
 *  - Escape stops. Backgrounding the app stops. Touching the manual controls
 *    (App.aiInterrupt) stops.
 *  - By default a plan is previewed and needs a tap to run.
 */

import { loadAiSettings, saveAiSettings, clearAiSettings, maskKey, type AiSettings } from '../../ai/ai-settings';
import { createProvider, PRESETS, type LlmMessage } from '../../ai/llm';
import { planFromText } from '../../ai/planner';
import { PostureTracker, finalPostureOf } from '../../ai/posture';
import type { RobotPort } from '../../ai/robot-port';
import { ROUTINES, planForRoutine } from '../../ai/routines';
import { Sequencer, realEnv, type StepStatus } from '../../ai/sequencer';
import type { SimPort } from '../../ai/sim-adapter';
import { native } from '../../mobile/platform';
import { checklistState, confirmWithoutChecklist } from './ai-safety-page';
import { simSession, DEFAULT_SIM_URL, type ControlTarget } from '../../ai/sim-session';
import { VoiceController, recognitionCtor, type VoiceState } from '../../ai/voice';
import { createNativeRecognizer, nativeSpeech } from '../../ai/native-speech';
import { SimView, type SimHost, type HostEvent } from './sim-view';
import type { ShowController } from './show-mode-page';
import { describeStep, validatePlan, type PlanStep, type ValidPlan } from '../../ai/skills';
import { SPORT_CMD } from '../../protocol/topics';

type Target = ControlTarget;

const SPEAK_KEY = 'go2_ai_speak_v1';
const DESK_KEY = 'go2_ai_desk_v1';

const STYLE = `
.go2ai-stopfloat{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 96px);transform:translateX(-50%);z-index:12100;min-width:170px;height:58px;border-radius:29px;border:0;background:var(--pocket-danger);color:var(--pocket-danger-soft);font:800 20px inherit;letter-spacing:.08em;box-shadow:0 6px 22px #0006;display:none}
.go2ai-sheet{position:relative;width:100%;background:var(--pocket-surface);color:var(--pocket-ink);border:1px solid var(--pocket-line);border-radius:24px;padding:16px;font-size:16px;line-height:1.45;box-shadow:var(--pocket-shadow);margin-bottom:120px}
.go2ai-sheet *{box-sizing:border-box}
.go2ai-row{display:flex;gap:10px;align-items:center;margin:10px 0;flex-wrap:wrap}
.go2ai-title{font-weight:650;font-size:19px;flex:1}
.go2ai-sheet button{font:600 15px inherit;border-radius:14px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);padding:11px 15px;min-height:46px;cursor:pointer}
.go2ai-sheet button:disabled{opacity:.45;cursor:default}
.go2ai-sheet button.primary,.go2ai-sheet button.seg.on,.go2ai-sheet button.mic.on{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.go2ai-stop{position:sticky;top:8px;z-index:5;width:100%;height:56px;background:var(--pocket-danger)!important;border:0!important;color:var(--pocket-danger-soft)!important;font:800 21px inherit!important;letter-spacing:.08em;box-shadow:var(--pocket-shadow)}
.go2ai-sheet input[type=text],.go2ai-sheet input[type=password],.go2ai-sheet input:not([type]),.go2ai-sheet select{width:100%;font-size:16px;padding:11px 12px;border-radius:14px;border:1px solid var(--pocket-line);background:var(--pocket-bg);color:var(--pocket-ink)}
.go2ai-sheet input[type=checkbox]{width:22px;height:22px;accent-color:var(--pocket-accent)}
.go2ai-chip{font-size:13px;padding:4px 11px;border-radius:999px;background:var(--pocket-soft);color:var(--pocket-muted)}
.go2ai-chip.ok{color:var(--pocket-accent);font-weight:600}.go2ai-chip.bad{color:var(--pocket-danger);font-weight:600}
.go2ai-plan{background:var(--pocket-soft);border:1px solid var(--pocket-line);border-radius:18px;padding:12px 14px;margin:10px 0}
.go2ai-plan ol{margin:6px 0 0;padding-left:0;list-style:none}.go2ai-plan li{padding:3px 0}
.go2ai-plan .warn{color:var(--pocket-danger);font-size:13px}
.go2ai-routines{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
.go2ai-routines button{text-align:left}
.go2ai-routines small{display:block;font-weight:400;color:var(--pocket-muted);margin-top:3px}
.go2ai-log{background:var(--pocket-soft);border-radius:14px;padding:10px 12px;max-height:150px;overflow:auto;font-size:14px;color:var(--pocket-ink)}
.go2ai-log div{padding:1px 0}.go2ai-log .go{color:var(--pocket-accent);font-weight:600}.go2ai-log .sys{color:var(--pocket-muted)}
.go2ai-sheet label{font-size:13px;color:var(--pocket-muted);display:block;margin:10px 0 4px}
.go2ai-sheet label.inl{display:inline;margin:0;font-size:14px;color:var(--pocket-ink)}
.go2ai-sim{width:100%;height:240px;border:1px solid var(--pocket-line);border-radius:14px;background:var(--pocket-bg);pointer-events:none}
`;

const ICON: Record<StepStatus | 'pending', string> = { pending: '○', running: '▶', done: '✓', failed: '✕', stopped: '■' };

export class AiPanel {
  private floatStop = document.createElement('button');
  private sheet = document.createElement('div');
  private main = document.createElement('div');
  private settingsView = document.createElement('div');
  private mounted = false;
  private speaking = false;
  private voice: VoiceController;
  private micBtn = document.createElement('button');
  private wakeBox = document.createElement('input');
  private simView: SimView | null = null;
  /** Is the phone's microphone open for a spoken command (tap to talk or the wake word)? */
  isListening(): boolean { return this.voice.state !== 'off'; }
  /** Is the phone speaking Go's reply right now? */
  isSpeaking(): boolean { return this.speaking; }

  /** Set by the app: open the safety checklist screen. */
  openChecklist: (() => void) | null = null;
  private checkChip = document.createElement('button');
  private listeners = new Set<(e: HostEvent) => void>();
  private planSteps: Array<{ text: string; status: string }> = [];
  private emit(e: HostEvent): void { for (const l of this.listeners) { try { l(e); } catch { /* a view must never break the controller */ } } }
  private chip = document.createElement('span');
  private input = document.createElement('input');
  private sendBtn = document.createElement('button');
  private planBox = document.createElement('div');
  private logBox = document.createElement('div');
  private simFrameBox = document.createElement('div');

  private get target(): Target { return simSession.target; }
  private seq: Sequencer | null = null;
  private pending: ValidPlan | null = null;
  private planAbort: AbortController | null = null;
  private busy = false;
  private history: LlmMessage[] = [];
  private tracker = new PostureTracker();
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private stepEls: HTMLElement[] = [];
  private settings: AiSettings = loadAiSettings();
  /** Desk mode (default ON): no walking, turning or dancing, for greeting people. */
  private stationary = localStorage.getItem(DESK_KEY) !== '0';
  private deskBox = document.createElement('input');

  constructor(private readonly real: RobotPort) {
    if (!document.getElementById('go2ai-style')) {
      const st = document.createElement('style'); st.id = 'go2ai-style'; st.textContent = STYLE; document.head.appendChild(st);
    }
    this.floatStop.className = 'go2ai-stopfloat'; this.floatStop.textContent = 'STOP'; this.floatStop.setAttribute('aria-label', 'Stop');
    this.floatStop.addEventListener('click', () => this.stop('Stopped by user'));
    this.sheet.className = 'go2ai-sheet'; this.sheet.setAttribute('aria-label', 'AI control');
    this.buildMain();
    this.sheet.append(this.main, this.settingsView);
    this.settingsView.style.display = 'none';
    document.body.append(this.floatStop);
    this.voice = new VoiceController({
      onCommand: text => this.onVoiceCommand(text),
      onStop: () => { this.stop('Stopped by voice'); },
      onState: st => this.onVoiceState(st),
      onError: m => this.log('sys', m),
      isSpeaking: () => this.speaking,
    }, recognitionCtor() ?? (native ? createNativeRecognizer(nativeSpeech) as never : null));

    document.addEventListener('keydown', e => { if (e.key === 'Escape') this.stop('Stopped by user'); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop('The app went to the background'); });
    window.addEventListener('pagehide', () => this.stop('The app went to the background'));
    if (this.target === 'sim') this.ensureSim();
    simSession.unsupported = what => this.log('sys', `Simulator cannot do ${what}; pretending.`);
    simSession.onChange(() => { this.refreshTargetButtons(); this.refreshStatus(); this.tracker.reset(); });
  }

  /** Pull in the switches from the AI settings page. */
  private applyPrefs(): void {
    const on = (k: string, d: boolean): boolean => { const v = localStorage.getItem(k); return v === null ? d : v === '1'; };
    const desk = on('go2_ai_desk_v1', true);
    if (desk !== this.stationary) { this.stationary = desk; this.deskBox.checked = desk; this.clearPlan(); this.refreshRoutines(); this.emit({ t: 'desk', on: desk }); }
    this.settings = loadAiSettings();
    this.micBtn.style.display = on('go2_ai_tap_v1', true) ? '' : 'none';
    const wake = on('go2_ai_wake_v1', false);
    this.wakeBox.parentElement && (this.wakeBox.style.display = ''); // the row stays; the preference decides the start state
    if (wake && !this.wakeBox.checked && this.voice.supported) { this.setWake(true); }
    else if (!wake && this.wakeBox.checked) this.setWake(false);
  }

  /** Show the panel inside a page. */
  mount(parent: HTMLElement): void {
    this.applyPrefs();
    parent.appendChild(this.sheet); this.mounted = true; this.refreshStatus(); this.refreshRoutines(); this.updateFloat();
    if (!this.statusTimer) this.statusTimer = setInterval(() => { if (!this.sheet.isConnected) this.unmount(); else this.refreshStatus(); }, 1000);
  }

  /** Leave the page: a running plan is cancelled, listening stops. */
  unmount(): void {
    this.mounted = false;
    if (this.statusTimer) { clearInterval(this.statusTimer); this.statusTimer = null; }
    this.closeSimView(); this.voice.stop(); this.wakeBox.checked = false;
    if (this.seq?.running) this.stop('Left the AI screen');
    this.sheet.remove(); this.updateFloat();
  }

  /** App joystick hook: when the simulator is the target, sticks drive it instead of the real dog. */
  simStick(forward: number, turn: number): boolean {
    if (this.target !== 'sim') return false;
    this.ensureSim().drive(forward, turn); return true;
  }
  /** App action-bar hook: stand / sit go to the simulator when it is the target. */
  simSport(apiId: number): boolean {
    if (this.target !== 'sim') return false;
    this.ensureSim().sport(apiId); return true;
  }

  // ───────────── voice ─────────────
  private onVoiceState(st: VoiceState): void {
    this.emit({ t: 'voice', state: st });
    this.micBtn.classList.toggle('on', st === 'once' || st === 'armed');
    this.micBtn.textContent = st === 'once' ? 'Listening…' : st === 'armed' ? 'Go ahead…' : 'Talk';
    if (st === 'off') this.wakeBox.checked = false;
  }

  /** Heard something. Plans from voice run straight away only in desk mode (nothing walks); otherwise preview. */
  private onVoiceCommand(text: string): void {
    if (this.busy) { this.log('sys', `Busy, ignored: "${text}"`); return; }
    this.input.value = text;
    void this.submit(true);
  }

  /** Voice, shared by the page and the workspace. */
  private toggleMic(): void {
    if (this.voice.state === 'once') { this.voice.stop(); return; }
    this.setWake(false); this.voice.listenOnce();
  }
  private setWake(on: boolean): void {
    if (on && native) {      // the phone's own recognizer ends after every phrase (and beeps): no wake word in the installed app
      this.wakeBox.checked = false; this.log('sys', 'The wake word is not available in the installed app. Tap Talk instead.'); return;
    }
    this.wakeBox.checked = on;
    if (on) {
      this.voice.startWake();
      if (this.voice.supported) this.log('sys', 'Wake word on: say "Hey Go" or "Hi five", then your request. Say "stop" any time. Use it only in quiet rooms.');
    } else if (this.voice.state !== 'once') this.voice.stop();
  }

  /** What the Sim workspace uses to talk to this controller. */
  private host(): SimHost {
    return {
      routines: ROUTINES.map(r => ({ id: r.id, name: r.name, blurb: r.blurb })),
      routineBlocked: id => !planForRoutine(id, 'unknown', this.stationary).ok,
      desk: () => this.stationary, setDesk: on => this.setDesk(on),
      ask: text => { this.input.value = text; void this.submit(); },
      routine: id => this.startRoutine(id),
      mic: () => this.toggleMic(), wake: on => this.setWake(on),
      runPending: () => { void this.run(); }, cancelPlan: () => this.clearPlan(),
      subscribe: fn => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; },
    };
  }

  // ───────────── 3D simulator view ─────────────
  private openSimView(): void {
    if (this.seq?.running) { this.log('sys', 'Stop the current plan first.'); return; }
    this.setTarget('sim');
    this.closeSimView();
    const port = this.ensureSim();
    this.simView = new SimView({
      port, host: this.host(),
      onClose: () => this.closeSimView(),
      onGoto: (x, y) => this.gotoPoint(x, y),
      onManual: () => { if (this.seq?.running) this.stop('Manual control'); },
      onStop: () => this.stop('Stopped by user'),
      onReset: () => { if (this.seq?.running) this.stop('Reset'); port.reset(); this.tracker.reset(); },
      onPosture: kind => { if (this.seq?.running) this.stop('Manual control'); port.sport(kind === 'stand' ? SPORT_CMD.RecoveryStand : SPORT_CMD.Sit); },
    });
  }
  private closeSimView(): void {
    if (!this.simView) return;
    this.simView.destroy(); this.simView = null;
    if (this.seq?.running) this.stop('Closed the 3D view');
  }

  /** Tap-to-go: turn toward the spot and walk there, through the normal safety checks. */
  private gotoPoint(x: number, y: number): void {
    if (this.seq?.running) this.stop('New destination');
    const s = this.port().snapshot();
    if (s.x === undefined || s.y === undefined || s.yaw === undefined) { this.log('sys', 'Simulator pose not available yet.'); this.simView?.clearMarker(); return; }
    const dx = x - s.x, dy = y - s.y; const dist = Math.min(4, Math.hypot(dx, dy));
    if (dist < 0.3) { this.simView?.clearMarker(); return; }
    let turn = Math.atan2(dy, dx) - s.yaw; while (turn > Math.PI) turn -= 2 * Math.PI; while (turn < -Math.PI) turn += 2 * Math.PI;
    const deg = Math.abs(turn) * 180 / Math.PI;
    const steps: Array<Record<string, unknown>> = [];
    if (deg >= 15) steps.push({ skill: 'turn', degrees: deg, direction: turn > 0 ? 'left' : 'right' });
    for (let left = dist; left > 0.05; left -= 2) steps.push({ skill: 'walk', meters: Math.min(2, left) });
    const plan = validatePlan({ say: '', steps }, this.posture(), { stationary: false });
    if (!plan.ok) { this.log('sys', plan.errors.join(' ')); this.simView?.clearMarker(); return; }
    this.pending = plan; this.renderPlan(plan, true);
    void this.run().then(() => this.simView?.clearMarker());
  }

  /** Called by App when the user touches manual controls or the app suspends. */
  interrupt(reason: string): void {
    if (this.seq?.running) this.stop(reason);
  }

  // ───────────── port ─────────────
  private port(): RobotPort {
    if (this.target === 'sim') return this.ensureSim();
    return this.real;
  }
  private simUrl(): string { return simSession.url; }
  private ensureSim(): SimPort { return simSession.port(); }

  // ───────────── UI ─────────────
  private buildMain(): void {
    const head = el('div', 'go2ai-row');
    const title = el('div', 'go2ai-title'); title.textContent = 'Go · AI control';
    const gear = btn('Settings', () => this.showSettings(true));
    head.append(title, gear);

    const targetRow = el('div', 'go2ai-row');
    const real = btn('Real dog', () => this.setTarget('real'), 'seg');
    const sim = btn('Simulator', () => this.setTarget('sim'), 'seg');
    real.dataset.t = 'real'; sim.dataset.t = 'sim';
    this.chip.className = 'go2ai-chip';
    const simView = btn('Camera', () => this.toggleSimView());
    const sim3d = btn('3D view', () => this.openSimView(), 'primary');
    targetRow.append(real, sim, this.chip, sim3d, simView);

    this.deskBox.type = 'checkbox'; this.deskBox.checked = this.stationary; this.deskBox.style.width = 'auto'; this.deskBox.id = 'go2ai-desk';
    this.deskBox.addEventListener('change', () => this.setDesk(this.deskBox.checked));
    const deskLabel = document.createElement('label'); deskLabel.htmlFor = 'go2ai-desk'; deskLabel.style.margin = '0';
    deskLabel.textContent = 'Desk mode: stay in place (no walking, turning or dancing)';
    deskLabel.style.color = '#e8ecf2'; deskLabel.style.fontSize = '13px';
    const deskRow = el('div', 'go2ai-row'); deskRow.append(this.deskBox, deskLabel);

    const stop = btn('STOP', () => this.stop('Stopped by user'), 'go2ai-stop');
    stop.setAttribute('aria-label', 'Stop');

    const inRow = el('div', 'go2ai-row');
    this.input.type = 'text'; this.input.placeholder = 'e.g. walk forward then sit'; this.input.maxLength = 300;
    this.input.setAttribute('aria-label', 'What should the dog do?');
    this.input.addEventListener('keydown', e => { if (e.key === 'Enter') void this.submit(); });
    this.sendBtn.textContent = 'Send'; this.sendBtn.className = 'primary';
    this.sendBtn.addEventListener('click', () => void this.submit());
    this.input.style.flex = '1'; this.input.style.width = 'auto';
    inRow.append(this.input, this.sendBtn);

    this.micBtn.type = 'button'; this.micBtn.className = 'mic'; this.micBtn.textContent = 'Talk';
    this.micBtn.setAttribute('aria-label', 'Talk to the dog');
    this.micBtn.addEventListener('click', () => this.toggleMic());
    this.wakeBox.type = 'checkbox'; this.wakeBox.id = 'go2ai-wake';
    this.wakeBox.addEventListener('change', () => this.setWake(this.wakeBox.checked));
    const wakeLabel = document.createElement('label'); wakeLabel.htmlFor = 'go2ai-wake'; wakeLabel.className = 'inl';
    wakeLabel.textContent = 'Wake word: "Hey Go" / "Hi five" (quiet rooms only)';
    const voiceRow = el('div', 'go2ai-row'); voiceRow.append(this.micBtn, this.wakeBox, wakeLabel);
    this.simFrameBox.style.display = 'none';
    const routinesTitle = el('div', 'go2ai-title'); routinesTitle.textContent = 'Show routines';
    const routines = el('div', 'go2ai-routines');
    for (const r of ROUTINES) {
      const b = document.createElement('button');
      b.innerHTML = '<span></span><small></small>';
      (b.firstChild as HTMLElement).textContent = r.name; (b.querySelector('small') as HTMLElement).textContent = r.blurb;
      b.dataset.routine = r.id;
      b.addEventListener('click', () => this.startRoutine(r.id));
      routines.appendChild(b);
    }
    this.logBox.className = 'go2ai-log';
    this.checkChip.type = 'button'; this.checkChip.style.cssText = 'width:100%;text-align:left;margin:4px 0 2px';
    this.checkChip.addEventListener('click', () => this.openChecklist?.());
    this.main.append(head, this.checkChip, targetRow, this.simFrameBox, deskRow, stop, inRow, voiceRow, this.planBox, routinesTitle, routines, this.logBox);
    this.refreshTargetButtons(); this.refreshRoutines();
    this.log('sys', 'Type a request or pick a routine. STOP (or Esc) cancels at any time.');
  }

  private setDesk(on: boolean): void {
    if (this.seq?.running) { this.deskBox.checked = this.stationary; this.log('sys', 'Stop the current plan before changing desk mode.'); return; }
    this.stationary = on; this.deskBox.checked = on; localStorage.setItem(DESK_KEY, on ? '1' : '0'); this.clearPlan(); this.refreshRoutines(); this.emit({ t: 'desk', on });
    this.log('sys', on ? 'Desk mode on: the dog stays in place.' : 'Desk mode OFF: walking, turning and dancing are allowed. Keep the area clear.');
  }

  /** Routines that would move the dog are disabled in desk mode. */
  private refreshRoutines(): void {
    this.sheet.querySelectorAll<HTMLButtonElement>('.go2ai-routines button').forEach(b => {
      const ok = planForRoutine(b.dataset.routine ?? '', 'unknown', this.stationary).ok;
      b.dataset.blocked = ok ? '' : '1'; b.disabled = !ok || this.busy; b.title = ok ? '' : 'Not available in desk mode';
    });
  }

  private refreshTargetButtons(): void {
    this.main.querySelectorAll<HTMLButtonElement>('button.seg').forEach(b => b.classList.toggle('on', b.dataset.t === this.target));
  }
  private refreshStatus(): void {
    this.refreshChecklistChip();
    const s = this.port().snapshot();
    const ok = s.connected && !s.estopped;
    this.chip.className = `go2ai-chip ${ok ? 'ok' : 'bad'}`;
    if (this.target === 'sim') this.chip.textContent = s.connected ? 'Simulator connected' : 'Simulator not running';
    else if (!s.connected) this.chip.textContent = 'Dog not connected';
    else if (s.estopped) this.chip.textContent = 'E-stop engaged';
    else this.chip.textContent = `Dog connected${s.batteryPercent > 0 ? ` · ${Math.round(s.batteryPercent)}%` : ''}`;
  }

  private setTarget(t: Target): void {
    if (this.seq?.running) { this.log('sys', 'Stop the current plan before switching.'); return; }
    if (t === 'sim' && !simSession.active) { void import('./sim-setup').then(m => m.startSim()); return; }
    simSession.set(t);
    this.tracker.reset(); this.clearPlan(); this.refreshTargetButtons(); this.refreshStatus();
    if (t === 'sim' && this.simFrameBox.style.display !== 'none') this.toggleSimView(true);
    if (t === 'sim') this.log('sys', `Simulator at ${this.simUrl()}. Start it with: python -m go2.service --port 8399 (or npm run sim:mock).`);
  }

  private toggleSimView(force?: boolean): void {
    if (native) { this.log('sys', 'The simulator camera picture needs a browser. Use the 3D view, or Drive with Sim on.'); return; }
    const show = force ?? this.simFrameBox.style.display === 'none';
    this.simFrameBox.innerHTML = '';
    this.simFrameBox.style.display = show ? 'block' : 'none';
    if (show) {
      const f = document.createElement('iframe'); f.className = 'go2ai-sim'; f.tabIndex = -1; f.title = 'Simulator view';
      f.src = `${this.simUrl().replace(/\/+$/, '')}/`;
      this.simFrameBox.appendChild(f);
    }
  }

  private log(kind: 'you' | 'go' | 'sys', text: string): void {
    this.emit({ t: 'log', kind, text });
    const d = document.createElement('div'); d.className = kind;
    d.textContent = (kind === 'you' ? 'You: ' : kind === 'go' ? 'Go: ' : '') + text;
    this.logBox.appendChild(d);
    while (this.logBox.childElementCount > 40) this.logBox.firstElementChild?.remove();
    this.logBox.scrollTop = this.logBox.scrollHeight;
  }

  private speak(text: string): void {
    try {
      if (localStorage.getItem(SPEAK_KEY) === '0' || !text || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; u.pitch = 1.2;
      this.speaking = true;
      const done = (): void => { setTimeout(() => { this.speaking = false; }, 500); };
      u.onend = done; u.onerror = done;
      window.speechSynthesis.speak(u);
    } catch { this.speaking = false; }
  }

  // ───────────── plan flow ─────────────
  private setBusy(b: boolean): void {
    this.emit({ t: 'busy', busy: b });
    this.busy = b; this.input.disabled = b; this.sendBtn.disabled = b;
    this.sheet.querySelectorAll<HTMLButtonElement>('.go2ai-routines button').forEach(x => { x.disabled = b || x.dataset.blocked === '1'; });
    this.updateFloat();
  }

  /** The floating STOP shows whenever a plan is running, on any screen. */
  /** Show mode has its own big STOP, so the floating one is hidden there. */
  hideFloatStop = false;

  private updateFloat(): void {
    const running = this.seq !== null;
    this.floatStop.style.display = running && !this.hideFloatStop ? 'block' : 'none';
  }

  private clearPlan(): void { this.pending = null; this.planBox.innerHTML = ''; this.stepEls = []; this.planSteps = []; this.emit({ t: 'plan', steps: [], canRun: false }); }

  private posture() { return this.tracker.effective(this.port().snapshot().posture, Date.now()); }

  private async submit(viaVoice = false): Promise<void> {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.settings = loadAiSettings();
    let provider;
    try { provider = createProvider(this.settings.provider); } catch (e) {
      this.log('sys', e instanceof Error ? e.message : 'AI is not set up.'); this.showSettings(true); return;
    }
    this.input.value = ''; this.log('you', text); this.clearPlan(); this.setBusy(true);
    this.planAbort = new AbortController();
    const snap = this.port().snapshot();
    const res = await planFromText(provider, text, { posture: this.posture(), batteryPercent: snap.batteryPercent, history: this.history, stationary: this.stationary }, this.planAbort.signal);
    this.planAbort = null;
    this.setBusy(false);
    if (!res.ok) { this.log('sys', res.message); return; }
    this.history.push({ role: 'user', content: text }, { role: 'assistant', content: res.assistantNote });
    if (this.history.length > 16) this.history.splice(0, this.history.length - 16);
    this.handlePlan(res.plan, false, viaVoice && this.stationary);
  }

  /** What Show mode uses: one-tap routines, a STOP that always halts, the same checks as everything else. */
  showController(): ShowController {
    const h = this.host();
    return {
      routines: h.routines, routineBlocked: h.routineBlocked, desk: h.desk, setDesk: h.setDesk, mic: h.mic, subscribe: h.subscribe,
      quick: id => this.quickRoutine(id),
      stopAlways: reason => { this.stop(reason); try { const p = this.port(); p.drive(0, 0); p.stopMove(); } catch { /* ignore */ } },
      micSupported: () => this.voice.supported,
      runPending: h.runPending, cancelPlan: h.cancelPlan,
    };
  }

  /** Run a routine straight away (the real dog's checklist question still applies in run()). */
  private quickRoutine(id: string): void {
    if (this.busy || this.seq?.running) return;
    this.clearPlan();
    const plan = planForRoutine(id, this.posture(), this.stationary);
    if (!plan.ok) { this.log('sys', plan.errors.join(' ')); return; }
    if (plan.say) { this.log('go', plan.say); this.speak(plan.say); }
    this.pending = plan; this.renderPlan(plan, false);
    void this.run();
  }

  private startRoutine(id: string): void {
    if (this.busy) return;
    this.clearPlan();
    const plan = planForRoutine(id, this.posture(), this.stationary);
    if (!plan.ok) { this.log('sys', plan.errors.join(' ')); return; }
    this.handlePlan(plan, true);
  }

  private handlePlan(plan: ValidPlan, isRoutine = false, forceRun = false): void {
    if (plan.say) { this.log('go', plan.say); this.speak(plan.say); }
    if (plan.steps.length === 0) return;
    this.pending = plan;
    this.renderPlan(plan, false);
    if (forceRun || (this.settings.autoRun && !isRoutine)) void this.run();
  }

  private renderPlan(plan: ValidPlan, running: boolean): void {
    this.planSteps = plan.steps.map(st => ({ text: describeStep(st), status: 'pending' }));
    this.emit({ t: 'plan', steps: this.planSteps, canRun: !running });
    this.planBox.innerHTML = '';
    const box = el('div', 'go2ai-plan');
    const head = el('div', ''); head.textContent = `Plan · about ${Math.max(1, Math.round(plan.estimatedMs / 1000))} s`;
    head.style.fontWeight = '700';
    const ol = document.createElement('ol'); this.stepEls = [];
    plan.steps.forEach((s, i) => {
      const li = document.createElement('li'); li.dataset.i = String(i);
      li.textContent = `${ICON.pending} ${describeStep(s)}`; ol.appendChild(li); this.stepEls.push(li);
    });
    box.append(head, ol);
    for (const w of plan.warnings) { const d = el('div', 'warn'); d.textContent = w; box.appendChild(d); }
    if (!running) {
      const row = el('div', 'go2ai-row');
      const runB = btn('Run', () => void this.run(), 'primary');
      const cancel = btn('Cancel', () => this.clearPlan());
      row.append(runB, cancel); box.appendChild(row);
    }
    this.planBox.appendChild(box);
  }

  private markStep(i: number, s: PlanStep, st: StepStatus | 'pending', detail?: string): void {
    if (this.planSteps[i]) { this.planSteps[i] = { text: `${describeStep(s)}${detail ? ` — ${detail}` : ''}`, status: st }; this.emit({ t: 'plan', steps: this.planSteps, canRun: false }); }
    const li = this.stepEls[i]; if (!li) return;
    li.textContent = `${ICON[st]} ${describeStep(s)}${detail ? ` — ${detail}` : ''}`;
    if (st === 'failed') li.style.color = '#ff8a80'; else if (st === 'stopped') li.style.color = '#ffcc80'; else if (st === 'done') li.style.color = '#7ddc8a';
  }

  /** What the checklist can see about the real dog right now. */
  private checklistNow(): { ready: boolean; pending: string[]; done: number; total: number } {
    const r = this.real.snapshot();
    return checklistState({ usingSim: simSession.active, connected: r.connected, dogBattery: r.batteryPercent, estopped: r.estopped });
  }

  private refreshChecklistChip(): void {
    if (simSession.active) { this.checkChip.textContent = 'Safety checklist: using the simulator'; return; }
    const c = this.checklistNow();
    this.checkChip.textContent = c.ready ? 'Safety checklist: ready ✓' : `Safety checklist: ${c.done} of ${c.total} done. Tap to open.`;
  }

  private async run(): Promise<void> {
    if (!this.pending || this.seq?.running) return;
    if (!simSession.active) {      // the real dog: ask once if the checklist is unfinished
      const c = this.checklistNow();
      if (!c.ready) {
        const choice = await confirmWithoutChecklist(c.pending);
        if (choice === 'open') { this.openChecklist?.(); return; }
        if (choice === 'cancel') { this.clearPlan(); return; }
      }
    }
    if (!this.pending || this.seq?.running) return;
    const port = this.port();
    // Posture may have changed since the preview: re-validate against the live state.
    const fresh = validatePlan(this.pending.source, this.posture(), { stationary: this.stationary });
    if (!fresh.ok) { this.log('sys', fresh.errors.join(' ')); this.clearPlan(); return; }
    this.pending = null;
    this.renderPlan(fresh, true);
    this.seq = new Sequencer(port, realEnv, {
      onStep: (i, s, st, d) => this.markStep(i, s, st, d),
    });
    this.setBusy(true);
    const res = await this.seq.run(fresh);
    this.seq = null;
    this.tracker.noteRun(finalPostureOf(fresh.steps), res.status === 'completed', Date.now());
    this.setBusy(false);
    if (res.status === 'completed') this.log('sys', 'Done.');
    else this.log('sys', `${res.status === 'stopped' ? 'Stopped' : 'Failed'}: ${res.reason ?? ''}`);
  }

  /** Always safe to call. */
  stop(reason: string): void {
    this.planAbort?.abort();
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    if (this.seq) this.seq.stop(reason);
    else if (this.mounted || this.floatStop.style.display === 'block') {
      // Not running a plan: still send a harmless halt so the button always does something.
      const p = this.port();
      try { p.drive(0, 0); p.stopMove(); } catch { /* ignore */ }
    }
  }

  // ───────────── settings ─────────────
  private showSettings(on: boolean): void {
    this.main.style.display = on ? 'none' : '';
    this.settingsView.style.display = on ? '' : 'none';
    if (on) this.buildSettings();
  }

  private buildSettings(): void {
    const v = this.settingsView; v.innerHTML = '';
    const s = loadAiSettings(); this.settings = s;
    const head = el('div', 'go2ai-row'); const title = el('div', 'go2ai-title'); title.textContent = 'AI settings';
    head.append(title, btn('Back', () => { this.showSettings(false); }));

    const preset = document.createElement('select');
    for (const p of PRESETS) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.label; preset.appendChild(o); }
    preset.value = PRESETS.some(p => p.id === s.presetId) ? s.presetId : 'anthropic';
    const note = el('div', 'go2ai-chip');
    const key = document.createElement('input'); key.type = 'password'; key.autocomplete = 'off'; key.placeholder = s.provider.apiKey ? `saved: ${maskKey(s.provider.apiKey)} (leave blank to keep)` : 'API key';
    const model = document.createElement('input'); model.value = s.provider.model; model.placeholder = 'model name';
    const base = document.createElement('input'); base.value = s.provider.baseUrl ?? ''; base.placeholder = 'https://…/v1';
    const sim = document.createElement('input'); sim.value = this.simUrl(); sim.placeholder = DEFAULT_SIM_URL;
    const auto = document.createElement('input'); auto.type = 'checkbox'; auto.checked = s.autoRun; auto.style.width = 'auto';
    const speak = document.createElement('input'); speak.type = 'checkbox'; speak.checked = localStorage.getItem(SPEAK_KEY) !== '0'; speak.style.width = 'auto';

    const applyPreset = (): void => {
      const p = PRESETS.find(x => x.id === preset.value)!;
      note.textContent = p.note; base.value = p.baseUrl; if (p.model) model.value = p.model; else if (p.id !== s.presetId) model.value = '';
      base.parentElement!.style.display = p.kind === 'anthropic' ? 'none' : '';
    };
    const field = (label: string, input: HTMLElement): HTMLElement => { const d = el('div', ''); const l = document.createElement('label'); l.textContent = label; d.append(l, input); return d; };
    const baseField = field('Server address', base);
    const check = (label: string, input: HTMLInputElement): HTMLElement => { const d = el('div', 'go2ai-row'); const l = document.createElement('label'); l.style.margin = '0'; l.textContent = label; d.append(input, l); return d; };

    const collect = (): AiSettings => {
      const p = PRESETS.find(x => x.id === preset.value)!;
      return { presetId: p.id, autoRun: auto.checked,
        provider: { kind: p.kind, apiKey: key.value.trim() || s.provider.apiKey, model: model.value.trim(), baseUrl: base.value.trim() } };
    };
    const status = el('div', 'go2ai-log'); status.style.marginTop = '8px';
    const say = (t: string): void => { status.textContent = t; };
    const save = btn('Save', () => {
      const next = collect();
      if (next.provider.kind === 'anthropic') next.provider.baseUrl = '';
      saveAiSettings(next); this.settings = next;
      localStorage.setItem(SPEAK_KEY, speak.checked ? '1' : '0');
      const url = sim.value.trim() || DEFAULT_SIM_URL;
      if (url !== this.simUrl()) simSession.setUrl(url);
      key.value = ''; key.placeholder = next.provider.apiKey ? `saved: ${maskKey(next.provider.apiKey)} (leave blank to keep)` : 'API key';
      say('Saved.');
    }, 'primary');
    const test = btn('Test', () => {
      void (async () => {
        try {
          const next = collect(); if (next.provider.kind === 'anthropic') next.provider.baseUrl = '';
          say('Asking the AI to say hello…');
          const r = await planFromText(createProvider(next.provider), 'Say hello in five words. Do not move.', { posture: 'unknown', batteryPercent: 0, history: [] });
          say(r.ok ? `Works. It said: "${r.plan.say || '(nothing)'}"` : r.message);
        } catch (e) { say(e instanceof Error ? e.message : 'Test failed.'); }
      })();
    });
    const forget = btn('Forget key', () => { clearAiSettings(); this.settings = loadAiSettings(); key.value = ''; key.placeholder = 'API key'; say('Key removed from this device.'); });
    const row = el('div', 'go2ai-row'); row.append(save, test, forget);

    preset.addEventListener('change', applyPreset);
    v.append(head, field('Provider', preset), note, field('API key (stored only on this device)', key), field('Model', model), baseField,
      check('Run plans without asking first (not recommended)', auto), check('Speak replies out loud on this device', speak),
      field('Simulator address', sim), row, status);
    applyPreset();
    model.value = s.provider.model || model.value;
    base.value = s.provider.baseUrl || base.value;
  }
}

function el(tag: string, cls: string): HTMLElement { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
function btn(text: string, on: () => void, cls = ''): HTMLButtonElement {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (cls) b.className = cls; b.addEventListener('click', on); return b;
}
