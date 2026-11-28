import { renderHome, renderTools } from '../mobile/home';
import { preview } from '../mobile/platform';
import type { PocketDeps } from '../ai/pocket-adapter';
import { simSession } from '../ai/sim-session';
import { SimStage } from './components/sim-stage';
import { SimMapper } from './components/sim-minimap';
import { StatusHud } from './components/status-hud';
import { LevelMeter } from './audio-level';
import type { HudData } from '../ai/hud-model';
import { showSimSetup, startSim, waitForSim } from './components/sim-setup';
import { prepareRobotNetwork, releaseRobotNetwork, wifiSettings } from '../mobile/native-device';
import type { ConnectionMode, ConnectionCallbacks, ConnectionConfig, ConnectionState, DataChannelMessage } from '../types';
import { ConnectionPanel } from './connection-panel';
import { Joystick } from './components/joystick';
import { GamepadManager } from './components/gamepad-manager';
import { NavBar } from './components/status-bar';
import { ActionBar, G1_STATE, g1ModeToState, r1ModeToState, go2DecodeState, go2McfSeedState,
  GO2_MCF_SEED_STATES, G1_STATE_API_ID, R1_FSM_ERRORS, type RobotAction } from './components/action-bar';
import { PipCamera } from './components/pip-camera';
import { playLiveVideo, clearLiveVideo } from './components/video-playback';
import { DriveViewport } from './components/drive-viewport';
import { TrickOrTreat } from './trick-or-treat';
import { EmergencyStop, type InputSource } from './components/side-buttons';
import { SettingsDrawer } from './components/settings-drawer';
import { StatusPage } from './components/status-page';
import { ServicesPage, type ServiceEntry } from './components/services-page';
import { SettingsPage, type SettingsState } from './components/settings-page';
import { GO2_AUDIO_API, G1_AUDIO_API } from './components/audio-player';
import { MappingPage } from './components/mapping-page';
import { TeachingPage, type TeachAction } from './components/teaching-page';
import { AccountPage } from './components/account-page';
import { BtStatusIcon, type BluetoothStatus } from './components/bt-status-icon';
import { BtPage } from './components/bt-page';
import { AppSettingsPage } from './components/app-settings-page';
import { log } from './logger';
import { ThemeToggle } from './components/theme-toggle';
import { AccountStatusIcon } from './components/account-status-icon';
import { btBackend } from '../api/bt-backend';
import { cloudApi, isG1Family } from '../api/unitree-cloud';
import { theme } from './theme';
import { connectLocal } from '../connection/local-connector';
import { promptAesKey } from './components/aes-key-prompt';
import { connectRemote, loginWithEmail } from '../connection/remote-connector';
import { DataChannelHandler } from '../protocol/data-channel';
import { RTC_TOPIC, SPORT_CMD, DATA_CHANNEL_TYPE, G1_TEACH_API, G1_SPORT_DAMP } from '../protocol/topics';
import { ErrorStore } from '../protocol/error-store';
import { ErrorsBadge } from './components/errors-badge';
import { ErrorToastHost } from './components/error-toast';
import { ErrorsPage } from './components/errors-page';
import { AudioRecorder, convertFileToWav } from './audio-recorder';
import type { WebRTCConnection } from '../connection/webrtc';
import type { Scene3D } from './scene/scene';


type Screen = 'landing' | 'connection' | 'hub' | 'control' | 'ai' | 'ai-ask' | 'ai-check' | 'show' | 'sim-map' | 'status' | 'services' | 'settings' | 'app-settings' | 'mapping' | 'account' | 'bt' | 'errors' | 'teaching' | 'tools';

/** Translate raw connector errors into user-facing messages. The G1
 *  RockChip accepts a single WebRTC client at a time — 429 on con_ing
 *  almost always means the Unitree app or a previous browser tab is
 *  still holding the session. 504 fires while the FSM is mid-transition.
 *  Anything else is passed through verbatim. */
function friendlyConnectError(raw: string): string {
  if (/HTTP 429/.test(raw)) {
    return 'Robot busy: another WebRTC client is already connected. Close the Unitree app (or any other tab connected to this robot), wait ~5 seconds, then retry.';
  }
  if (/HTTP 504/.test(raw)) {
    return 'Robot is mid-transition (504 from RockChip). Wait a few seconds for the FSM to settle, then retry.';
  }
  if (/HTTP 403/.test(raw)) {
    return 'Robot refused the connection (403). Check the serial number and AES key.';
  }
  if (/Device rejected/i.test(raw)) {
    return 'Robot rejected the connection — another client may be connected.';
  }
  return raw;
}

// Robot temperatures are transported as signed bytes but often arrive as
// unsigned (0-255). The official webview reinterprets anything > 127 as
// negative (x - 256) — matches index-CtgArt9k.js m(x). Keeps sub-zero
// readings correct and clamps garbage frames.
function signByte(t: number): number {
  return t > 127 ? t - 256 : t;
}

export class App {
  private root: HTMLElement;
  private _screen: Screen = 'landing';
  private get currentScreen(): Screen { return this._screen; }
  private set currentScreen(screen: Screen) {
    this._screen = screen;
    queueMicrotask(() => window.dispatchEvent(new Event('go2-screen')));
  }
  get mobileScreen(): string { return this.currentScreen; }
  private connectionTab = 'home';
  get mobileTab(): string {
    const screen = this.currentScreen;
    if (screen === 'connection') return this.connectionTab;
    if (screen === 'landing' || screen === 'hub') return 'home';
    if (screen === 'sim-map') return 'mapping';
    return screen === 'control' || screen === 'mapping' ? screen : 'tools';
  }
  private mobileJoysticks: Joystick[] = [];

  /** Set by the AI panel: cancels a running AI plan when a human takes over or the app suspends. */
  aiInterrupt: ((reason: string) => void) | null = null;
  private ai: import('./components/ai-panel').AiPanel | null = null;

  // ── Simulator option on the Drive screen ──
  private simStage: SimStage | null = null;
  private simBar: HTMLElement | null = null;
  private simHooked = false;
  private simMapper: SimMapper | null = null;

  private ensureSimStyle(): void {
    if (document.getElementById('drive-sim-style')) return;
    const st = document.createElement('style'); st.id = 'drive-sim-style';
    st.textContent = `
.drive-sim-stage{position:absolute;inset:0;z-index:0}
.control-screen.sim-on .video-bg-fullscreen,.control-screen.sim-on .noise-bg-fullscreen,.control-screen.sim-on #three-canvas,.control-screen.sim-on .pip-camera{display:none!important}
.pocket-sim-bar{position:absolute;left:50%;transform:translateX(-50%);bottom:max(96px,calc(env(safe-area-inset-bottom,0px) + 96px));z-index:6;display:flex;flex-wrap:nowrap;gap:1px;align-items:center;padding:5px 6px;border-radius:24px;width:max-content;max-width:calc(100% - 410px);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;scroll-snap-type:x proximity;touch-action:pan-x;background:color-mix(in srgb,var(--pocket-surface) 72%,transparent);border:1px solid color-mix(in srgb,var(--pocket-line) 80%,transparent);box-shadow:0 8px 24px -10px rgba(0,0,0,.45),inset 0 1px 0 color-mix(in srgb,#fff 35%,transparent);-webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);pointer-events:auto;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 12px),transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 12px),transparent 100%)}
.pocket-sim-bar::-webkit-scrollbar{display:none}
.pocket-sim-bar button{flex:0 0 auto;scroll-snap-align:center;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:50px;height:52px;padding:0;border-radius:16px;border:0;background:transparent;color:var(--pocket-ink);font-family:inherit;box-shadow:none;cursor:pointer;transition:background .15s,transform .1s}
.pocket-sim-bar button:active{transform:scale(.94)}
.pocket-sim-bar button svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.pocket-sim-bar button .dl{font-weight:650;font-size:10px;line-height:1;font-family:inherit;letter-spacing:.01em;white-space:nowrap;opacity:.85}
.pocket-sim-bar button.on{background:var(--pocket-accent);color:var(--pocket-on-accent);box-shadow:0 4px 14px -4px color-mix(in srgb,var(--pocket-accent) 70%,transparent)}
.pocket-sim-bar button.voice-talk{width:58px;height:56px;border-radius:20px;background:color-mix(in srgb,var(--pocket-accent) 16%,transparent);color:var(--pocket-accent)}
.pocket-sim-bar button.voice-talk.on{background:var(--pocket-accent);color:var(--pocket-on-accent);animation:dockpulse 1.4s ease-out infinite}
@keyframes dockpulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--pocket-accent) 55%,transparent)}100%{box-shadow:0 0 0 14px transparent}}
.pocket-sim-bar button.voice-speak:not(.on){opacity:.6}
.pocket-sim-bar.hidden{display:none!important}
.pocket-dock-handle{position:absolute;left:50%;transform:translateX(-50%);bottom:max(166px,calc(env(safe-area-inset-bottom,0px) + 166px));z-index:7;width:44px;height:22px;border-radius:12px;border:1px solid rgba(255,255,255,.13);background:rgba(14,30,35,.62);color:#eaf4f0;display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
.pocket-dock-handle svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;transition:transform .2s}
.pocket-dock-handle.shut{bottom:max(100px,calc(env(safe-area-inset-bottom,0px) + 100px))}
.pocket-dock-handle.shut svg{transform:rotate(180deg)}
.pocket-sim-bar .sim-only{display:none!important}
.control-screen.sim-on .pocket-sim-bar .sim-only{display:flex!important}
.control-screen.sim-on .battery-icon,.control-screen.sim-on .motor-temp-label,.control-screen.sim-on .net-type-label,.control-screen.sim-on .nav-bar-right .nav-divider{display:none!important}
@media (max-width:700px){.pocket-sim-bar{max-width:calc(100% - 20px);bottom:max(190px,calc(env(safe-area-inset-bottom,0px) + 190px))}}
.pocket-sim-bar .sep{flex:0 0 1px;align-self:stretch;margin:6px 2px;background:var(--pocket-line)}
.pocket-voice-hud{position:absolute;left:50%;transform:translateX(-50%);bottom:max(152px,calc(env(safe-area-inset-bottom,0px) + 152px));z-index:7;width:min(560px,calc(100% - 370px));border-radius:18px;padding:10px 14px;background:color-mix(in srgb,var(--pocket-surface) 90%,transparent);border:1px solid var(--pocket-line);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:var(--pocket-ink);font-size:14px;line-height:1.35;pointer-events:auto;box-shadow:var(--pocket-shadow)}
.pocket-voice-hud .vh-you{color:var(--pocket-muted);font-size:13px}
.pocket-voice-hud .vh-go{font-weight:650;font-size:16px}
.pocket-voice-hud .vh-steps{margin-top:4px;color:var(--pocket-muted);font-size:13px}
.pocket-voice-hud .vh-row{display:flex;gap:8px;margin-top:8px}
.pocket-voice-hud button{min-height:38px;padding:6px 14px;border-radius:12px;border:1px solid var(--pocket-line);background:var(--pocket-soft);color:var(--pocket-ink);font-weight:650;font-size:14px;font-family:inherit;cursor:pointer}
.pocket-voice-hud button.go{background:var(--pocket-accent);color:var(--pocket-on-accent);border-color:var(--pocket-accent)}
.pocket-voice-hud .vh-x{position:absolute;right:6px;top:4px;min-height:30px;padding:2px 9px;border:0;background:transparent;color:var(--pocket-muted)}
.pocket-sim-info{position:absolute;left:50%;transform:translateX(-50%);top:72px;z-index:6;font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.02em;color:var(--pocket-ink);background:color-mix(in srgb,var(--pocket-surface) 55%,transparent);border:1px solid color-mix(in srgb,var(--pocket-line) 70%,transparent);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);border-radius:999px;padding:5px 11px;pointer-events:none;display:none;white-space:nowrap}
.control-screen.sim-on .pocket-sim-info{display:block}
`;
    document.head.appendChild(st);
  }

  /** The Drive screen's strip: Sim, Talk, Speak, and (with Sim on) Lidar / camera / map / scene / reset. Scrolls sideways. */
  private setDockLabel: ((b: HTMLElement, text: string) => void) | null = null;

  private buildSimBar(): void {
    if (!this.controlUi) return;
    this.ensureSimStyle();
    const bar = document.createElement('div'); bar.className = 'pocket-sim-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Simulator and voice controls');
    bar.addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { bar.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    const ICON: Record<string, string> = {
      'sim-toggle': '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
      'voice-talk': '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
      'voice-speak': '<path d="m11 5-5 4H3v6h3l5 4z"/><path d="M15 9.2a4 4 0 0 1 0 5.6M18 6.6a8 8 0 0 1 0 10.8"/>',
      'sim-lidar': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12 18.4 5.6"/>',
      'sim-eyes': '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
      'sim-view': '<rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="m15.5 10.5 6-3v9l-6-3z"/>',
      'sim-map-btn': '<path d="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
      'sim-scene-btn': '<path d="m3 18 5.5-8 4 5 3-3.5L21 18z"/><circle cx="17" cy="7" r="2"/>',
      'sim-reset': '<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v4.5h4.5"/>',
    };
    const mk = (label: string, cls: string, onClick: () => void, aria?: string): HTMLButtonElement => {
      const b = document.createElement('button'); b.type = 'button'; b.className = cls; if (aria) b.setAttribute('aria-label', aria);
      const key = cls.split(' ')[0];
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[key] ?? ''}</svg><span class="dl"></span>`;
      (b.querySelector('.dl') as HTMLElement).textContent = label;
      b.addEventListener('click', onClick); return b;
    };
    const setLabel = (b: HTMLElement, text: string): void => { const l = b.querySelector('.dl'); if (l) l.textContent = text; };
    this.setDockLabel = setLabel;
    const sim = (cls: string, label: string, fn: () => void, aria?: string): HTMLButtonElement => { const b = mk(label, `${cls} sim-only`, fn, aria); return b; };

    const toggle = mk('Sim', 'sim-toggle', () => { if (simSession.active) simSession.set('real'); else void startSim(); }, 'Drive the simulator instead of the robot');
    const talk = mk('Talk', 'voice-talk', () => { void this.loadAi().then(ai => { this.hookVoiceHud(ai); ai.showController().mic(); }); }, 'Tap to speak a command');
    const speakOn = (): boolean => localStorage.getItem('go2_ai_speak_v1') !== '0';
    const speak = mk('', 'voice-speak', () => {
      localStorage.setItem('go2_ai_speak_v1', speakOn() ? '0' : '1'); paintSpeak();
      if (!speakOn()) { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }
    }, 'Go speaks its replies out loud on this phone');
    const paintSpeak = (): void => { setLabel(speak, speakOn() ? 'Speak' : 'Muted'); speak.classList.toggle('on', speakOn()); };
    paintSpeak();
    const sep = document.createElement('span'); sep.className = 'sep sim-only';
    const lidar = sim('sim-lidar', 'Lidar', () => { lidar.classList.toggle('on', !!this.simStage?.setLidar(!this.simStage.lidarOn)); });
    const eyes = sim('sim-eyes', 'Eyes', () => { eyes.classList.toggle('on', !!this.simStage?.setEyes(!this.simStage.eyesOn)); }, "See through the dog's own camera");
    const view = sim('sim-view', 'Chase', () => { const m = this.simStage?.cycleCam(); if (m) setLabel(view, `${m[0].toUpperCase()}${m.slice(1)}`); }, 'Camera view');
    const mapBtn = sim('sim-map-btn', 'Map', () => {
      if (this.simMapper) { this.simMapper.destroy(); this.simMapper = null; mapBtn.classList.remove('on'); return; }
      const m = new SimMapper(simSession.port(), () => mapBtn.classList.remove('on'));
      this.simMapper = m; this.controlUi?.appendChild(m.el); mapBtn.classList.add('on');
      void m.start(this.simStage?.bounds ?? [-3.5, -3, 5.5, 3.5]).then(ok => { if (!ok) mapBtn.classList.remove('on'); });
    }, 'Auto-map the room');
    const sceneBtn = sim('sim-scene-btn', 'Scene', () => {
      void import('./components/sim-world-picker').then(m => m.pickWorld(simSession.port())).then(name => {
        if (!name) return;
        if (this.simMapper) { this.simMapper.destroy(); this.simMapper = null; mapBtn.classList.remove('on'); }
        void this.simStage?.reloadWorld();
      });
    }, 'Change scene');
    const reset = sim('sim-reset', 'Reset', () => { simSession.port().reset(); this.simStage?.clearTrail(); });
    bar.append(toggle, talk, speak, sep, lidar, eyes, view, mapBtn, sceneBtn, reset);
    const info = document.createElement('div'); info.className = 'pocket-sim-info'; info.id = 'pocket-sim-info';
    const handle = document.createElement('button'); handle.type = 'button'; handle.className = 'pocket-dock-handle';
    handle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    const paintHandle = (): void => { const shut = localStorage.getItem('go2_dock_hidden_v1') === '1'; bar.classList.toggle('hidden', shut); handle.classList.toggle('shut', shut); handle.setAttribute('aria-label', shut ? 'Show the controls bar' : 'Hide the controls bar'); handle.title = handle.getAttribute('aria-label') ?? ''; };
    handle.addEventListener('click', () => { try { localStorage.setItem('go2_dock_hidden_v1', localStorage.getItem('go2_dock_hidden_v1') === '1' ? '0' : '1'); } catch { /* ignore */ } paintHandle(); });
    paintHandle();
    this.controlUi.append(bar, handle, info); this.simBar = bar;
    if (!this.simHooked) { this.simHooked = true; simSession.onChange(() => this.applySimMode()); }
  }

  // ── Status HUD: tiny icons across the top of the Drive view ──
  private hud: StatusHud | null = null;
  private lastLed: { color: string; blink: boolean } | 'off' | null = null;
  private hudSeen = { volume: false, lamp: false, avoid: false };
  private hudChecklist: ((b: { usingSim: boolean; connected: boolean; dogBattery: number; estopped: boolean }) => { ready: boolean }) | null = null;

  private hudData(): HudData {
    const sim = simSession.active;
    const connected = sim ? simSession.port().snapshot().connected : !preview && !!this.dataHandler && !!this.webrtc;
    const battery = this.robotState.batteryPercent > 0 ? this.robotState.batteryPercent : null;
    return {
      mode: sim ? 'sim' : 'robot', connected, battery: sim ? null : battery, estopped: this.emergencyStopped,
      lamp: !sim && this.hudSeen.lamp ? this.settingsState.brightness : null,
      led: sim ? null : this.lastLed,
      volume: !sim && this.hudSeen.volume ? this.settingsState.volume : null,
      lidar: sim ? !!this.simStage?.lidarOn : connected ? this.settingsState.lidarOn : null,
      avoid: !sim && this.hudSeen.avoid ? this.settingsState.radarOn : null,
      desk: localStorage.getItem('go2_ai_desk_v1') !== '0',
      speak: localStorage.getItem('go2_ai_speak_v1') !== '0',
      listening: !!this.ai?.isListening(),
      mic: this.ai?.isListening() ? 'listening' : this.pttActive ? 'ptt' : this.audioMonitorActive ? 'dog' : 'off',
      sound: this.soundNow(),
      checklistReady: sim ? null : this.hudChecklist?.({ usingSim: false, connected, dogBattery: this.robotState.batteryPercent, estopped: this.emergencyStopped })?.ready ?? null,
    };
  }

  private audioPlaying = false;
  private levelMeter: LevelMeter | null = null;
  private levelStream: MediaStream | null = null;

  /** What is coming out of a speaker right now, with a measured level when the dog's own audio is playing. */
  private soundNow(): HudData['sound'] {
    if (this.audioMonitorActive && this.audioEl?.srcObject) {
      const stream = this.audioEl.srcObject as MediaStream;
      if (this.levelStream !== stream) { this.levelMeter?.destroy(); this.levelMeter = new LevelMeter(stream); this.levelStream = stream; }
      const level = this.levelMeter?.read() ?? 0;
      return { active: level > 0.02, level, source: 'dog' };
    }
    if (this.audioPlaying) return { active: true, level: null, source: 'dog' };
    if (this.ai?.isSpeaking()) return { active: true, level: null, source: 'phone' };
    return { active: false, level: null, source: null };
  }

  private buildHud(): void {
    if (!this.controlUi) return;
    this.hud?.destroy();
    void import('./components/ai-safety-page').then(m => { this.hudChecklist = b => m.checklistState(b); });
    this.hud = new StatusHud(this.controlUi, () => this.hudData());
  }

  // ── Voice on the Drive screen: a small card with what you said, Go's reply, and the plan ──
  private voiceHud: HTMLElement | null = null;
  private voiceUnsub: (() => void) | null = null;
  private voiceHudTimer: ReturnType<typeof setTimeout> | null = null;

  private hookVoiceHud(ai: import('./components/ai-panel').AiPanel): void {
    if (this.voiceUnsub || !this.controlUi) return;
    ai.hideFloatStop = true;      // the Drive screen has its own stop controls
    const hud = document.createElement('div'); hud.className = 'pocket-voice-hud'; hud.hidden = true; hud.setAttribute('role', 'status');
    hud.innerHTML = '<button type="button" class="vh-x" aria-label="Close">×</button><div class="vh-you"></div><div class="vh-go"></div><div class="vh-steps"></div><div class="vh-row" hidden><button type="button" class="go" data-run>Run</button><button type="button" data-cancel>Cancel</button></div>';
    this.controlUi.appendChild(hud); this.voiceHud = hud;
    const q = (sel: string): HTMLElement => hud.querySelector(sel) as HTMLElement;
    const ctl = ai.showController();
    const show = (keep = false): void => { hud.hidden = false; if (this.voiceHudTimer) clearTimeout(this.voiceHudTimer); if (!keep) this.voiceHudTimer = setTimeout(() => { hud.hidden = true; }, 7000); };
    q('.vh-x').addEventListener('click', () => { hud.hidden = true; });
    q('[data-run]').addEventListener('click', () => ctl.runPending());
    q('[data-cancel]').addEventListener('click', () => { ctl.cancelPlan(); hud.hidden = true; });
    const talk = this.simBar?.querySelector<HTMLElement>('.voice-talk');
    this.voiceUnsub = ctl.subscribe(e => {
      switch (e.t) {
        case 'voice': if (talk) { this.setDockLabel?.(talk, e.state === 'once' ? 'Listening' : e.state === 'armed' ? 'Go ahead' : 'Talk'); talk.classList.toggle('on', e.state === 'once' || e.state === 'armed'); } break;
        case 'log':
          if (e.kind === 'you') { q('.vh-you').textContent = `You: ${e.text}`; q('.vh-go').textContent = ''; q('.vh-steps').textContent = 'Thinking…'; show(); }
          else if (e.kind === 'go') { q('.vh-go').textContent = e.text; show(); }
          else if (e.text && !/^Type a request/.test(e.text)) { q('.vh-steps').textContent = e.text; show(); }
          break;
        case 'plan': {
          const run = hud.querySelector<HTMLElement>('.vh-row')!; run.hidden = !e.canRun || e.steps.length === 0;
          const i = e.steps.findIndex(st => st.status === 'running');
          q('.vh-steps').textContent = e.steps.length ? (i >= 0 ? `Step ${i + 1} of ${e.steps.length}: ${e.steps[i].text}` : e.steps.map(st => st.text).join(' → ')) : '';
          if (e.steps.length) show(e.canRun);
          break;
        }
        case 'busy': break;
        case 'desk': break;
      }
    });
  }

  private teardownVoiceHud(): void {
    this.voiceUnsub?.(); this.voiceUnsub = null; this.voiceHud?.remove(); this.voiceHud = null;
    if (this.voiceHudTimer) { clearTimeout(this.voiceHudTimer); this.voiceHudTimer = null; }
    if (this.ai) this.ai.hideFloatStop = false;
  }

  /** The AI controller, created on first use (shared by the Ask screen, Show mode and Drive). */
  private async loadAi(): Promise<import('./components/ai-panel').AiPanel> {
    if (!this.ai) {
      const [{ AiPanel }, { createPocketPort }] = await Promise.all([import('./components/ai-panel'), import('../ai/pocket-adapter')]);
      if (!this.ai) {
        this.ai = new AiPanel(createPocketPort(this.aiPortDeps()));
        this.aiInterrupt = reason => this.ai?.interrupt(reason);
        this.ai.openChecklist = () => this.mobileNavigate('ai-check');
      }
    }
    return this.ai;
  }

  /** Show the simulator's world as the Drive screen's main view when the Simulator is selected. */
  private applySimMode(): void {
    const on = simSession.active && this.currentScreen === 'control' && !!this.controlUi;
    if (on && !this.simStage) {
      this.mobileSuspend();                         // let go of anything held on the real dog
      const host = document.createElement('div'); host.className = 'drive-sim-stage'; host.id = 'drive-sim-stage';
      this.root.insertBefore(host, this.controlUi);
      this.simStage = new SimStage(host, { port: simSession.port(), onInfo: t => { const i = document.getElementById('pocket-sim-info'); if (i) i.textContent = t; } });
      // Saved choice was Simulator but nothing answers: explain how to start it.
      void waitForSim(3000).then(ok => { if (!ok && simSession.active && this.currentScreen === 'control') void showSimSetup(); });
    } else if (!on && this.simStage) {
      simSession.port().drive(0, 0); this.destroySimStage();
    }
    this.root.classList.toggle('sim-on', on);
    this.simBar?.querySelector('.sim-toggle')?.classList.toggle('on', on);
  }

  private destroySimStage(): void {
    this.simMapper?.destroy(); this.simMapper = null;
    this.simStage?.destroy(); this.simStage = null;
    document.getElementById('drive-sim-stage')?.remove();
    this.root.classList.remove('sim-on');
  }

  /** The AI companion page: a module of the app, loaded on first use. */
  /** Maps with the Simulator selected: the dog maps the simulated room by itself. */
  private simMapPage: { destroy(): void } | null = null;
  private showSimMapScreen(): void {
    this.currentScreen = 'sim-map';
    this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    void import('./components/sim-map-page').then(({ renderSimMapPage }) => {
      if (this.currentScreen === 'sim-map') this.simMapPage = renderSimMapPage(this.root, t => this.mobileNavigate(t));
    }).catch(error => console.error('Simulator map failed to load', error));
  }

  /** Show mode: big buttons for the check-in desk. */
  private showPage: { destroy(): void } | null = null;
  private showShowScreen(): void {
    this.currentScreen = 'show';
    this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
    this.btStatusIcon?.setVisible(false); this.themeToggle?.setVisible(false);
    void (async () => {
      try {
        await this.loadAi();
        const [{ renderShowMode }, { checklistState }] = await Promise.all([import('./components/show-mode-page'), import('./components/ai-safety-page')]);
        if (this.currentScreen !== 'show' || !this.ai) return;
        const ai = this.ai; ai.hideFloatStop = true;
        const base = () => ({ usingSim: simSession.active, connected: simSession.active ? simSession.port().snapshot().connected : !preview && !!this.dataHandler && !!this.webrtc,
          dogBattery: this.robotState.batteryPercent, estopped: this.emergencyStopped });
        this.showPage = renderShowMode(this.root, {
          controller: ai.showController(),
          status: () => { const b = base(); return { usingSim: b.usingSim, connected: b.connected, battery: b.dogBattery, estopped: b.estopped }; },
          checklist: () => { const c = checklistState(base()); return { ready: c.ready, done: c.done, total: c.total }; },
          openChecklist: () => this.mobileNavigate('ai-check'),
          exit: () => this.mobileNavigate('ai'),
        });
      } catch (error) { console.error('Show mode failed to load', error); }
    })();
  }

  /** The safety checklist: automatic checks plus things you tick after doing them. */
  private showAiCheckScreen(): void {
    this.currentScreen = 'ai-check';
    this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    void import('./components/ai-safety-page').then(({ renderSafetyPage }) => {
      if (this.currentScreen !== 'ai-check') return;
      renderSafetyPage(this.root, {
        navigate: t => this.mobileNavigate(t),
        base: () => ({ usingSim: simSession.active, connected: !preview && !!this.dataHandler && !!this.webrtc,
          dogBattery: this.robotState.batteryPercent, estopped: this.emergencyStopped }),
      });
    }).catch(error => console.error('Safety checklist failed to load', error));
  }

  /** AI companion settings (the approved design): switches and provider, no emulator. */
  private showAiSettingsScreen(): void {
    this.currentScreen = 'ai';
    this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    void import('./components/ai-settings-page').then(({ renderAiSettings }) => {
      if (this.currentScreen === 'ai') renderAiSettings(this.root, t => this.mobileNavigate(t));
    }).catch(error => console.error('AI settings failed to load', error));
  }

  private showAiAskScreen(): void {
    this.currentScreen = 'ai-ask';
    this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    const page = document.createElement('main'); page.className = 'pocket-tools';
    page.innerHTML = '<div class="pocket-eyebrow">YOUR ROBOT, YOUR WORDS.</div><h1>Ask Go</h1><p class="pocket-subtitle">Type, talk, or pick a routine. Check the plan, then run it.</p>';
    this.root.appendChild(page);
    void (async () => {
      try {
        await this.loadAi();
        if (this.currentScreen === 'ai-ask' && this.ai) this.ai.mount(page);
      } catch (error) {
        console.error('AI companion failed to load', error);
        const msg = document.createElement('p'); msg.textContent = 'The AI companion could not load. Please reopen the app.'; page.appendChild(msg);
      }
    })();
  }
  /** Latest odometry/orientation/posture for the AI layer (from LF_SPORT_MOD_STATE). */
  private aiLive: { position?: number[]; quaternion?: number[]; go2State?: string; at?: number } = {};

  /** Callbacks the AI layer uses to drive the real dog through this app's existing request path. */
  aiPortDeps(): PocketDeps {
    return {
      isConnected: () => !preview && !!this.dataHandler && !!this.webrtc,
      isEstopped: () => this.emergencyStopped,
      sendSport: (apiId, param) => {
        if (this.emergencyStopped) return;
        this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, apiId, param, { label: `ai ${apiId}` });
      },
      setStick: (forward, turn) => {
        if (this.emergencyStopped) { this.joystickState = { lx: 0, ly: 0, rx: 0, ry: 0 }; return; }
        // forward on the left stick's Y, turn on the right stick's X: the same axes a person would use.
        this.joystickState = { lx: 0, ly: forward, rx: turn, ry: 0 };
        // The 20 Hz publisher (and its release ticks) only runs on the control screen.
        if (!this.joystickTimer) this.startJoystickLoop();
      },
      sendStopMove: () => {
        this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, SPORT_CMD.StopMove, '{}', { label: 'ai stop', priority: true });
      },
      state: () => ({
        batteryPercent: this.robotState.batteryPercent,
        position: this.aiLive.position,
        quaternion: this.aiLive.quaternion,
        poseAt: this.aiLive.at,
        go2State: this.aiLive.go2State,
      }),
    };
  }

  mobileSuspend(): void {
    this.aiInterrupt?.('Manual control or the app was suspended');
    this.trickOrTreat?.cancel();
    const wasControlling = this.joystickTimer !== null || this.activeSourceId !== null;
    this.joystickState = { lx: 0, ly: 0, rx: 0, ry: 0 };
    this.mobileJoysticks.forEach(j => j.release());
    if (wasControlling) {
      this.dataHandler?.publish(RTC_TOPIC.WIRELESS_CONTROLLER, { lx:0, ly:0, rx:0, ry:0, keys:0 });
      this.joystickReleaseTicks = App.JOYSTICK_RELEASE_TICKS;
      this.setActiveInputSource(null);
    }
    if (this.pttActive) void this.onPttEnd();
  }

  mobileNavigate(target: string): void {
    if (target === 'disconnect') { this.disconnect(); return; }
    const screen = this.currentScreen;
    if (screen === 'ai-ask' && target !== 'ai-ask') this.ai?.unmount();
    if (screen === 'show' && target !== 'show') { this.showPage?.destroy(); this.showPage = null; if (this.ai) { this.ai.hideFloatStop = false; this.ai.showController().stopAlways('Left show mode'); } }
    if (screen === 'sim-map') { this.simMapPage?.destroy(); this.simMapPage = null; }
    if (!['landing','hub','connection'].includes(screen)) this.goToHub();
    if (screen === 'connection') { this.connectionPanel?.destroy(); this.connectionPanel = null; }
    this.connectionTab = target === 'control' || target === 'mapping' ? target
      : target === 'home' || target === 'connection' ? 'home' : 'tools';
    if (!this.webrtc && !preview && !(simSession.active && (target === 'control' || target === 'mapping')) && !['home','tools','bt','account','app-settings','connection','ai','ai-ask','ai-check','show'].includes(target)) { this.showConnectionScreen(); return; }
    switch (target) {
      case 'home': this.webrtc ? this.showHubScreen() : this.showLandingScreen(); break;
      case 'connection': this.showConnectionScreen(); break;
      case 'control': this.showControlUi(); break;
      case 'mapping': if (simSession.active) this.showSimMapScreen(); else this.showMappingScreen(); break;
      case 'status': this.showStatusScreen(); break;
      case 'errors': this.showErrorsScreen(); break;
      case 'services': this.showServicesScreen(); break;
      case 'settings': case 'audio': this.showSettingsScreen(); break;
      case 'bt': this.btFromLanding = !this.webrtc; this.showBtScreen(); break;
      case 'account': this.accountFromLanding = !this.webrtc; this.showAccountScreen(); break;
      case 'app-settings': this.showAppSettingsScreen(); break;
      case 'ai': this.showAiSettingsScreen(); break;
      case 'ai-ask': this.showAiAskScreen(); break;
      case 'ai-check': this.showAiCheckScreen(); break;
      case 'show': this.showShowScreen(); break;
      default:
        this.currentScreen = 'tools'; this.root.innerHTML = ''; this.root.className = 'app-root tools-screen';
        renderTools(this.root, target => this.mobileNavigate(target), !!this.webrtc);
    }
  }
  // True when the user is in Account Manager via the landing screen (not via
  // the in-connection hub). Drives where the back button returns to.
  private accountFromLanding = false;

  // Connection state (persists across screens)
  private connectionPanel: ConnectionPanel | null = null;
  private webrtc: WebRTCConnection | null = null;
  private dataHandler: DataChannelHandler | null = null;
  private videoStream: MediaStream | null = null;
  private connectionConfig: ConnectionConfig | null = null;

  // Control UI components
  private navBar: NavBar | null = null;
  private pipCamera: PipCamera | null = null;
  private controlUi: HTMLElement | null = null;
  private actionBar: ActionBar | null = null;
  private scene3d: Scene3D | null = null;
  private driveViewport: DriveViewport | null = null;
  private validationTimer: ReturnType<typeof setTimeout> | null = null;
  // Control-view chrome: the settings icon in the navbar opens this
  // drawer, which also hosts BT-remote / gamepad selection (replaces
  // the old SettingBar and the standalone input-source picker).
  private settingsDrawer: SettingsDrawer | null = null;

  // Audio support
  private audioEl: HTMLAudioElement | null = null;
  private pttActive = false;
  private audioRecorder: AudioRecorder | null = null;
  private audioMonitorActive = false;
  /** In-flight audiohub requests keyed by request id → response resolver. */
  private audioPending = new Map<number, (data: unknown, code?: number) => void>();
  private trickOrTreat: TrickOrTreat | null = null;
  /** In-flight arm (G1 teaching) requests keyed by request id → resolver.
   *  Resolves with { code, data } so callers can branch on the status code. */
  private armPending = new Map<number, (r: { code: number; data: unknown }) => void>();
  /** mcf only: sport request id → go2State to seed into go2McfLast once the send
   *  is acked with code 0 (the app's sQ for Lock/Run/StaticWalk/Endurance). */
  private mcfSeedPending = new Map<number, string>();
  private teachingPage: TeachingPage | null = null;
  /** 1 Hz keepalive sent while recording a teaching action (api 7110,
   *  action_name:"") — the robot stops recording if it goes silent. */
  private teachHeartbeat = 0;
  /** Last successful audio-list (api 1001) response, warmed on connect so the
   *  player can render instantly on open instead of waiting for the robot. */
  private audioListCache: unknown = null;

  // Status page
  private statusPage: StatusPage | null = null;

  // Services page
  private servicesPage: ServicesPage | null = null;
  // Settings page (hub-side duplicate of the WebView SettingBar +
  // APK-only Data > Remote Control and Data > Permission surfaces).
  private settingsPage: SettingsPage | null = null;
  private settingsState: SettingsState = {
    radarOn: false,
    lidarOn: true,
    volume: 0,
    brightness: 0,
    waistLocked: false,
    remoteSwitchOn: false,
    remoteId: '',
    internetRemoteOn: false,
    inputSources: [],
    activeInputSourceId: null,
  };
  private mappingPage: MappingPage | null = null;
  private accountPage: AccountPage | null = null;
  private serviceEntries: ServiceEntry[] = [];
  private serviceReportTimer: ReturnType<typeof setInterval> | null = null;

  // Joystick state
  private joystickState = { lx: 0, ly: 0, rx: 0, ry: 0 };
  private joystickTimer: ReturnType<typeof setInterval> | null = null;
  /** Number of zero-publish ticks remaining after a joystick release.
   *  We need to publish one final zero (or a few, in case the data
   *  channel drops one) so the robot cancels its last velocity command.
   *  Without this, idle-publish suppression strands the robot on the
   *  last non-zero command and it keeps walking. */
  private joystickReleaseTicks = 0;
  private static readonly JOYSTICK_RELEASE_TICKS = 4;

  // Robot fault tracking — single store, lives across reconnects; cleared on disconnect.
  private errorStore = new ErrorStore();
  private errorToastHost: ErrorToastHost | null = null;
  private errorsBadgeFloating: ErrorsBadge | null = null;
  private errorsPage: ErrorsPage | null = null;

  // Bluetooth status (persistent across screens)
  private btStatusIcon: BtStatusIcon | null = null;
  private themeToggle: ThemeToggle | null = null;
  private accountStatusIcon: AccountStatusIcon | null = null;
  private btStatus: BluetoothStatus = {
    robotConnected: false, robotAddress: '',
    remoteConnected: false, remoteName: '', remoteAddress: '',
  };

  // Active input-source state (BT relay or USB/HID gamepad — mutually
  // exclusive; null = on-screen joysticks).
  private activeSourceId: string | null = null;
  private btReleaseTicks = 0;
  private relayUnsub: (() => void) | null = null;
  private leftJoystickWrap: HTMLElement | null = null;
  private rightJoystickWrap: HTMLElement | null = null;
  private btPage: BtPage | null = null;
  private appSettingsPage: AppSettingsPage | null = null;
  // True when BT page is reached via the landing tile (vs the hub).
  // Drives where the back button returns to (mirrors accountFromLanding).
  private btFromLanding = false;

  // Gamepad (USB / wired / Xbox / etc.) detection state
  private gamepadManager: GamepadManager | null = null;
  private gamepadConnected = false;
  private gamepadName = '';

  // Robot state (accumulated from topic messages)
  private robotState: import('./components/status-page').RobotStatus = {
    batteryPercent: 0,
    batteryCurrent: 0,
    batteryVoltage: 0,
    batteryCycles: 0,
    batteryTemp: 0,
    motorStates: [],
    networkType: '',
    footForce: [],
    imuTemp: 0,
    mode: 0,
    gaitType: 0,
    position: [0, 0, 0],
    velocity: [0, 0, 0],
    firmwareVersion: '',
    motionMode: '',
    lidarState: '',
    selfTestResults: [],
  };

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = '';
    root.className = 'app-root';

    // Eager theme init — applies data-theme attribute to <html> so CSS picks it up
    theme().onChange(() => { if (this.currentScreen === 'control' && !this.videoStream) this.startBgNoise(); });

    // Persistent theme toggle (sun/moon) next to the BT icon
    this.themeToggle = new ThemeToggle(document.body);

    // Persistent account-status indicator — leftmost of the three icons.
    // Pure status display: hover for tooltip, no click action.
    this.accountStatusIcon = new AccountStatusIcon(document.body);

    // Persistent error toast host + floating error badge. The toast host renders
    // bottom-right slide-in notifications on `add_error` deltas (snapshot replays
    // are silent). The floating badge appears top-right whenever the active error
    // set is non-empty, except on the control screen where the inline NavBar
    // badge takes over.
    this.errorToastHost = new ErrorToastHost(document.body, this.errorStore);
    this.errorsBadgeFloating = new ErrorsBadge(document.body, this.errorStore, 'floating');

    // Persistent Bluetooth status icon (mounted on document.body so it survives
    // screen changes). Hidden on the control view where the relay icon takes over.
    this.btStatusIcon = new BtStatusIcon(document.body);
    this.btStatusIcon.onStatusChange((s) => {
      this.btStatus = s;
      // Update mapping page's inline BT icon if present.
      this.mappingPage?.setBtStatus(s);
      // BT-remote / gamepad list now also lives in the Settings page +
      // drawer (BT Remote section), so refresh on every status change
      // rather than only on the control screen.
      this.refreshInputSources();
      // If the active BT remote dropped out, fall back to on-screen joysticks.
      if (!s.remoteConnected && this.activeSourceId?.startsWith('bt:')) {
        this.setActiveInputSource(null);
      }
    });

    // Auto-login: if a token is in localStorage, restore it and refresh
    // proactively so the persistent account-status icon shows the right
    // state on first paint of the landing screen. Also prime the local
    // AES-128 key cache from device/bind/list so WebRTC connect can
    // skip the manual key prompt later.
    if (cloudApi.loadSession()) {
      void cloudApi.ensureFreshToken().then(async (ok) => {
        if (!ok) return;
        if (!cloudApi.user) {
          try { await cloudApi.getUserInfo(); } catch { /* ignore */ }
        }
        try { await cloudApi.listDevices(); } catch { /* ignore */ }
      });
    }

    // Background refresh — checks every 5 minutes whether the access
    // token is within 10 minutes of expiry, and rolls it over if so.
    // Without this, the only refresh path during a long session is the
    // 1001-on-request retry, which still leaves the token expired
    // between requests. ensureFreshToken short-circuits when there's
    // no session, so this is safe to leave running across logout.
    setInterval(() => { void cloudApi.ensureFreshToken(); }, 5 * 60 * 1000);

    // Visibilitychange hook — if the tab was hidden for over a minute,
    // refresh on return. Covers laptop-sleep and long-background-tab
    // cases where the 5-minute timer was throttled/paused by the browser.
    let lastHiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        lastHiddenAt = Date.now();
      } else if (lastHiddenAt && Date.now() - lastHiddenAt > 60 * 1000) {
        lastHiddenAt = 0;
        void cloudApi.ensureFreshToken();
      }
    });

    // USB / wired gamepad detection (Gamepad API). Long-lived: scans for
    // pads across reconnects, so we only tear it down when the page unloads.
    this.gamepadManager = new GamepadManager((connected, id) => {
      this.gamepadConnected = connected;
      this.gamepadName = id;
      // Refresh on every change — Settings page + drawer both render
      // the BT-remote list, not just the control view.
      this.refreshInputSources();
      // If the active gamepad disappeared, fall back to on-screen joysticks.
      if (!connected && this.activeSourceId?.startsWith('gamepad:')) {
        this.setActiveInputSource(null);
      }
    });
    window.addEventListener('beforeunload', () => this.gamepadManager?.destroy());

    this.showLandingScreen();
  }

  // ── Screen Navigation ──

  private showLandingScreen(): void {
    this.currentScreen = 'landing';
    this.accountFromLanding = false;
    this.btFromLanding = false;
    this.root.innerHTML = '';
    this.root.className = 'app-root landing-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    renderHome(this.root, target => this.mobileNavigate(target), false, preview, 0);
  }

  private showConnectionScreen(initialMode: ConnectionMode = 'STA-L'): void {
    this.currentScreen = 'connection';
    this.root.innerHTML = '';
    this.root.className = 'app-root connection-screen connection-family-go2';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    const modal = document.createElement('div');
    modal.className = 'connection-modal';
    this.root.appendChild(modal);

    this.connectionPanel = new ConnectionPanel(
      modal,
      (config) => this.connect(config),
      () => this.showLandingScreen(),
      () => {
        this.accountFromLanding = true;
        this.showAccountScreen();
      },
      () => {
        this.connectionPanel?.destroy();
        this.connectionPanel = null;
        this.btFromLanding = true;
        this.showBtScreen(true);
      },
      initialMode,
    );
  }

  private showHubScreen(): void {
    this.currentScreen = 'hub';
    this.root.innerHTML = '';
    this.root.className = 'app-root hub-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    renderHome(this.root, target => this.mobileNavigate(target), !!this.webrtc, preview, this.robotState.batteryPercent);
  }

  private showControlUi(): void {
    this.hud?.destroy(); this.hud = null;
    this.teardownVoiceHud();
    this.destroySimStage();
    this.driveViewport?.destroy(); this.driveViewport = null;
    this.clearMainVideo();
    this.currentScreen = 'control';
    this.root.innerHTML = '';
    this.root.className = 'app-root control-screen';
    this.btStatusIcon?.setVisible(false); this.themeToggle?.setVisible(false);
    this.accountStatusIcon?.setVisible(false);
    this.errorsBadgeFloating?.setVisible(false);

    // Overlay container
    this.controlUi = document.createElement('div');
    this.controlUi.className = 'control-overlay';
    this.root.appendChild(this.controlUi);

    this.init3DScene();

    // Nav bar (top) — back goes to hub. The settings icon at the right
    // opens the in-control settings drawer, which is now the sole entry
    // point for BT-remote / gamepad selection (replaces the old passive
    // BT icon and the separate input-source picker).
    // G1 has no WebRTC audio I/O: its firmware disables the megaphone api
    // (PTT) and never streams the mic over the audio track (confirmed — the
    // remote audio track stays muted=true, no media flows). So omit both the
    // PTT and the audio-monitor buttons on G1. The Audio Player (audiohub
    // library, over the data channel) still works on G1. Go2 keeps both.
    const audioNavCallbacks = isG1Family(cloudApi.connectFamily)
      ? {}
      : {
          onPttStart: () => this.onPttStart(),
          onPttEnd: () => this.onPttEnd(),
          onAudioMonitorStart: () => this.onAudioMonitorStart(),
          onAudioMonitorStop: () => this.onAudioMonitorStop(),
        };
    this.navBar = new NavBar(this.controlUi, () => this.goToHub(), this.errorStore, {
      onMenuClick: () => this.openSettingsDrawer(),
      ...audioNavCallbacks,
    });

    // PIP camera. The PIP bubble swaps the 3D scene and the camera between
    // main-view and pip on tap. G1 has no 3D scene (camera is the only
    // view), so the PIP would be empty in one mode and redundant in the
    // other — skip it on humanoid families.
    if (!isG1Family(cloudApi.connectFamily)) {
      this.pipCamera = new PipCamera(this.controlUi);
      if (this.videoStream) {
        this.pipCamera.setStream(this.videoStream);
      }
      this.pipCamera.setOnTap(() => this.toggleViewMode());
    }

    // Settings drawer — mounted on document.body so the slide-in
    // animation isn't clipped by the control overlay.
    this.settingsDrawer = new SettingsDrawer(this.settingsState, this.buildSettingsCallbacks(), () => this.disconnect());
    this.refreshInputSources();
    if (this.activeSourceId !== null) {
      // Active source still selected → keep on-screen joysticks hidden.
      if (this.leftJoystickWrap) this.leftJoystickWrap.style.visibility = 'hidden';
      if (this.rightJoystickWrap) this.rightJoystickWrap.style.visibility = 'hidden';
    }

    // Emergency stop
    new EmergencyStop(this.controlUi, (active) => this.sendStop(active));

    const quick = document.createElement('div');
    quick.className = 'pocket-quick-actions';
    for (const [label, api] of [['Stand', SPORT_CMD.StandUp], ['Lie down', SPORT_CMD.StandDown], ['Stop', SPORT_CMD.StopMove]] as const) {
      const button = document.createElement('button');
      const glyph = label === 'Stand' ? '<img src="/icons/mode_stand.svg" alt="">'
        : label === 'Lie down' ? '<img src="/icons/lieDown.svg" alt="">'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m8 2 8 0 6 6v8l-6 6H8l-6-6V8z"/><rect x="8" y="8" width="8" height="8" rx="1" fill="currentColor" stroke="none"/></svg>';
      button.innerHTML = glyph + (label === 'Stop' ? '' : `<span>${label}</span>`);
      button.setAttribute('aria-label', label === 'Stop' ? 'Stop moving' : label);
      button.addEventListener('click', () => {
        if (simSession.active) {
          const p = simSession.port();
          if (api === SPORT_CMD.StopMove) { this.simMapper?.stop('Stopped'); p.drive(0, 0); p.stopMove(); } else { this.simMapper?.stop('Stopped: you took over'); p.sport(api); }
          return;
        }
        if (preview) return;
        if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); return; }
        this.mobileSuspend();
        this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, api, '{}', { label: `mobile ${label}` });
      });
      if (label === 'Stop') { button.className = 'pocket-drive-stop'; this.controlUi.appendChild(button); }
      else quick.appendChild(button);
    }
    this.controlUi.appendChild(quick);

    const demo = document.createElement('button');
    demo.type = 'button';
    demo.className = 'pocket-trick-or-treat';
    demo.setAttribute('aria-label', 'Trick or Treat');
    demo.title = 'Dance 1 with the saved Trick or Treat recording';
    demo.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 18V5l11-2v13M9 9l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="17" cy="16" rx="3" ry="2"/></svg><span>Trick or Treat</span>';
    quick.appendChild(demo);
    this.trickOrTreat = new TrickOrTreat({
      request: (api, payload) => this.publishAudioRequest(api, payload, true),
      available: () => !preview && !!this.dataHandler && !!this.webrtc && this.currentScreen === 'control' && !this.isEmergencyStopped(),
      dance: () => this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, SPORT_CMD.Dance1, '{}', { label: 'Trick or Treat / Dance 1' }),
      stopDance: () => { this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, SPORT_CMD.StopMove, '{}', { label: 'Trick or Treat / stop' }); },
      state: (label, busy) => {
        demo.disabled = busy; demo.setAttribute('aria-busy', String(busy));
        demo.querySelector('span')!.textContent = label;
      },
      error: message => this.notifyBlocked(message),
    });
    demo.addEventListener('click', () => {
      if (simSession.active) { this.notifyBlocked('Trick or Treat needs the real dog.'); return; }
      if (preview) return;
      if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); return; }
      if (demo.disabled) return;
      this.mobileSuspend();
      void this.trickOrTreat?.start();
    });

    // Operation layout
    const opWrapper = document.createElement('div');
    opWrapper.className = 'operation-wrapper';

    const w1 = document.createElement('div');
    w1.className = 'wrapper-1';
    this.mobileJoysticks.push(new Joystick(w1, (out) => {
      if (out.x !== 0 || out.y !== 0) this.aiInterrupt?.('Manual control');
      this.joystickState.lx = out.x;
      this.joystickState.ly = out.y;
    }, () => {
      this.joystickState.lx = 0;
      this.joystickState.ly = 0;
    }));
    opWrapper.appendChild(w1);
    this.leftJoystickWrap = w1;

    const w2 = document.createElement('div');
    w2.className = 'wrapper-2';
    this.actionBar = new ActionBar(w2, (action) => {
      this.aiInterrupt?.('Manual action');
      if (simSession.active) { simSession.port().sport(action.apiId); return; }   // Simulator selected
      this.trickOrTreat?.cancel();
      if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); return; }
      if (!this.r1ClickGuard(action)) return;
      // Routing is per-row: G1 modes carry topic=SPORT_MOD with api_id=7101,
      // G1 upper-limb gestures carry topic=G1_ARM_REQUEST with api_id=7106,
      // Go2 rows have no topic and fall back to SPORT_MOD.
      const topic = action.topic ?? RTC_TOPIC.SPORT_MOD;
      // publishRequestLogged opens a collapsed devtools group with the
      // structured request inside; the matching response comes through
      // logResponse() in handleTopicMessage.
      const reqId = this.publishRequestLogged(topic, action.apiId, action.param, {
        label: `action ${action.name}`,
        extra: {
          actionName: action.name,
          family: cloudApi.connectFamily,
          g1Key: action.g1Key ?? null,
        },
      });
      // mcf 1:1 (the app's sQ): Lock/Run/StaticWalk/Endurance report BalanceStand
      // in error_code, so the highlight only sticks if we seed go2McfLast on a
      // successful send. Track the request id; apply when its response acks 0.
      if (
        !isG1Family(cloudApi.connectFamily) &&
        this.robotState.motionMode === 'mcf' &&
        reqId !== undefined &&
        action.go2State !== undefined &&
        GO2_MCF_SEED_STATES.has(action.go2State)
      ) {
        this.mcfSeedPending.set(reqId, action.go2State);
      }
    });
    opWrapper.appendChild(w2);

    const w3 = document.createElement('div');
    w3.className = 'wrapper-3';
    this.mobileJoysticks.push(new Joystick(w3, (out) => {
      if (out.x !== 0 || out.y !== 0) this.aiInterrupt?.('Manual control');
      this.joystickState.rx = out.x;
      this.joystickState.ry = out.y;
    }, () => {
      this.joystickState.rx = 0;
      this.joystickState.ry = 0;
    }));
    opWrapper.appendChild(w3);
    this.rightJoystickWrap = w3;

    this.controlUi.appendChild(opWrapper);

    this.buildSimBar(); this.applySimMode(); this.buildHud();
    this.startJoystickLoop();
    this.driveViewport = new DriveViewport(this.root, {
      mode: () => this.viewMode,
      video: () => this.videoBg,
      zoomLidar: factor => this.scene3d?.zoomBy(factor),
      resetLidar: () => this.scene3d?.resetView(),
    });

    // Re-apply current battery / network state
    if (this.robotState.batteryPercent > 0) {
      this.navBar?.setBattery(this.robotState.batteryPercent);
    }
    if (this.robotState.networkType) {
      this.navBar?.setNetworkType(this.robotState.networkType);
    }

    // Fetch initial states
    if (isG1Family(cloudApi.connectFamily)) {
      // G1 volume is on the voice service; no head lamp (skip vui brightness).
      this.publishRequestLogged(RTC_TOPIC.VOICE, 1005, '', { label: 'voice/get-volume' });
    } else {
      this.publishRequestLogged(RTC_TOPIC.VUI, 1004, undefined, { label: 'vui/get-volume' });
      this.publishRequestLogged(RTC_TOPIC.VUI, 1006, undefined, { label: 'vui/get-brightness' });
    }
    this.publishRequestLogged(RTC_TOPIC.OBSTACLES_AVOID, 1002, undefined, { label: 'obstacles_avoid/get-state' });
  }

  private showStatusScreen(): void {
    this.currentScreen = 'status';
    this.root.innerHTML = '';
    this.root.className = 'app-root status-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    this.statusPage = new StatusPage(this.root, this.robotState, () => this.goToHub(), {
      mode: this.connectionConfig?.mode,
      ip: this.connectionConfig?.ip,
      serialNumber: this.connectionConfig?.serialNumber,
    });
  }

  private showServicesScreen(): void {
    this.currentScreen = 'services';
    this.root.innerHTML = '';
    this.root.className = 'app-root services-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    this.servicesPage = new ServicesPage(
      this.root,
      () => this.goToHub(),
      (name, enable) => this.toggleService(name, enable),
    );

    // Show cached service data if we have any
    if (this.serviceEntries.length > 0) {
      this.servicesPage.update(this.serviceEntries);
    }

    // Request a service list report (API 1002: SetReportFreq)
    this.requestServiceReport();
  }

  private showSettingsScreen(): void {
    this.currentScreen = 'settings';
    this.root.innerHTML = '';
    this.root.className = 'app-root settings-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    this.settingsPage = new SettingsPage(
      this.root,
      this.settingsState,
      () => this.goToHub(),
      this.buildSettingsCallbacks(),
    );

    this.probeSettingsState();
    this.refreshInputSources();
  }

  /** Single source of truth for the SettingsCallbacks bundle. Both the
   *  hub Settings page and the in-control drawer use this so the same
   *  controls live in both places. */
  private buildSettingsCallbacks() {
    return {
      family: cloudApi.connectFamily,
      onRadarToggle: (enabled: boolean) => this.sendRadarToggle(enabled),
      onLidarToggle: (enabled: boolean) => this.sendLidarToggle(enabled),
      onLampSet: (level: number) => this.sendLamp(level),
      onLedSet: (color: string, blink: boolean) => this.sendLed(color, blink),
      onLedOff: () => this.sendLedOff(),
      onVolumeSet: (level: number) => this.sendVolume(level),
      onWaistLockToggle: (lock: boolean) => this.sendWaistLock(lock),
      onRemoteSwitchToggle: (on: boolean) => this.sendRemoteSwitch(on),
      onRemoteIdSet: (id: string) => this.sendRemoteIdSet(id),
      onInternetRemoteToggle: (on: boolean) => this.sendInternetRemote(on),
      onInputSourceSelect: (id: string | null) => this.setActiveInputSource(id),
      audio: {
        api: isG1Family(cloudApi.connectFamily) ? G1_AUDIO_API : GO2_AUDIO_API,
        publishRequest: (apiId: number, payload: string) => this.publishAudioRequest(apiId, payload),
        getCachedList: () => this.audioListCache,
        onRecordStart: () => this.onAudioPlayerRecordStart(),
        onRecordStop: (onProgress: (pct: number) => void) => this.onAudioPlayerRecordStop(onProgress),
        onUploadFile: (file: File, onProgress: (pct: number) => void) =>
          this.handleAudioUpload(file, onProgress),
      },
    };
  }

  /** Fire the GETs that populate the Settings page / drawer:
   *   - VUI 1004/1006   → volume / brightness
   *   - OBSTACLES 1002  → obstacle-avoid (Go2)
   *   - rm_con 1001     → internet remote permission
   *   - get_rfpower.sh  → BLE remote-control radio state (Go2)
   *
   *  Used on Settings-page entry and on every drawer open. */
  private probeSettingsState(): void {
    if (isG1Family(cloudApi.connectFamily)) {
      // G1's speaker volume is on the voice service (GET 1005); vui 1004
      // never answers on G1. G1 has no head lamp, so skip vui brightness.
      this.publishRequestLogged(RTC_TOPIC.VOICE, 1005, '', { label: 'voice/get-volume' });
    } else {
      this.publishRequestLogged(RTC_TOPIC.VUI, 1004, undefined, { label: 'vui/get-volume' });
      this.publishRequestLogged(RTC_TOPIC.VUI, 1006, undefined, { label: 'vui/get-brightness' });
    }
    this.publishRequestLogged(RTC_TOPIC.OBSTACLES_AVOID, 1002, undefined, { label: 'obstacles_avoid/get-state' });
    this.publishRequestLogged(RTC_TOPIC.PERMISSION_NET, 1001, undefined, { label: 'permission_net/get' });
    if (!isG1Family(cloudApi.connectFamily)) {
      this.runBashScript('get_rfpower.sh');
    }
  }

  private openSettingsDrawer(): void {
    if (!this.settingsDrawer) return;
    // Push the latest cached state into the drawer before opening so
    // toggles aren't stale, then probe the dog for fresh values.
    this.settingsDrawer.setState(this.settingsState);
    this.settingsDrawer.open();
    this.settingsDrawer.refreshAudio();
    this.probeSettingsState();
  }

  private showErrorsScreen(): void {
    this.currentScreen = 'errors';
    this.root.innerHTML = '';
    this.root.className = 'app-root errors-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    this.errorsPage = new ErrorsPage(this.root, this.errorStore, () => this.goToHub());
  }

  private showMappingScreen(): void {
    this.currentScreen = 'mapping';
    this.root.innerHTML = '';
    this.root.className = 'app-root mapping-screen';
    // The mapping page-header has its own inline BT + theme + battery cluster
    // (same shape as NavBar) — hide the body-mounted persistent icons so they
    // don't overlap.
    this.btStatusIcon?.setVisible(false); this.themeToggle?.setVisible(false);
    this.accountStatusIcon?.setVisible(false);
    this.errorsBadgeFloating?.setVisible(false);

    this.mappingPage = new MappingPage(
      this.root,
      () => this.goToHub(),
      (topic, data) => this.dataHandler?.publish(topic, data),
      (topic) => this.dataHandler?.subscribe(topic),
      (topic) => this.dataHandler?.unsubscribe(topic),
      (path, cb) => this.dataHandler?.requestFile(path, cb),
      (path, b64, onProgress) =>
        this.dataHandler
          ? this.dataHandler.pushFile(path, b64, 'uslam_final_pcd', 30 * 1024, onProgress)
          : Promise.reject(new Error('Data channel not ready')),
    );
    // Seed the battery widget with the last-known value so it's not blank
    // until the next LOW_STATE message arrives.
    if (this.robotState.batteryPercent > 0) {
      this.mappingPage.setBattery(this.robotState.batteryPercent);
    }
    // Seed network type so the header shows it on entry.
    if (this.connectionConfig?.mode) {
      this.mappingPage.setNetworkType(this.connectionConfig.mode);
    }
    // Seed motor temp from cached state.
    if (this.robotState.motorStates.length > 0) {
      const temps = this.robotState.motorStates.map((m) => m.temp).filter((t): t is number => Number.isFinite(t));
      if (temps.length > 0) this.mappingPage.setMotorTemp(Math.max(...temps));
    }
    // Forward BT status changes so the inline BT icon stays in sync.
    this.mappingPage.setBtStatus(this.btStatus);

    // Re-send VID enable on the data channel so the video track stays alive
    // when entering the mapping page (it's already on after connection
    // validation, but a duplicate is harmless and keeps the contract obvious).
    this.dataHandler?.publishTyped('', 'on', DATA_CHANNEL_TYPE.VID);

    // Attach the existing video stream to the page's PiP overlay.
    if (this.videoStream) {
      this.mappingPage.setStream(this.videoStream);
    }
  }

  private showAccountScreen(): void {
    this.currentScreen = 'account';
    this.root.innerHTML = '';
    this.root.className = 'app-root status-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);
    const back = this.accountFromLanding ? () => this.showLandingScreen() : () => this.goToHub();
    this.accountPage = new AccountPage(this.root, back);
  }

  private showBtScreen(setupHotspot = false): void {
    this.currentScreen = 'bt';
    this.root.innerHTML = '';
    this.root.className = 'app-root status-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);
    this.btPage?.destroy();
    const back = this.btFromLanding ? () => this.showLandingScreen() : () => this.goToHub();
    this.btPage = new BtPage(this.root, back, setupHotspot, () => {
      this.btPage?.destroy();
      this.btPage = null;
      this.showConnectionScreen('AP');
      this.connectionPanel?.connectNow();
    });
  }

  /** Landing-screen Settings page — app-wide preferences (theme, console
   *  logging). Distinct from the hub's robot Settings page which controls
   *  on-robot state (volume, lidar, etc.). */
  private showAppSettingsScreen(): void {
    this.currentScreen = 'app-settings';
    this.root.innerHTML = '';
    this.root.className = 'app-root status-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);
    this.appSettingsPage?.destroy();
    this.appSettingsPage = new AppSettingsPage(this.root, () => this.showLandingScreen());
  }

  private goToHub(): void {
    this.mobileSuspend();
    this.hud?.destroy(); this.hud = null;
    this.teardownVoiceHud();
    this.destroySimStage();
    this.driveViewport?.destroy(); this.driveViewport = null;
    // Clean up control UI resources without disconnecting
    this.stopJoystickLoop();
    this.setActiveInputSource(null);
    this.btPage?.destroy();
    this.btPage = null;
    this.stopBgNoise();
    this.clearMainVideo();
    this.pipCamera?.destroy();
    this.pipCamera = null;
    this.navBar = null;
    this.actionBar = null;
    this.settingsDrawer?.destroy();
    this.settingsDrawer = null;
    this.clearEstopToast();
    this.emergencyStopped = false;
    this.scene3d?.destroy();
    this.scene3d = null;
    this.stopTeachHeartbeat();
    this.teachingPage?.destroy();
    this.teachingPage = null;
    this.statusPage = null;
    this.servicesPage = null;
    this.settingsPage = null;
    this.errorsPage = null;
    this.mappingPage?.destroy();
    this.mappingPage = null;
    this.accountPage?.destroy();
    this.accountPage = null;
    this.viewMode = 'three';
    this.showHubScreen();
  }

  private async init3DScene(): Promise<void> {
    const activeControl = this.controlUi;
    // G1's Explorer webview ships no 3D model — the camera stream IS the
    // view. Skip Scene3D / Go2.glb load; mount the fullscreen video bg
    // immediately and lock viewMode to 'video' so the rest of the UI
    // (toggle, PIP) doesn't try to swap with a non-existent canvas.
    if (isG1Family(cloudApi.connectFamily)) {
      this.viewMode = 'video';
      this.videoBg = document.createElement('video');
      this.videoBg.id = 'video-bg';
      this.videoBg.className = 'video-bg-fullscreen';
      this.videoBg.autoplay = true;
      this.videoBg.playsInline = true;
      this.videoBg.muted = true;
      // Override the .video-bg-fullscreen CSS default of display:none —
      // Go2's setViewMode() does this in the swap path; for G1 we mount
      // the video element straight to visible.
      this.videoBg.style.display = 'block';
      this.root.insertBefore(this.videoBg, this.controlUi);
      this.noiseBgCanvas = document.createElement('canvas');
      this.noiseBgCanvas.id = 'noise-bg';
      this.noiseBgCanvas.className = 'noise-bg-fullscreen';
      this.root.insertBefore(this.noiseBgCanvas, this.controlUi);
      if (this.videoStream) {
        playLiveVideo(this.videoBg, this.videoStream);
      } else {
        // Static-noise placeholder until the WebRTC video track lands.
        // The handler in onVideoTrack swaps the noise canvas off and the
        // video element on (it's already display:block) when stream arrives.
        this.noiseBgCanvas.style.display = 'block';
        this.startBgNoise();
      }
      return;
    }
    try {
      const { Scene3D: S3D } = await import('./scene/scene');
      if (this.currentScreen !== 'control' || this.controlUi !== activeControl) return;
      const canvas = document.createElement('canvas');
      canvas.id = 'three-canvas';
      this.root.insertBefore(canvas, this.controlUi);
      this.scene3d = new S3D(canvas);
      this.setViewMode('video');
      // Surface the APK's toastMsg_4 / _5 — a one-liner indicating the
      // view that was just entered. Reuses the estop-toast surface for
      // visual consistency.
      this.scene3d.onViewChange = (view) => {
        const label = view === 'follow' ? 'Robot view' : 'Holistic view';
        this.showSceneToast(`Switched to ${label}`);
      };
    } catch (err) {
      log.ui.warn('[go2:ui] WebGL not available:', err);
      this.root.classList.add('no-webgl');
    }
  }

  private sceneToastEl: HTMLElement | null = null;
  private sceneToastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Show a transient message inside the 3D view (view-mode change,
   *  in future maybe other passive events). Mirrors the estop toast
   *  surface but lives separately so the two don't fight. */
  private showSceneToast(text: string): void {
    if (this.sceneToastTimer) clearTimeout(this.sceneToastTimer);
    if (!this.sceneToastEl) {
      this.sceneToastEl = document.createElement('div');
      this.sceneToastEl.className = 'scene-toast';
      (this.controlUi ?? document.body).appendChild(this.sceneToastEl);
    }
    this.sceneToastEl.textContent = text;
    this.sceneToastEl.classList.add('show');
    this.sceneToastTimer = setTimeout(() => {
      this.sceneToastEl?.classList.remove('show');
    }, 1500);
  }

  // ── View Toggle: 'three' (3D full, camera PIP) or 'video' (camera full) ──

  private viewMode: 'three' | 'video' = 'three';
  private videoBg: HTMLVideoElement | null = null;
  private noiseBgCanvas: HTMLCanvasElement | null = null;
  private noiseBgAnimId = 0;

  private clearMainVideo(): void {
    clearLiveVideo(this.videoBg);
    this.videoBg?.remove();
    this.videoBg = null;
    this.noiseBgCanvas?.remove();
    this.noiseBgCanvas = null;
  }

  private toggleViewMode(): void {
    this.setViewMode(this.viewMode === 'three' ? 'video' : 'three');
  }

  private setViewMode(mode: 'three' | 'video'): void {
    this.viewMode = mode;
    const threeCanvas = document.getElementById('three-canvas') as HTMLCanvasElement | null;
    if (!threeCanvas) return;

    if (!this.videoBg || this.videoBg.parentElement !== this.root) {
      clearLiveVideo(this.videoBg);
      this.videoBg = document.createElement('video');
      this.videoBg.id = 'video-bg';
      this.videoBg.className = 'video-bg-fullscreen';
      this.videoBg.autoplay = true;
      this.videoBg.playsInline = true;
      this.videoBg.muted = true;
      this.root.insertBefore(this.videoBg, this.controlUi);
    }

    if (!this.noiseBgCanvas || this.noiseBgCanvas.parentElement !== this.root) {
      this.noiseBgCanvas = document.createElement('canvas');
      this.noiseBgCanvas.id = 'noise-bg';
      this.noiseBgCanvas.className = 'noise-bg-fullscreen';
      this.root.insertBefore(this.noiseBgCanvas, this.controlUi);
    }

    threeCanvas.style.display = 'none';
    this.videoBg.style.display = 'none';
    this.noiseBgCanvas.style.display = 'none';
    this.stopBgNoise();

    if (mode === 'three') {
      // Main: 3D voxel map, PIP: camera feed
      threeCanvas.style.display = 'block';
      clearLiveVideo(this.videoBg);
      this.pipCamera?.showCamera();
    } else {
      // Main: camera feed, PIP: 3D voxel map mirrored
      this.pipCamera?.showVoxel(threeCanvas);
      if (this.videoStream) {
        this.videoBg.style.display = 'block';
        playLiveVideo(this.videoBg, this.videoStream);
      } else {
        this.noiseBgCanvas.style.display = 'block';
        this.startBgNoise();
      }
    }
    this.driveViewport?.refresh();
  }

  private startBgNoise(): void {
    if (!this.noiseBgCanvas) return;
    const canvas = this.noiseBgCanvas;
    canvas.width = 1000; canvas.height = 500;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const gradient = ctx.createLinearGradient(0,0,1000,500);
    gradient.addColorStop(0,theme().theme === 'light' ? '#edf2ef' : '#19333e'); gradient.addColorStop(1,theme().theme === 'light' ? '#dfeae5' : '#12232b');
    ctx.fillStyle = gradient; ctx.fillRect(0,0,1000,500);
    ctx.fillStyle = theme().theme === 'light' ? '#1d4049' : '#edf5ef'; ctx.textAlign = 'center';
    ctx.font = '24px -apple-system, sans-serif';
    ctx.fillText('Camera view',500,220);
    ctx.font = '17px -apple-system, sans-serif';
    ctx.fillStyle = theme().theme === 'light' ? '#4d6268' : '#bdcfd0';
    ctx.fillText(preview ? 'Preview only · No robot connected' : 'Waiting for Go2 to connect',500,255);
  }

  private stopBgNoise(): void {
    if (this.noiseBgAnimId) {
      cancelAnimationFrame(this.noiseBgAnimId);
      this.noiseBgAnimId = 0;
    }
  }

  // ── Joystick Publishing Loop ──

  private startJoystickLoop(): void {
    this.joystickTimer = setInterval(() => {
      // Gamepad active → publish its state on the same 20 Hz cadence.
      if (this.activeSourceId?.startsWith('gamepad:') && this.gamepadManager?.currentState) {
        const { lx, ly, rx, ry, keys } = this.gamepadManager.currentState;
        const inUse = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0 || keys !== 0;
        if (inUse) {
          this.trickOrTreat?.cancel();
          this.joystickReleaseTicks = App.JOYSTICK_RELEASE_TICKS;
        } else if (this.joystickReleaseTicks <= 0) {
          return;
        } else {
          this.joystickReleaseTicks--;
        }
        if (simSession.active) { if (!this.emergencyStopped) simSession.port().drive(ly, rx); return; }
        if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); this.joystickReleaseTicks = 0; return; }
        this.dataHandler?.publish(RTC_TOPIC.WIRELESS_CONTROLLER, { lx, ly, rx, ry, keys });
        return;
      }
      // BT relay subscribes to remote_state and publishes itself, so skip.
      if (this.activeSourceId?.startsWith('bt:')) return;
      // Default: on-screen joysticks.
      const { lx, ly, rx, ry } = this.joystickState;
      const inUse = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0;
      if (inUse) {
        this.trickOrTreat?.cancel();
        this.joystickReleaseTicks = App.JOYSTICK_RELEASE_TICKS;
      } else if (this.joystickReleaseTicks <= 0) {
        return;
      } else {
        this.joystickReleaseTicks--;
      }
      if (simSession.active) {   // Simulator selected: never touch the real dog
        if (inUse && this.simMapper?.active) this.simMapper.stop('Stopped: you took over');
        if (!this.emergencyStopped && !(this.simMapper?.active)) simSession.port().drive(ly, rx);
        return;
      }
      if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); this.joystickReleaseTicks = 0; return; }
      this.dataHandler?.publish(RTC_TOPIC.WIRELESS_CONTROLLER, { lx, ly, rx, ry });
    }, 50);
  }

  private stopJoystickLoop(): void {
    this.mobileSuspend();
    this.mobileJoysticks.forEach(j => j.destroy());
    this.mobileJoysticks = [];
    if (this.joystickTimer) {
      clearInterval(this.joystickTimer);
      this.joystickTimer = null;
    }
  }

  // ── Input Source (BT relay or USB/HID gamepad) ──

  /** Build the picker source list from current BT + gamepad availability
   *  and push it to the navbar input-source icon. Each "kind" currently
   *  has at most one entry (backend constraint); when that grows the list
   *  just gets longer. */
  private refreshInputSources(): void {
    const sources: InputSource[] = [];
    if (this.btStatus.remoteConnected) {
      const label = this.btStatus.remoteName || this.btStatus.remoteAddress || 'BLE remote';
      sources.push({
        id: `bt:${this.btStatus.remoteAddress || 'unknown'}`,
        kind: 'bt',
        label,
      });
    }
    if (this.gamepadConnected) {
      sources.push({
        id: 'gamepad:0',
        kind: 'gamepad',
        label: this.gamepadName || 'USB / wireless gamepad',
      });
    }
    this.settingsState.inputSources = sources;
    this.settingsState.activeInputSourceId = this.activeSourceId;
    this.settingsPage?.setState({
      inputSources: sources,
      activeInputSourceId: this.activeSourceId,
    });
    this.settingsDrawer?.setState({
      inputSources: sources,
      activeInputSourceId: this.activeSourceId,
    });
  }

  /** Switch the active input source. Pass null to fall back to on-screen
   *  joysticks. Tears down the previous source's subscription / state. */
  private setActiveInputSource(id: string | null): void {
    if (id === this.activeSourceId) return;

    // Tear down the previous source.
    if (this.activeSourceId?.startsWith('bt:')) {
      this.relayUnsub?.();
      this.relayUnsub = null;
    }
    // (Gamepad has no per-activation subscription — just stops being read.)

    this.activeSourceId = id;

    if (id === null) {
      // Restore on-screen joysticks.
      if (this.leftJoystickWrap) this.leftJoystickWrap.style.visibility = '';
      if (this.rightJoystickWrap) this.rightJoystickWrap.style.visibility = '';
    } else {
      // Hide on-screen joysticks; zero their state to be safe.
      this.joystickState = { lx: 0, ly: 0, rx: 0, ry: 0 };
      if (this.leftJoystickWrap) this.leftJoystickWrap.style.visibility = 'hidden';
      if (this.rightJoystickWrap) this.rightJoystickWrap.style.visibility = 'hidden';

      if (id.startsWith('bt:')) {
        // Subscribe to BT backend remote_state → publish on every packet (~20 Hz).
        const order = ['R1','L1','Start','Select','R2','L2','F1','F2','A','B','X','Y','Up','Right','Down','Left'];
        this.relayUnsub = btBackend().subscribe('remote_state', (s: { lx: number; ly: number; rx: number; ry: number; buttons: Record<string, boolean> }) => {
          if (!this.dataHandler) return;
          let keys = 0;
          for (let i = 0; i < order.length; i++) {
            if (s.buttons[order[i]]) keys |= (1 << i);
          }
          const inUse = s.lx !== 0 || s.ly !== 0 || s.rx !== 0 || s.ry !== 0 || keys !== 0;
          if (inUse) this.btReleaseTicks = App.JOYSTICK_RELEASE_TICKS;
          else if (this.btReleaseTicks > 0) this.btReleaseTicks--;
          else return;
          if (this.isEmergencyStopped()) { this.notifyEstopBlocked(); return; }
          this.dataHandler.publish(RTC_TOPIC.WIRELESS_CONTROLLER, {
            lx: s.lx, ly: s.ly, rx: s.rx, ry: s.ry, keys,
          });
        });
      }
      // Gamepad path: startJoystickLoop reads gamepadManager.currentState directly.
    }

    this.settingsState.activeInputSourceId = this.activeSourceId;
    this.settingsPage?.setState({ activeInputSourceId: this.activeSourceId });
    this.settingsDrawer?.setState({ activeInputSourceId: this.activeSourceId });
  }

  // ── Video & Topic Subscriptions ──

  private enableVideoAndSubscribe(): void {
    if (!this.dataHandler) return;

    this.dataHandler.publishTyped('', {
      req_type: 'disable_traffic_saving',
      instruction: 'on',
    }, DATA_CHANNEL_TYPE.RTC_INNER_REQ);

    this.dataHandler.publishTyped('', 'on', DATA_CHANNEL_TYPE.VID);
    this.dataHandler.publishTyped('', 'on', DATA_CHANNEL_TYPE.AUD);

    // Subscribe to data topics (matching APK's WebRTC bridge subscriptions).
    // Family-specific paths:
    //   * Go2: bms_state lives inside lowstate; single IMU on imu_state.
    //   * G1:  bms_state arrives on its own topic (rt/lf/bmsstate);
    //          dual IMU on rt/lf/lowstate_doubleimu (Body + Crotch);
    //          no LiDAR / SLAM topics — Explorer doesn't expose them.
    this.dataHandler.subscribe(RTC_TOPIC.LOW_STATE);
    this.dataHandler.subscribe(RTC_TOPIC.LF_SPORT_MOD_STATE);
    this.dataHandler.subscribe(RTC_TOPIC.MULTIPLE_STATE);
    this.dataHandler.subscribe(RTC_TOPIC.SELFTEST);
    this.dataHandler.subscribe(RTC_TOPIC.SERVICE_STATE);
    // Audiohub playback-state — keeps the audio player's play indicator in
    // sync. Go2 pushes full state on rt/audiohub/player/state; G1 only emits
    // a play_state signal on rt/audio_msg/filter. Subscribe to both.
    this.dataHandler.subscribe(RTC_TOPIC.AUDIOHUB_PLAY_STATE);
    this.dataHandler.subscribe(RTC_TOPIC.AUDIO_MSG_FILTER);
    if (isG1Family(cloudApi.connectFamily)) {
      this.dataHandler.subscribe(RTC_TOPIC.BMS_STATE);
      this.dataHandler.subscribe(RTC_TOPIC.SECONDARY_IMU);
      this.dataHandler.subscribe(RTC_TOPIC.G1_ARM_ACTION_STATE);
      // Body/chassis temperature for the status bar — G1 carries it on the
      // mainboard topic (temperature[0]), not in the IMU. Go2 reads it from
      // lowstate.temperature_ntc1, handled inline in handleLowState.
      this.dataHandler.subscribe(RTC_TOPIC.MAIN_BOARD_STATE);
    } else {
      this.dataHandler.subscribe(RTC_TOPIC.ROBOT_ODOM);
      this.dataHandler.subscribe(RTC_TOPIC.LIDAR_ARRAY);
      this.dataHandler.subscribe(RTC_TOPIC.LIDAR_STATE);
      // Enable LiDAR (send 5 times for reliability, like APK).
      // G1 has a mid360 in the URDF but the Explorer webview never
      // toggles it on, so we skip the switch on humanoid families.
      for (let i = 0; i < 5; i++) {
        setTimeout(() => {
          this.dataHandler?.publish(RTC_TOPIC.LIDAR_SWITCH, 'ON');
        }, i * 100);
      }
    }

    this.dataHandler.onTopicData = (msg) => this.handleTopicMessage(msg);
    this.pollNetworkType();

    // APK init requests: firmware version, motion mode, gas sensor
    this.runBashScript('get_whole_packet_version.sh');
    this.publishRequestLogged(RTC_TOPIC.MOTION_SWITCHER, 1001, undefined, { label: 'motion_switcher/get-mode' });
    this.publishRequestLogged(RTC_TOPIC.GAS_SENSOR, 1002, undefined, { label: 'gas_sensor/get-state' });

    // Warm the audio-library cache so the player renders instantly when the
    // user opens Controls (the robot's first 1001 response is slow). Delayed
    // slightly so it doesn't compete with the initial state probes.
    setTimeout(() => { void this.publishAudioRequest(1001, '{}'); }, 1500);

    // G1 has dedicated hardware + software version scripts
    // (BaseRunner.GET_HARDWARE_VERSION, GET_SOFTWARE_VERSION) per
    // com/unitree/webrtc/data/BaseRunner.java in the decompiled apk.
    if (isG1Family(cloudApi.connectFamily)) {
      this.runBashScript('get_hardware_version.sh');
      this.runBashScript('get_software_version.sh');
      this.runBashScript('get_ip_address.sh');
      // Machine/robot type (G1-only service). Mirrors G1dInfoViewModel:
      // api_id 1001, param {"version":""}; response has robot_type.
      this.publishRequestLogged(RTC_TOPIC.ROBOT_TYPE, 1001, JSON.stringify({ version: '' }), { label: 'robot_type/get' });
    }
  }

  /** id → script line, used to correlate bashrunner responses to the
   *  request that triggered them (multiple scripts share api_id 1001). */
  private bashrunnerPending: Map<number, string> = new Map();

  /** Submit a bashrunner script line. The wire body matches what the
   * Explorer apk emits at WebEventServiceImpl.java:128 — a single 'script'
   * field whose value is "<script.sh> <space-separated args>". Logs the
   * request and tracks the request id so the response handler can route
   * to the right RobotStatus field. */
  private runBashScript(scriptLine: string): number | undefined {
    const id = this.publishRequestLogged(
      RTC_TOPIC.BASHRUNNER, 1001,
      JSON.stringify({ script: scriptLine }),
      { label: `bashrunner: ${scriptLine}` },
    );
    if (id !== undefined) this.bashrunnerPending.set(id, scriptLine);
    return id;
  }

  /** Wrap publishRequest in a collapsed devtools group so every API
   *  call (status / errors / services / controls / mapping pages, plus
   *  action-bar dispatch) renders as a single chevroned line with the
   *  structured request payload tucked inside. The matching response
   *  comes through logResponse() in handleTopicMessage. */
  private publishRequestLogged(
    topic: string,
    apiId: number,
    parameter?: string,
    options?: { priority?: boolean; label?: string; extra?: Record<string, unknown> },
  ): number | undefined {
    if (preview) return undefined;
    if (topic === RTC_TOPIC.SPORT_MOD && apiId === 1029) {
      window.alert('The greeting action (API 1029) remains unavailable after this Go2 fell backward. A safe fix has not been verified.');
      return undefined;
    }
    if (!this.dataHandler) return undefined;
    const niceLabel = options?.label ?? topic.replace(/^rt\/api\//, '').replace(/\/request$/, '');
    const paramStr = parameter && parameter !== '{}' ? ` param=${parameter}` : '';
    log.ui.group(`[req]  → ${niceLabel} api_id=${apiId}${paramStr}`);
    const reqId = this.dataHandler.publishRequest(topic, apiId, parameter, { priority: options?.priority });
    log.ui.info('request:', {
      topic,
      apiId,
      parameter: parameter ?? '{}',
      priority: options?.priority ?? false,
      requestId: reqId,
      ...options?.extra,
    });
    log.ui.groupEnd();
    return reqId;
  }

  /** Central response logger — called for every rt/api/*\/response from
   *  handleTopicMessage. Each response becomes a collapsed group with
   *  the full header / data payload inside. Errors (header.status.code
   *  != 0) also emit a warn line outside the group so they're visible
   *  without expansion. */
  private logResponse(topic: string, data: unknown): void {
    const d = data as { header?: { identity?: { id?: number; api_id?: number }; status?: { code?: number } }; data?: unknown };
    const code = d?.header?.status?.code;
    const apiId = d?.header?.identity?.api_id;
    const respId = d?.header?.identity?.id;
    const niceLabel = topic.replace(/^rt\/api\//, '').replace(/\/response$/, '');
    const status = code === 0 ? 'OK ' : 'ERR';
    // Short data preview in the header; full payload is inside the group.
    let preview = '';
    if (d?.data !== undefined) {
      const s = typeof d.data === 'string' ? d.data : JSON.stringify(d.data);
      preview = ` data=${s.length > 60 ? s.slice(0, 60) + '…' : s}`;
    }
    log.ui.group(`[resp] ${status} ← ${niceLabel} api_id=${apiId} code=${code}${preview}`);
    log.ui.info('response:', {
      topic,
      apiId,
      code,
      requestId: respId,
      data: d?.data,
      header: d?.header,
    });
    log.ui.groupEnd();
    if (code !== 0 && code !== undefined) {
      log.ui.warn(`[${niceLabel}] api error: api_id=${apiId} code=${code}${R1_FSM_ERRORS[code] ? ` (${R1_FSM_ERRORS[code]})` : ''}`);
      if (R1_FSM_ERRORS[code] && cloudApi.connectFamily === 'R1' && apiId === G1_STATE_API_ID) {
        this.notifyBlocked(`Robot refused the mode change: ${R1_FSM_ERRORS[code]}`);
      }
    }
  }

  /** Lock (true) or unlock (false) the G1 waist motor. Fires
   *  BaseRunner.G1_SETUP_MACHINE_TYPE with arg "6"=lock / "5"=unlock,
   *  per BaseInfoViewModel.kt:570. */
  private sendWaistLock(lock: boolean): void {
    this.settingsState.waistLocked = lock;
    this.runBashScript(`demarcate_setup_machine_type.sh ${lock ? 6 : 5}`);
  }

  private pollNetworkType(): void {
    if (!this.dataHandler) return;
    const uuid = (Date.now() % 2 ** 31 + Math.floor(Math.random() * 1000)).toString();
    this.dataHandler.publishTyped('', {
      req_type: 'public_network_status',
      uuid,
    }, DATA_CHANNEL_TYPE.RTC_INNER_REQ);
  }

  private topicLogCount = 0;

  private handleTopicMessage(msg: DataChannelMessage): void {

    if (msg.type === DATA_CHANNEL_TYPE.RTC_INNER_REQ) {
      const info = msg.info as { status?: string } | undefined;
      if (info?.status) this.handleNetworkStatus(info.status);
      return;
    }

    if (msg.type === DATA_CHANNEL_TYPE.RESPONSE) {
      // Centralised response logger — every rt/api/*\/response gets a
      // collapsed group with the full header + data payload inside.
      // Common G1 error codes: 7303 = wrong service, 3203 = api not
      // implemented, 7404 = FSM_UNAVAILABLE, 7403 = private endpoint.
      if (msg.topic) this.logResponse(msg.topic, msg.data);

      if (msg.topic === 'rt/api/audiohub/response') { this.handleAudiohubResponse(msg.data); return; }
      if (msg.topic === 'rt/api/vui/response') { this.handleVuiResponse(msg.data); return; }
      if (msg.topic === 'rt/api/voice/response') { this.handleVoiceResponse(msg.data); return; }
      if (msg.topic === 'rt/api/obstacles_avoid/response') { this.handleObstacleResponse(msg.data); return; }
      if (msg.topic === 'rt/api/rm_con/response') { this.handlePermissionNetResponse(msg.data); return; }
      if (msg.topic === 'rt/api/bashrunner/response') { this.handleBashrunnerResponse(msg.data); return; }
      if (msg.topic === 'rt/api/motion_switcher/response') { this.handleMotionSwitcherResponse(msg.data); return; }
      if (msg.topic === 'rt/api/robot_state/response') { this.handleRobotStateResponse(msg.data); return; }
      if (msg.topic === 'rt/api/robot_type_service/response') { this.handleRobotTypeResponse(msg.data); return; }
      if (msg.topic === 'rt/api/arm/response') { this.handleArmResponse(msg.data); return; }
      // sport/loco responses are otherwise only logged (logResponse above),
      // but mcf needs the success ack to seed go2McfLast (the app's sQ).
      if (
        msg.topic === 'rt/api/sport/response' ||
        msg.topic === 'rt/api/loco/response'
      ) { this.handleSportResponse(msg.data); return; }
    }

    if (!msg.topic || !msg.data) return;

    switch (msg.topic) {
      case RTC_TOPIC.AUDIOHUB_PLAY_STATE:
        this.handleAudioPlayState(msg.data);
        break;
      case RTC_TOPIC.AUDIO_MSG_FILTER:
        this.handleAudioMsgFilter(msg.data);
        break;
      case RTC_TOPIC.LOW_STATE:
        this.handleLowState(msg.data);
        break;
      case RTC_TOPIC.BMS_STATE:
        // G1 publishes battery on its own topic; payload is the bms_state
        // struct directly (not wrapped under d.bms_state like in lowstate).
        this.handleLowState({ bms_state: msg.data });
        break;
      case RTC_TOPIC.SECONDARY_IMU:
        this.handleSecondaryImu(msg.data);
        break;
      case RTC_TOPIC.MAIN_BOARD_STATE:
        this.handleMainBoardState(msg.data);
        break;
      case RTC_TOPIC.G1_ARM_ACTION_STATE:
        this.handleArmActionState(msg.data);
        break;
      case RTC_TOPIC.ROBOT_ODOM:
        this.handleRobotOdom(msg.data);
        break;
      case RTC_TOPIC.LF_SPORT_MOD_STATE:
        this.handleSportModeState(msg.data);
        break;
      case RTC_TOPIC.LIDAR_ARRAY:
        this.handleLidarData(msg.data);
        break;
      case RTC_TOPIC.MULTIPLE_STATE:
        this.handleMultipleState(msg.data);
        break;
      case RTC_TOPIC.LIDAR_STATE:
        this.handleLidarState(msg.data);
        break;
      case RTC_TOPIC.SELFTEST:
        this.handleSelfTest(msg.data);
        break;
      case RTC_TOPIC.SERVICE_STATE:
        this.handleServiceState(msg.data);
        break;
      case RTC_TOPIC.USLAM_SERVER_LOG:
      case RTC_TOPIC.USLAM_CLOUD_WORLD:
      case RTC_TOPIC.USLAM_ODOM:
      case RTC_TOPIC.USLAM_CLOUD_MAP:
      case RTC_TOPIC.USLAM_LOC_ODOM:
      case RTC_TOPIC.USLAM_LOC_CLOUD:
      case RTC_TOPIC.USLAM_NAV_PATH:
      case RTC_TOPIC.USLAM_GRID_MAP:
        if (this.currentScreen === 'mapping' && this.mappingPage) {
          this.mappingPage.handleTopicMessage(msg.topic!, msg.data);
        }
        break;
    }
  }

  private handleLowState(data: unknown): void {
    const d = data as {
      motor_state?: Array<{
        q: number; dq?: number; tau_est: number;
        // Go2 ships temperature as a scalar, G1 as [casing, winding].
        temperature: number | number[];
        lost: number;
        reserve?: number[];
        motorstate?: number;
      }>;
      bms_state?: { soc?: number; current?: number; voltage?: number; cycle?: number; temps?: number[] };
      foot_force?: number[];
      imu_state?: { temperature?: number; rpy?: number[] };
      // Go2 lowstate root carries the pack voltage (V) and a body NTC (°C);
      // G1 doesn't ship these — they're read defensively below.
      power_v?: number;
      temperature_ntc1?: number;
    };


    if (d.motor_state) {
      this.trickOrTreat?.jointState(d.motor_state);
      if (this.scene3d) this.scene3d.robotModel.updateMotorState(d.motor_state);
      if (this.mappingPage) this.mappingPage.updateMotorState(d.motor_state);
      // Go2 lowstate carries 12 real motors followed by zeros; G1 has up to
      // 29 (12 legs + 3 waist + 14 arms). Slice family-aware so the status
      // page sees the full motor set on G1 but stays trim on Go2.
      const motorLimit = isG1Family(cloudApi.connectFamily) ? 29 : 12;
      this.robotState.motorStates = d.motor_state.slice(0, motorLimit).map((m) => {
        // G1's per-motor temperature is an array [casing, winding]; Go2's is
        // a scalar. The summary bar only ever needs one number — pick the
        // hotter of the two on G1 so 'Max Motor Temp' stays meaningful.
        // Filter to finite numbers before Math.max — a dropped frame can
        // surface as NaN/undefined and pollute the navbar.
        const tempArr = Array.isArray(m.temperature) ? m.temperature : undefined;
        // 'Max Motor Temp' in the status bar mirrors the official webview:
        // G1 uses the winding temperature (temperature[1]), Go2 the scalar —
        // both signed-byte corrected. Fall back to casing[0] if winding is
        // absent on a dropped frame. (index-CtgArt9k.js: G1 p()=temperature[1],
        // Go2 f()=temperature, both via m(x)=x>127?x-256:x.)
        let tempScalar = 0;
        if (tempArr) {
          const winding = Number.isFinite(tempArr[1]) ? tempArr[1]
                        : (Number.isFinite(tempArr[0]) ? tempArr[0] : undefined);
          if (winding !== undefined) tempScalar = signByte(winding);
        } else if (Number.isFinite(m.temperature as number)) {
          tempScalar = signByte(m.temperature as number);
        }
        return {
          q: m.q ?? 0,
          dq: m.dq ?? 0,
          tau: m.tau_est ?? 0,
          temp: tempScalar,
          lost: m.lost ?? 0,
          temperature: tempArr,
          reserve: Array.isArray(m.reserve) ? m.reserve : undefined,
          motorstate: typeof m.motorstate === 'number' ? m.motorstate : undefined,
        };
      });
      // Update nav bar max motor temp. Math.max(...[]) is -Infinity and
      // Math.max(...[NaN, ...]) is NaN, so filter to finite numbers and
      // fall back to 0 if nothing remains. Without this the navbar
      // chip can read 'NaN°C' on a fresh G1 connection where motor
      // temperatures arrive on the next frame after the array shape
      // is already established.
      const temps = this.robotState.motorStates.map((m) => m.temp).filter((t): t is number => Number.isFinite(t));
      const maxTemp = temps.length > 0 ? Math.max(...temps) : 0;
      this.navBar?.setMotorTemp(maxTemp);
      this.mappingPage?.setMotorTemp(maxTemp);
    }

    if (d.bms_state) {
      const bms = d.bms_state as Record<string, unknown>;
      if (typeof bms.soc === 'number') {
        this.robotState.batteryPercent = bms.soc;
        this.navBar?.setBattery(bms.soc);
        this.mappingPage?.setBattery(bms.soc);
      }
      if (typeof bms.current === 'number') this.robotState.batteryCurrent = bms.current;
      if (typeof bms.cycle === 'number') this.robotState.batteryCycles = bms.cycle;

      // Voltage + temperatures shape diverges per family — see comments
      // below for the verified payload shapes.
      if (isG1Family(cloudApi.connectFamily)) {
        // G1 rt/lf/bmsstate (verified live capture):
        //   bmsvoltage: [pack_mV, bat_mV, _]   ← pack scalar at [0], bat at [1]
        //   cell_vol:   [c0_mV, c1_mV, …]      ← per-cell, padded to 40
        //   temperature:[MOS, _, BAT1, RES, …] ← per BatteryDataViewmodel.kt
        // Some firmwares may also surface scalar pack_voltage/bat_voltage —
        // accept either shape so a future rename doesn't break us.
        const bmsv = Array.isArray(bms.bmsvoltage) ? bms.bmsvoltage as unknown[] : [];
        const pack = typeof bms.pack_voltage === 'number' ? bms.pack_voltage
                   : (typeof bmsv[0] === 'number' ? bmsv[0] as number : undefined);
        const bat  = typeof bms.bat_voltage  === 'number' ? bms.bat_voltage
                   : (typeof bmsv[1] === 'number' ? bmsv[1] as number : undefined);
        if (pack !== undefined) {
          this.robotState.batteryPackVoltage = pack;
          this.robotState.batteryVoltage = pack;
        }
        if (bat !== undefined) this.robotState.batteryBatVoltage = bat;
        const tempsArr = Array.isArray(bms.temperature) ? bms.temperature
                       : Array.isArray(bms.temps)       ? bms.temps
                       : null;
        if (tempsArr) {
          const numericTemps = (tempsArr as unknown[]).filter((t): t is number => typeof t === 'number');
          this.robotState.batteryTemps = numericTemps;
          if (numericTemps.length > 0) this.robotState.batteryTemp = numericTemps[0];
        }
      } else {
        // Go2 verified live capture: bms_state has no voltage field at
        // all. The pack voltage rides at the lowstate root as `power_v`
        // (in *volts*, not mV — convert so the status page's /1000
        // formatter still works). Battery temps come from `bq_ntc`
        // (BQ fuel-gauge NTCs) and `mcu_ntc` (MCU NTCs).
        if (typeof d.power_v === 'number') {
          this.robotState.batteryVoltage = d.power_v * 1000;
        }
        const bq  = Array.isArray(bms.bq_ntc)  ? (bms.bq_ntc  as unknown[]).filter((t): t is number => typeof t === 'number') : [];
        const mcu = Array.isArray(bms.mcu_ntc) ? (bms.mcu_ntc as unknown[]).filter((t): t is number => typeof t === 'number') : [];
        const all = [...bq, ...mcu];
        if (all.length > 0) this.robotState.batteryTemp = Math.max(...all);
      }
    }

    if (d.foot_force) this.robotState.footForce = d.foot_force;
    if (d.imu_state?.temperature !== undefined) {
      // IMU temperature is its own metric (Status page "IMU Temperature" row),
      // distinct from the chassis/body temperature the status bar shows. Keep
      // it for the Status page but don't feed it to the body-temp readout.
      this.robotState.imuTemp = d.imu_state.temperature;
    }
    // Body/chassis temperature for the status bar. The official webview reads
    // it from lowstate.temperature_ntc1 on Go2 (signed byte); on G1 it arrives
    // on the mainboard topic instead — see handleMainBoardState.
    if (!isG1Family(cloudApi.connectFamily) && typeof d.temperature_ntc1 === 'number') {
      this.navBar?.setBodyTemp(signByte(d.temperature_ntc1));
    }
    // On G1 the lowstate's imu_state IS the torso ("Body") IMU. The
    // Status panel's Body IMU section reads from robotState.bodyImu, so
    // mirror the rpy+temp here. (On Go2 we don't expose a separate Body
    // section, so populating this is harmless.)
    if (isG1Family(cloudApi.connectFamily) && d.imu_state) {
      const im = d.imu_state as { rpy?: number[]; temperature?: number };
      const rpy = (im.rpy && im.rpy.length >= 3 ? im.rpy : [0, 0, 0]).slice(0, 3) as [number, number, number];
      this.robotState.bodyImu = { rpy, temp: typeof im.temperature === 'number' ? im.temperature : 0 };
    }

    // Update status page if visible
    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  // G1's pelvis ("Crotch") IMU rides on rt/lf/secondary_imu as a flat
  // G1ImuState payload (rpy + temperature, etc.). The torso ("Body")
  // IMU is whatever already lives in lowstate.imu_state — populated by
  // handleLowState. See BaseInfoViewModel.kt:195 in the decompiled apk.
  private handleSecondaryImu(data: unknown): void {
    const i = data as { rpy?: number[]; temperature?: number };
    const rpy = (i.rpy && i.rpy.length >= 3 ? i.rpy : [0, 0, 0]).slice(0, 3) as [number, number, number];
    this.robotState.crotchImu = { rpy, temp: typeof i.temperature === 'number' ? i.temperature : 0 };
    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  // G1/R1/H1 mainboard state (rt/lf/mainboardstate). The official webview's
  // status-bar body temperature is temperature[0] from this topic (signed
  // byte), NOT the IMU temperature. Go2 has no mainboard topic — it uses
  // lowstate.temperature_ntc1 instead (handled in handleLowState).
  private handleMainBoardState(data: unknown): void {
    const d = data as { temperature?: number[] };
    const t = Array.isArray(d.temperature) ? d.temperature[0] : undefined;
    if (typeof t === 'number' && Number.isFinite(t)) {
      this.navBar?.setBodyTemp(signByte(t));
    }
  }

  private handleRobotOdom(data: unknown): void {
    if (!this.scene3d) return;
    const d = data as { pose?: { pose?: { position?: { x: number; y: number; z: number }; orientation?: { x: number; y: number; z: number; w: number } } } };
    const pose = d.pose?.pose;
    if (pose?.position && pose?.orientation) {
      this.scene3d.robotModel.updateOdom(pose.position, pose.orientation);
    }
  }

  private handleSportModeState(data: unknown): void {
    const d = data as {
      progress?: number;
      position?: number[];
      velocity?: number[];
      imu_state?: { quaternion?: number[] };
      mode?: number;
      fsm_id?: number;
      gait_type?: number;
      error_code?: number;
    };
    this.trickOrTreat?.danceProgress(d.progress);

    // G1 publishes the current locomotion state in `fsm_id` rather than
    // `mode`. Without this fallback the OperaBar would never learn the
    // robot's current state on connect — the user already in Walk2
    // would still see all gestures greyed.
    const currentMode = d.mode ?? d.fsm_id;

    this.aiLive.position = d.position; this.aiLive.at = Date.now();
    this.aiLive.quaternion = d.imu_state?.quaternion;
    this.aiLive.go2State = isG1Family(cloudApi.connectFamily) ? undefined : go2DecodeState(
      { mode: d.mode, gait_type: d.gait_type, error_code: d.error_code },
      this.robotState.motionMode,
    );
    if (d.position) this.robotState.position = d.position;
    if (d.velocity) this.robotState.velocity = d.velocity;
    if (currentMode !== undefined) this.robotState.mode = currentMode;
    if (d.gait_type !== undefined) this.robotState.gaitType = d.gait_type;

    // G1 / R1: feed sportState into the action bar so it can grey out
    // transitions the FSM would reject (Zero Torque / Preparation /
    // Squat-Up / Lie Up need current state = Damp). R1 shares the channel
    // but has its own mode enum (Run on 811, mode 3 = ZeroTorque).
    if (isG1Family(cloudApi.connectFamily) && currentMode !== undefined) {
      const toState = cloudApi.connectFamily === 'R1' ? r1ModeToState : g1ModeToState;
      this.actionBar?.setG1State(toState(currentMode));
    }
    // Go2: highlight the action-bar row matching the robot's live sport state
    // (the blue current-mode indicator). Decoded straight from
    // LF_SPORT_MOD_STATE — relies on the robot, no optimistic guessing. The
    // motion_switcher name selects the mechanism: "mcf" reports the mode in
    // error_code; the other modes report it in the small `mode` enum.
    if (!isG1Family(cloudApi.connectFamily)) {
      this.actionBar?.setGo2State(go2DecodeState(
        { mode: d.mode, gait_type: d.gait_type, error_code: d.error_code },
        this.robotState.motionMode,
      ));
    }

    if (this.scene3d && d.position && d.imu_state?.quaternion) {
      const [px, py, pz] = d.position;
      const [qw, qx, qy, qz] = d.imu_state.quaternion;
      this.scene3d.robotModel.updateOdom(
        { x: px, y: py, z: pz },
        { x: qx, y: qy, z: qz, w: qw },
      );
    }

    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  private handleLidarData(data: unknown): void {
    if (!this.scene3d) return;
    this.scene3d.voxelMap.processCompressed(data);
  }

  private handleVuiResponse(data: unknown): void {
    const d = data as {
      header?: { identity?: { api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    const apiId = d.header?.identity?.api_id;
    const code = d.header?.status?.code;
    if (code !== 0 || typeof d.data !== 'string') return;
    try {
      const parsed = JSON.parse(d.data) as { volume?: number; brightness?: number };
      if (apiId === 1004 && parsed.volume !== undefined) {
        this.hudSeen.volume = true;
        this.settingsState.volume = parsed.volume;
        this.settingsPage?.setState({ volume: parsed.volume });
        this.settingsDrawer?.setState({ volume: parsed.volume });
      } else if (apiId === 1006 && parsed.brightness !== undefined) {
        this.hudSeen.lamp = true;
        this.settingsState.brightness = parsed.brightness;
        this.settingsPage?.setState({ brightness: parsed.brightness });
        this.settingsDrawer?.setState({ brightness: parsed.brightness });
      }
    } catch { /* malformed */ }
  }

  /** G1 voice-service response. The G1 speaker volume lives here (GET api_id
   *  1005) on a 0-100 scale; normalise to our 0-10 slider (÷10). */
  private handleVoiceResponse(data: unknown): void {
    const d = data as {
      header?: { identity?: { api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    if (d.header?.status?.code !== 0 || typeof d.data !== 'string') return;
    if (d.header?.identity?.api_id !== 1005) return;
    try {
      const parsed = JSON.parse(d.data) as { volume?: number };
      if (parsed.volume === undefined) return;
      const level = Math.round(parsed.volume / 10); // 0-100 → 0-10
      this.settingsState.volume = level;
      this.settingsPage?.setState({ volume: level });
      this.settingsDrawer?.setState({ volume: level });
    } catch { /* malformed */ }
  }

  /** Cloud / internet-remote permission echo (rm_con topic).
   *  GET (api_id 1001) and SET (api_id 1002) both return
   *  `{ enable_status: 1|2 }` — 2 means enabled. From NetPermissionModel.kt. */
  private handlePermissionNetResponse(data: unknown): void {
    const d = data as {
      header?: { status?: { code?: number } };
      data?: string;
    };
    if (d.header?.status?.code !== 0 || typeof d.data !== 'string') return;
    try {
      const parsed = JSON.parse(d.data) as { enable_status?: number };
      if (parsed.enable_status === undefined) return;
      const on = parsed.enable_status === 2;
      this.settingsState.internetRemoteOn = on;
      this.settingsPage?.setState({ internetRemoteOn: on });
      this.settingsDrawer?.setState({ internetRemoteOn: on });
    } catch { /* malformed */ }
  }

  private handleObstacleResponse(data: unknown): void {
    const d = data as {
      header?: { identity?: { api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    if (d.header?.identity?.api_id === 1002 && d.header?.status?.code === 0 && typeof d.data === 'string') {
      try {
        const parsed = JSON.parse(d.data) as { enable?: boolean };
        if (parsed.enable !== undefined) {
          this.hudSeen.avoid = true;
          this.settingsState.radarOn = parsed.enable;
          this.settingsPage?.setState({ radarOn: parsed.enable });
          this.settingsDrawer?.setState({ radarOn: parsed.enable });
        }
      } catch { /* malformed */ }
    }
  }

  private handleNetworkStatus(status: string): void {
    let type: string;
    if (status === 'NetworkStatus.ON_4G_CONNECTED') {
      type = '4G';
    } else if (status === 'NetworkStatus.ON_WIFI_CONNECTED') {
      // Use actual connection mode — WiFi could be STA-L or STA-T
      type = this.connectionConfig?.mode || 'STA-L';
    } else if (status === 'Undefined' || status === 'NetworkStatus.DISCONNECTED') {
      setTimeout(() => this.pollNetworkType(), 500);
      return;
    } else {
      type = status;
    }
    this.robotState.networkType = type;
    this.navBar?.setNetworkType(type);
    this.mappingPage?.setNetworkType(type);
  }

  private handleMultipleState(_data: unknown): void {
    // Reserved
  }

  private handleLidarState(data: unknown): void {
    // rt/utlidar/lidar_state provides lidar health/status info
    const d = data as Record<string, unknown>;
    this.robotState.lidarState = JSON.stringify(d);
    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  private handleSelfTest(data: unknown): void {
    const d = data as Record<string, unknown>;
    const result = JSON.stringify(d);
    if (!this.robotState.selfTestResults.includes(result)) {
      this.robotState.selfTestResults.push(result);
    }
    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  private handleBashrunnerResponse(data: unknown): void {
    const d = data as {
      header?: { identity?: { id?: number; api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    const code = d.header?.status?.code;
    const id = d.header?.identity?.id;
    const scriptLine = id !== undefined ? this.bashrunnerPending.get(id) : undefined;
    if (id !== undefined) this.bashrunnerPending.delete(id);
    const scriptName = scriptLine ? scriptLine.split(' ')[0] : '?';

    if (code !== 0 || typeof d.data !== 'string') {
      if (scriptLine) log.ui.warn(`[bashrunner] ${scriptName} failed (code=${code})`);
      // Optimistic SettingsPage toggles need to be reverted on failure —
      // re-fire get_rfpower.sh to put the UI back in sync with the dog.
      if (
        scriptName === 'demarcate_turnon_clicker.sh' ||
        scriptName === 'demarcate_turnoff_clicker.sh' ||
        scriptName === 'set_remote_id.sh'
      ) {
        this.runBashScript('get_rfpower.sh');
      }
      return;
    }

    let info: unknown;
    let result: string | undefined;
    try {
      const parsed = JSON.parse(d.data) as { result?: string; info?: unknown; type?: string };
      info = parsed.info;
      result = parsed.result;
    } catch {
      info = d.data;
    }

    // Route by script. The robot replies with `info` shaped per script:
    //   * get_ip_address.sh        -> { wlan0: "...", wlan1: "..." }
    //   * get_hardware_version.sh  -> "10"   (formatted as "2.<n/10>.<n%10>")
    //   * get_software_version.sh  -> "1.4.6"
    //   * get_whole_packet_version.sh -> firmware string
    //
    // Go2 firmware doesn't reliably echo the request `id` back, so script
    // correlation can fail and `scriptName` ends up as '?'. In that case
    // — and on the explicit whole_packet_version path — populate
    // firmwareVersion. This matches main's universal "any bashrunner
    // success → firmware version" behaviour and restores Go2.
    switch (scriptName) {
      case 'get_ip_address.sh': {
        if (info && typeof info === 'object') {
          const ips = info as { wlan0?: string; wlan1?: string; eth0?: string };
          const ip = ips.wlan0 || ips.wlan1 || ips.eth0 || '';
          if (ip) this.robotState.ipAddress = ip;
        }
        break;
      }
      case 'get_hardware_version.sh': {
        // G1 BaseInfoViewModel/G1dInfoViewModel format the version as
        // (info/10) + "." + (info%10) — e.g. info=10 -> "1.0", info=12 -> "1.2".
        // (Our earlier "2.x.x" form added a spurious leading "2.".)
        const raw = typeof info === 'string' ? info : typeof info === 'number' ? String(info) : '';
        const n = parseInt(raw, 10);
        if (!Number.isNaN(n)) {
          this.robotState.hardwareVersion = `${Math.floor(n / 10)}.${n % 10}`;
        }
        break;
      }
      case 'get_software_version.sh': {
        if (typeof info === 'string') this.robotState.softwareVersion = info;
        break;
      }
      case 'get_rfpower.sh': {
        // Bound when info == "1", off otherwise. RemoteBindActivity.kt:95
        // compares `info` against IcyHeaders.REQUEST_HEADER_ENABLE_METADATA_VALUE
        // — an ExoPlayer constant whose value is literally the string "1"
        // (so reading the decompiled Kotlin as `info == "enable"` is
        // misleading; the wire value is "1"/"0").
        const infoStr = typeof info === 'string' ? info.trim() : '';
        const on = infoStr === '1';
        this.settingsState.remoteSwitchOn = on;
        this.settingsPage?.setState({ remoteSwitchOn: on });
        this.settingsDrawer?.setState({ remoteSwitchOn: on });
        // If the switch is on, fetch the bound ID — APK does the same.
        if (on) this.runBashScript('get_rfid.sh');
        else {
          this.settingsPage?.setState({ remoteId: '' });
          this.settingsDrawer?.setState({ remoteId: '' });
        }
        break;
      }
      case 'get_rfid.sh': {
        const rid = typeof info === 'string' ? info.trim() : '';
        this.settingsState.remoteId = rid;
        this.settingsPage?.setState({ remoteId: rid });
        this.settingsDrawer?.setState({ remoteId: rid });
        break;
      }
      case 'demarcate_turnon_clicker.sh': {
        // Succeeded — radio is on. Re-fetch ID if we don't have one yet.
        this.settingsState.remoteSwitchOn = true;
        this.settingsPage?.setState({ remoteSwitchOn: true });
        this.settingsDrawer?.setState({ remoteSwitchOn: true });
        if (!this.settingsState.remoteId) this.runBashScript('get_rfid.sh');
        break;
      }
      case 'demarcate_turnoff_clicker.sh': {
        this.settingsState.remoteSwitchOn = false;
        this.settingsState.remoteId = '';
        this.settingsPage?.setState({ remoteSwitchOn: false, remoteId: '' });
        this.settingsDrawer?.setState({ remoteSwitchOn: false, remoteId: '' });
        break;
      }
      case 'set_remote_id.sh': {
        // APK refetches the ID on success — do the same.
        this.runBashScript('get_rfid.sh');
        break;
      }
      case 'get_whole_packet_version.sh':
      default: {
        const v = typeof info === 'string' ? info : (result || (typeof d.data === 'string' ? d.data : ''));
        if (v) this.robotState.firmwareVersion = v;
        break;
      }
    }

    if (this.currentScreen === 'status' && this.statusPage) {
      this.statusPage.update(this.robotState);
    }
  }

  /** mcf 1:1 (the app's sQ): when a Lock/Run/StaticWalk/Endurance command is
   *  acked with code 0, seed go2McfLast so the highlight holds even while the
   *  robot reports BalanceStand in error_code. Correlated by request id, which
   *  the robot echoes in header.identity.id. */
  private handleSportResponse(data: unknown): void {
    const d = data as { header?: { identity?: { id?: number }; status?: { code?: number } } };
    const id = d.header?.identity?.id;
    this.trickOrTreat?.danceResponse(id, d.header?.status?.code);
    if (id === undefined) return;
    const seed = this.mcfSeedPending.get(id);
    if (seed === undefined) return;
    this.mcfSeedPending.delete(id);
    if (d.header?.status?.code === 0) go2McfSeedState(seed);
  }

  private handleMotionSwitcherResponse(data: unknown): void {
    const d = data as {
      header?: { identity?: { api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    if (d.header?.status?.code === 0 && typeof d.data === 'string') {
      try {
        const parsed = JSON.parse(d.data) as { name?: string; mode?: string };
        this.robotState.motionMode = parsed.name || parsed.mode || d.data;
      } catch {
        this.robotState.motionMode = d.data;
      }
      if (this.currentScreen === 'status' && this.statusPage) {
        this.statusPage.update(this.robotState);
      }
    }
  }

  private handleRobotStateResponse(data: unknown): void {
    // Generic response group is emitted upstream in handleTopicMessage
    // via logResponse(). This method only handles the *behavioural*
    // side-effects (ServiceSwitch protected-status, re-fetch).
    const d = data as {
      header?: { identity?: { api_id?: number }; status?: { code?: number } };
      data?: string;
    };
    const apiId = d.header?.identity?.api_id;

    // ServiceSwitch response (1001) — when the toggle succeeds, re-fetch
    // the service list so the UI reflects the new state.
    if (apiId === 1001) {
      if (typeof d.data === 'string') {
        try {
          const parsed = JSON.parse(d.data) as { status?: number };
          if (parsed.status === 5) {
            // Protected service error (5202) — logResponse already
            // warned on the non-zero header code; flag the specific
            // sub-status for clarity.
            log.ui.warn('[robot_state] service-switch: protected service (status=5)');
          }
        } catch { /* ignore */ }
      }
      this.requestServiceReport();
    }
  }

  /** G1 machine/robot-type response (rt/api/robot_type_service, api 1001).
   *  Payload JSON carries `robot_type` as a string number; store it and
   *  refresh the Status → System tile. */
  private handleRobotTypeResponse(data: unknown): void {
    const d = data as { data?: unknown };
    try {
      let inner: any = d?.data;
      if (typeof inner === 'string') inner = JSON.parse(inner);
      const raw = inner?.robot_type;
      const num = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
      if (!Number.isNaN(num)) {
        this.robotState.machineType = num;
        if (this.currentScreen === 'status' && this.statusPage) {
          this.statusPage.update(this.robotState);
        }
      }
    } catch (err) {
      log.ui.error('robot_type parse failed:', err);
    }
  }

  private handleServiceState(data: unknown): void {
    // rt/servicestate may arrive as a JSON string (double-encoded) or parsed array
    let entries: Array<{ name: string; status: number; protect: number | boolean; version?: string }>;
    if (typeof data === 'string') {
      try {
        entries = JSON.parse(data);
      } catch {
        log.ui.warn('[go2:ui] Failed to parse service state string');
        return;
      }
    } else if (Array.isArray(data)) {
      entries = data;
    } else {
      return;
    }

    this.serviceEntries = entries.map((e) => ({
      name: e.name,
      status: e.status,
      protect: !!e.protect,  // convert 0/1 to boolean
      version: e.version || '',
    }));

    if (this.currentScreen === 'services' && this.servicesPage) {
      this.servicesPage.update(this.serviceEntries);
    }
  }

  private requestServiceReport(): void {
    // API 1002: SetReportFreq — tells robot to publish service list to rt/servicestate
    // Duration 60s, auto-repeat before expiry
    this.publishRequestLogged(
      RTC_TOPIC.ROBOT_STATE,
      1002,
      JSON.stringify({ interval: 2, duration: 60 }),
      { label: 'robot_state/set-report-freq' },
    );

    // Clear any existing timer and set up auto-repeat before the 60s expires
    if (this.serviceReportTimer) clearInterval(this.serviceReportTimer);
    this.serviceReportTimer = setInterval(() => {
      if (this.currentScreen === 'services' && this.dataHandler) {
        this.publishRequestLogged(
          RTC_TOPIC.ROBOT_STATE,
          1002,
          JSON.stringify({ interval: 2, duration: 60 }),
          { label: 'robot_state/set-report-freq (repeat)' },
        );
      } else {
        // Stop repeating if we left the services screen
        if (this.serviceReportTimer) {
          clearInterval(this.serviceReportTimer);
          this.serviceReportTimer = null;
        }
      }
    }, 50_000); // Re-request at 50s (before 60s expiry)
  }

  private toggleService(name: string, enable: boolean): void {
    // API 1001: ServiceSwitch
    this.publishRequestLogged(
      RTC_TOPIC.ROBOT_STATE,
      1001,
      JSON.stringify({ name, switch: enable ? 1 : 0 }),
      { label: `robot_state/service-switch ${name}=${enable ? 'on' : 'off'}` },
    );
  }

  // ── Audio PTT ──

  private async onPttStart(): Promise<void> {
    if (this.pttActive || !this.dataHandler) return;
    this.pttActive = true;

    try {
      this.audioRecorder = new AudioRecorder();
      await this.audioRecorder.start();
      this.publishRequestLogged(RTC_TOPIC.AUDIOHUB, 4001, '{}', { label: 'audiohub/enter-megaphone' });
    } catch (err) {
      log.ui.error('PTT audio start failed:', err);
      this.pttActive = false;
    }
  }

  private async onPttEnd(): Promise<void> {
    if (!this.pttActive || !this.dataHandler) return;
    this.pttActive = false;

    try {
      const wav = await this.audioRecorder?.stop();
      this.audioRecorder?.destroy();
      this.audioRecorder = null;

      if (wav) {
        await this.uploadAudioChunks(wav);
      }
      this.publishRequestLogged(RTC_TOPIC.AUDIOHUB, 4002, '{}', { label: 'audiohub/exit-megaphone' });
    } catch (err) {
      log.ui.error('PTT end error:', err);
    }
  }

  private onAudioMonitorStart(): void {
    this.audioMonitorActive = true;
    if (this.audioEl) {
      this.audioEl.play().catch(() => {});
    }
  }

  private onAudioMonitorStop(): void {
    this.audioMonitorActive = false;
    if (this.audioEl) {
      this.audioEl.pause();
    }
  }

  /** Send an audiohub request and resolve with the robot's response payload
   *  (the parsed `data` field). Correlates request→response by request id;
   *  times out after 5 s so callers never hang. */
  private publishAudioRequest(apiId: number, payload: string, checked = false): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.dataHandler) {
        if (checked) reject(new Error('Go2 is disconnected.')); else resolve(null);
        return;
      }
      const reqId = this.publishRequestLogged(RTC_TOPIC.AUDIOHUB, apiId, payload, {
        label: `audiohub/api-${apiId}`,
      });
      if (reqId === undefined) {
        if (checked) reject(new Error('Could not send the audio request.')); else resolve(null);
        return;
      }
      const timer = window.setTimeout(() => {
        this.audioPending.delete(reqId);
        if (checked) reject(new Error('Go2 did not answer the audio request.')); else resolve(null);
      }, 10000);
      this.audioPending.set(reqId, (data, code) => {
        clearTimeout(timer);
        if (checked && code !== 0) { reject(new Error('Go2 could not complete the audio request.')); return; }
        // Cache list responses so the player can render them instantly.
        if (apiId === 1001 && data != null) this.audioListCache = data;
        resolve(data);
      });
    });
  }

  /** Apply an audiohub play-state push (rt/audiohub/player/state) to the
   *  audio player(s) so the playing indicator tracks the robot. The payload
   *  may arrive as a JSON string or a parsed object. */
  private handleAudioPlayState(data: unknown): void {
    let state: { is_playing?: boolean; current_audio_unique_id?: string | null } | null = null;
    try {
      let d: any = data;
      if (typeof d === 'string') d = JSON.parse(d);
      // Some transports wrap the payload under `.data`.
      if (d && typeof d === 'object' && d.data !== undefined && d.is_playing === undefined) {
        d = typeof d.data === 'string' ? JSON.parse(d.data) : d.data;
      }
      if (d && typeof d === 'object') state = d;
    } catch {
      return;
    }
    if (!state) return;
    this.audioPlaying = !!state?.is_playing;
    this.trickOrTreat?.playbackState(state);
    this.settingsPage?.setAudioPlayState(state);
    this.settingsDrawer?.setAudioPlayState(state);
  }

  /** G1 play-state signal (rt/audio_msg/filter). The payload is a std_msgs
   *  String whose JSON carries `play_state`; play_state === 0 means playback
   *  stopped, so we clear the player's playing indicator. (G1 never publishes
   *  the Go2-style rt/audiohub/player/state topic.) */
  private handleAudioMsgFilter(data: unknown): void {
    try {
      let d: any = data;
      // std_msgs/String wrapper: { data: "<json>" }
      if (d && typeof d === 'object' && typeof d.data === 'string' && d.play_state === undefined) {
        d = d.data;
      }
      if (typeof d === 'string') d = JSON.parse(d);
      if (!d || typeof d !== 'object' || !('play_state' in d)) return;
      if (Number(d.play_state) === 0) {
        this.settingsPage?.setAudioPlayState({ is_playing: false });
        this.settingsDrawer?.setAudioPlayState({ is_playing: false });
      }
    } catch {
      /* ignore malformed audio_msg */
    }
  }

  /** Route an audiohub response back to the awaiting publishAudioRequest. */
  private handleAudiohubResponse(data: unknown): void {
    const d = data as { header?: { identity?: { id?: number }; status?: { code?: number } }; data?: unknown };
    const id = d?.header?.identity?.id;
    if (id === undefined) return;
    const resolver = this.audioPending.get(id);
    if (resolver) {
      this.audioPending.delete(id);
      resolver(d?.data, d?.header?.status?.code);
    }
  }

  // ── G1 Demo Teaching ──────────────────────────────────────────────────────

  /** Send an arm-service request and await its response. Resolves with the
   *  robot status code (0 = ok; 7404 = FSM unavailable) plus the data payload. */
  private publishArmRequest(apiId: number, payload: string = ''): Promise<{ code: number; data: unknown }> {
    return new Promise((resolve) => {
      // Default to an EMPTY-STRING parameter (not '{}') — the official frontend
      // sends parameter:"" for no-param requests, and the teaching stop (7110
      // with no param) only finalizes when the parameter is empty. Sending
      // '{}' is read as a heartbeat and recording never stops.
      const reqId = this.publishRequestLogged(RTC_TOPIC.G1_ARM_REQUEST, apiId, payload, {
        label: `teaching/api-${apiId}`,
      });
      if (reqId === undefined) { resolve({ code: -1, data: null }); return; }
      const timer = window.setTimeout(() => {
        this.armPending.delete(reqId);
        resolve({ code: -1, data: null });
      }, 10000);
      this.armPending.set(reqId, (r) => { clearTimeout(timer); resolve(r); });
    });
  }

  /** Route an arm/response back to the awaiting publishArmRequest. */
  private handleArmResponse(data: unknown): void {
    const d = data as { header?: { identity?: { id?: number }; status?: { code?: number } }; data?: unknown };
    const id = d?.header?.identity?.id;
    if (id === undefined) return;
    const resolver = this.armPending.get(id);
    if (resolver) {
      this.armPending.delete(id);
      resolver({ code: d?.header?.status?.code ?? 0, data: d?.data });
    }
  }

  /** rt/arm/action/state { id } — drives the teaching create/play state
   *  machine (record: -1 active / 0 saved; play: 0 idle / 99 prep / 100 run). */
  private handleArmActionState(data: unknown): void {
    // The robot streams this ~10×/s; only forward it while the teaching page
    // is open (record: id -1 active / 0 saved; play: 0 idle / 99 prep / 100 run).
    if (!this.teachingPage) return;
    let id: number | undefined;
    try {
      let v: any = data;
      if (typeof v === 'string') v = JSON.parse(v);
      // Some transports wrap the payload under `.data` (std_msgs/String).
      if (v && typeof v === 'object' && v.id === undefined && v.data !== undefined) {
        v = typeof v.data === 'string' ? JSON.parse(v.data) : v.data;
      }
      if (v && typeof v === 'object' && typeof v.id === 'number') id = v.id;
    } catch { return; }
    if (id !== undefined) this.teachingPage.setActionState(id);
  }

  /** Parse the teaching list response (api 7107). The robot returns
   *  [[presets],[recorded]] — the app shows index [1]. Accepts a JSON string
   *  or an already-parsed value. */
  private parseTeachList(data: unknown): TeachAction[] {
    let v: any = data;
    try { if (typeof v === 'string') v = JSON.parse(v); } catch { return []; }
    const recorded = Array.isArray(v) ? (v.length > 1 ? v[1] : v[0]) : null;
    if (!Array.isArray(recorded)) return [];
    return recorded
      .filter((a) => a && typeof a.name === 'string')
      .map((a) => ({ name: a.name, id: Number(a.id ?? 0), time: Number(a.time ?? 0) }));
  }

  private startTeachHeartbeat(): void {
    this.stopTeachHeartbeat();
    const beat = JSON.stringify({ action_name: '' });
    this.teachHeartbeat = window.setInterval(() => {
      // Keepalive (1 Hz) — sent silently via the raw channel so it doesn't
      // flood the request log during a recording.
      this.dataHandler?.publishRequest(RTC_TOPIC.G1_ARM_REQUEST, G1_TEACH_API.START, beat);
    }, 1000);
  }

  private stopTeachHeartbeat(): void {
    if (this.teachHeartbeat) { clearInterval(this.teachHeartbeat); this.teachHeartbeat = 0; }
  }

  private showTeachingScreen(): void {
    this.currentScreen = 'teaching';
    this.root.innerHTML = '';
    this.root.className = 'app-root teaching-screen';
    this.btStatusIcon?.setVisible(true); this.themeToggle?.setVisible(true);
    this.accountStatusIcon?.setVisible(true);
    this.errorsBadgeFloating?.setVisible(true);

    this.teachingPage = new TeachingPage(this.root, () => this.goToHub(), {
      getList: async () => {
        const r = await this.publishArmRequest(G1_TEACH_API.LIST, '');
        return this.parseTeachList(r.data);
      },
      play: async (name) => (await this.publishArmRequest(G1_TEACH_API.PLAY, JSON.stringify({ action_name: name }))).code,
      stopPlay: () => { void this.publishArmRequest(G1_TEACH_API.ARM_TEACH); },
      damp: () => { this.publishRequestLogged(RTC_TOPIC.SPORT_MOD, G1_SPORT_DAMP, JSON.stringify({ data: 1 }), { label: 'teaching/damp' }); },
      rename: async (oldName, newName) =>
        (await this.publishArmRequest(G1_TEACH_API.RENAME, JSON.stringify({ pre_name: oldName, new_name: newName }))).code,
      remove: async (name) => (await this.publishArmRequest(G1_TEACH_API.DELETE, JSON.stringify({ action_name: name }))).code,
      startRecord: async (name) => {
        const r = await this.publishArmRequest(G1_TEACH_API.START, JSON.stringify({ action_name: name }));
        if (r.code === 0) this.startTeachHeartbeat();
        return r.code;
      },
      stopRecord: async () => {
        this.stopTeachHeartbeat();
        return (await this.publishArmRequest(G1_TEACH_API.START)).code; // no param = finalize
      },
      pauseRecord: (pause) => { void this.publishArmRequest(G1_TEACH_API.PAUSE, JSON.stringify({ pause })); },
      deleteRecord: (name) => {
        this.stopTeachHeartbeat();
        void this.publishArmRequest(G1_TEACH_API.DELETE, JSON.stringify({ action_name: name }));
      },
    });
  }

  private async handleAudioUpload(file: File, onProgress?: (pct: number) => void): Promise<void> {
    if (!this.dataHandler) return;

    try {
      // The robot's audiohub only accepts WAV, so decode-and-re-encode any
      // picked file (MP3/OGG/M4A/WAV) to 16-bit PCM WAV before uploading.
      const wav = await convertFileToWav(file);
      const bytes = new Uint8Array(wav);

      // Enforce the robot's 10 MB ceiling (post-conversion). At 16 kHz mono
      // that's ~5 minutes of audio.
      const MAX_BYTES = 10 * 1024 * 1024;
      if (bytes.length > MAX_BYTES) {
        const mb = (bytes.length / 1024 / 1024).toFixed(1);
        const mins = Math.floor((MAX_BYTES - 44) / (16000 * 2) / 60);
        alert(
          `Converted audio is ${mb} MB — over the robot's 10 MB limit.\n` +
          `Please pick a clip under ~${mins} minutes.`,
        );
        throw new Error('audio exceeds 10MB after conversion');
      }

      const filename = file.name.replace(/\.[^/.]+$/, '');
      await this.uploadWavToLibrary(wav, filename, onProgress);
    } catch (err) {
      log.ui.error('Audio upload failed:', err);
      throw err;
    }
  }

  /** Save a WAV buffer to the robot's audio library via api 2001 (chunked,
   *  base64, 60 KB blocks). Used by both file upload and the player's record
   *  button — both persist a named entry that shows up in the list (unlike the
   *  megaphone PTT path, which only broadcasts live and saves nothing). */
  private async uploadWavToLibrary(
    wav: ArrayBuffer,
    filename: string,
    onProgress?: (pct: number) => void,
    check?: () => void,
  ): Promise<void> {
    const bytes = new Uint8Array(wav);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const base64Data = btoa(binary);

    const createTime = Math.floor(Date.now() / 1000);
    const chunkSize = 61440;
    const chunks: string[] = [];
    for (let i = 0; i < base64Data.length; i += chunkSize) {
      chunks.push(base64Data.substring(i, i + chunkSize));
    }

    for (let i = 0; i < chunks.length; i++) {
      check?.();
      const payload = {
        current_block_index: i + 1,
        total_block_number: chunks.length,
        current_block_size: chunks[i].length,
        block_content: chunks[i],
        file_name: filename,
        file_type: 'wav',
        create_time: createTime,
        file_size: bytes.length,
      };
      await this.publishAudioRequest(2001, JSON.stringify(payload), !!check);
      check?.();
      onProgress?.(Math.round(((i + 1) / chunks.length) * 100));
    }
  }

  // ── Audio player record (saves to library, unlike the megaphone PTT) ──

  private async onAudioPlayerRecordStart(): Promise<void> {
    if (this.audioRecorder) return;
    try {
      this.audioRecorder = new AudioRecorder();
      await this.audioRecorder.start();
    } catch (err) {
      log.ui.error('Audio record start failed:', err);
      this.audioRecorder?.destroy();
      this.audioRecorder = null;
      throw err;
    }
  }

  private async onAudioPlayerRecordStop(onProgress?: (pct: number) => void): Promise<void> {
    const recorder = this.audioRecorder;
    this.audioRecorder = null;
    if (!recorder) return;
    try {
      const wav = await recorder.stop();
      recorder.destroy();
      if (!wav) throw new Error('That was too short to save. Hold the recording a little longer.');
      // Auto-name with the local time; user can rename via the kebab menu.
      const d = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const name = `Rec ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      // `check` makes a disconnect, a refusal or a timeout throw, so a recording that did not save is reported, not silently dropped.
      await this.uploadWavToLibrary(wav, name, onProgress, () => { if (!this.dataHandler) throw new Error('Go2 is disconnected.'); });
    } catch (err) {
      log.ui.error('Audio record save failed:', err);
      recorder.destroy();
      throw err;
    }
  }

  private async uploadAudioChunks(wav: ArrayBuffer): Promise<void> {
    if (!this.dataHandler) return;

    const base64 = Array.from(new Uint8Array(wav))
      .map(b => String.fromCharCode(b))
      .join('');
    const b64Str = btoa(base64);
    const chunkSize = 61440;
    const chunks = [];

    for (let i = 0; i < b64Str.length; i += chunkSize) {
      chunks.push(b64Str.substring(i, i + chunkSize));
    }

    for (let i = 0; i < chunks.length; i++) {
      const payload = {
        current_block_index: i + 1,
        total_block_number: chunks.length,
        current_block_size: chunks[i].length,
        block_content: chunks[i],
      };
      await this.publishRequestAsync(RTC_TOPIC.AUDIOHUB, 4003, JSON.stringify(payload));
    }

    // Calculate playback duration: (wav_size - 44_header_bytes) / (16000_hz * 2_bytes_per_sample)
    const playbackDuration = (wav.byteLength - 44) / (16000 * 2);
    // Wait for audio to finish playing before exiting megaphone mode
    // Add 500ms buffer for safety
    const delayMs = Math.ceil(playbackDuration * 1000) + 500;
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }

  private publishRequestAsync(topic: string, apiId: number, parameter?: string): Promise<void> {
    return new Promise((resolve) => {
      this.publishRequestLogged(topic, apiId, parameter, { label: `audiohub/upload-chunk` });
      // Small delay between chunks to avoid overwhelming the channel
      setTimeout(resolve, 50);
    });
  }

  // ── Connection ──

  private onConnectionValidated(config: ConnectionConfig): void {
    this.connectionPanel?.setStatus('Connected', 'success');
    if (this.validationTimer) clearTimeout(this.validationTimer);
    this.validationTimer = setTimeout(() => {
      this.validationTimer = null;
      if (!this.webrtc || this.connectionConfig !== config) return;
      this.enableVideoAndSubscribe();
      if (this.currentScreen === 'connection') {
        this.mobileNavigate(this.connectionTab === 'mapping' ? 'mapping' : 'control');
      }
    }, 150);
  }

  private async connect(config: ConnectionConfig): Promise<void> {
    if (this.webrtc) {
      this.disconnect();
      return;
    }

    this.connectionConfig = config;
    this.connectionPanel?.setConnecting(true);
    this.connectionPanel?.setStatus('Connecting...', 'info');

    const callbacks: ConnectionCallbacks = {
      onStateChange: (state: ConnectionState) => this.onStateChange(state),
      onValidated: () => this.onConnectionValidated(config),
      onMessage: (msg: DataChannelMessage) => {
        if (this.dataHandler) this.dataHandler.handleMessage(msg);
      },
      onVideoTrack: (stream: MediaStream) => {
        this.videoStream = stream;
        this.pipCamera?.setStream(stream);
        this.mappingPage?.setStream(stream);
        if (this.viewMode === 'video' && this.videoBg) {
          this.videoBg.style.display = 'block';
          playLiveVideo(this.videoBg, stream);
          if (this.noiseBgCanvas) this.noiseBgCanvas.style.display = 'none';
          this.stopBgNoise();
        }
      },
      onAudioTrack: (stream: MediaStream) => {
        if (!this.audioEl) {
          this.audioEl = document.createElement('audio');
          this.audioEl.style.cssText = 'position:absolute;width:0;height:0;opacity:0;';
          document.body.appendChild(this.audioEl);
        }
        this.audioEl.srcObject = stream;
      },
    };

    const onStep = (msg: string) => this.connectionPanel?.setStatus(msg, 'info');

    try {
      if (config.mode === 'STA-T') {
        await releaseRobotNetwork();
        // Remote: kick off WebRTC immediately — same UX as Local/AP. The
        // hub is shown in the onValidated callback.
        if (!config.token) throw new Error('Not logged in');
        if (!config.serialNumber) throw new Error('No robot selected');
        this.webrtc = await connectRemote(config.serialNumber, config.token, callbacks, onStep);
      } else {
        if (!config.ip) throw new Error('IP address required');
        await prepareRobotNetwork();
        this.webrtc = await connectLocal(config.ip, config.mode, callbacks, onStep, {
          sn: config.serialNumber,
          promptKey: (sn, opts) => promptAesKey(sn, opts),
        });
      }
      this.dataHandler = new DataChannelHandler(this.webrtc, callbacks);
      // Wire the error-message handler immediately — the robot sends its first
      // "errors" snapshot the same tick as "Validation Ok.", which is BEFORE
      // the onValidated callback runs. Don't wait for validation here.
      this.dataHandler.onErrorMessage = (type, data) => this.errorStore.applyWireMessage(type, data);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Connection failed';
      const message = config.mode === 'AP' && /not responding|fetch|timeout|network/i.test(raw)
        ? `Cannot reach Go2. Join its hotspot in ${wifiSettings}, then try Connect again.`
        : friendlyConnectError(raw);
      this.connectionPanel?.setStatus(message, 'error');
      this.connectionPanel?.setConnecting(false);
      this.webrtc?.close();
      this.webrtc = null;
      void releaseRobotNetwork().catch(() => {});
    }
  }

  private onStateChange(state: ConnectionState): void {
    switch (state) {
      case 'connecting':
        this.connectionPanel?.setStatus('WebRTC connecting...', 'info');
        break;
      case 'connected':
        this.connectionPanel?.setConnected(true);
        this.connectionPanel?.setStatus('Connected, awaiting validation...', 'info');
        break;
      case 'disconnected':
        if (!this.webrtc && this.currentScreen !== 'connection') break;
        if (this.currentScreen === 'connection') {
          // Failure during the initial handshake (e.g. 429 from con_ing,
          // peer reject). The catch block in connect() owns the error
          // message and webrtc cleanup; just reset the button state and
          // let the user see the panel error / retry. Calling disconnect()
          // here would wipe the panel and dump them to the landing screen
          // before the error message ever rendered.
          this.connectionPanel?.setConnecting(false);
        } else {
          // Lost connection while in hub/control/status — show message and go back
          this.disconnect();
          this.connectionPanel?.setStatus('Connection lost — robot disconnected', 'error');
        }
        break;
      case 'failed':
        if (this.currentScreen === 'connection') {
          this.connectionPanel?.setStatus('WebRTC connection failed — check network', 'error');
          this.connectionPanel?.setConnecting(false);
          this.webrtc?.close();
          this.webrtc = null;
        } else {
          this.disconnect();
          this.connectionPanel?.setStatus('WebRTC connection failed — check network', 'error');
        }
        break;
    }
  }

  // ── Robot Commands ──

  private sendStop(active: boolean): void {
    this.emergencyStopped = active;
    if (!active) return;
    if (simSession.active) { this.simMapper?.stop('Stopped'); const p = simSession.port(); p.drive(0, 0); p.stopMove(); return; }   // Simulator selected
    this.trickOrTreat?.cancel();
    // E-stop sends a priority Damp request. For G1/R1 the damp command
    // is encoded as api_id=7101 (G1State) with parameter {"data":1};
    // for Go2 it's the plain api_id=1001 (Damp). Both go to SPORT_MOD
    // with header.policy.priority=1 so the FSM bypasses the current
    // command queue. The old code sent Go2's StopMove + Damp on every
    // family, which G1 silently rejects with code 7404.
    if (isG1Family(cloudApi.connectFamily)) {
      this.publishRequestLogged(
        RTC_TOPIC.SPORT_MOD,
        7101,
        '{"data":1}',
        { priority: true, label: 'estop g1: damp (G1State data=1)' },
      );
    } else {
      this.publishRequestLogged(
        RTC_TOPIC.SPORT_MOD,
        SPORT_CMD.Damp,
        '{}',
        { priority: true, label: 'estop go2: damp' },
      );
    }
  }

  // ── Emergency-stop lockout ──
  //
  // While the e-stop is engaged the APK rejects joystick + action-bar
  // commands and surfaces a throttled toast (`ToastMsg("toastMsg_2")`)
  // — see `main-h84O7oJU.js` useOperaBarHook + useRTC handler. We do
  // the same: every guarded callsite calls `notifyEstopBlocked()` and
  // the throttle ensures the message never flashes more than once per
  // second even if the user keeps jiggling the joystick.
  private emergencyStopped = false;
  private estopToastEl: HTMLElement | null = null;
  private estopToastTimer: ReturnType<typeof setTimeout> | null = null;
  private estopToastLastShownAt = 0;

  /** True when the e-stop is engaged. Joystick + sport-action paths
   *  check this and bail with a toast rather than publishing. */
  private isEmergencyStopped(): boolean {
    return this.emergencyStopped;
  }

  /** Throttled "release the emergency stop first" toast — shows at most
   *  once per second, auto-dismisses after ~2.5 s. Mounts onto the
   *  control overlay so it sits below the navbar's e-stop button. */
  private notifyEstopBlocked(): void {
    this.notifyBlocked('Emergency stop engaged — swipe the red bar right to release.');
  }

  /** R1 click-time rules, mirroring the official webview's opera-bar handler
   *  (`switch (H)` in index-BXEK_QdB.js). It greys nothing out; it just
   *  refuses two cases on the way out:
   *    • Zero Torque unless the robot is already damping — the webview shows
   *      toastMsg_29 ("Please confirm that you are currently in the damping
   *      state") and sends nothing. The robot agrees: every locomotion state
   *      black-lists ZeroTorque, so it would answer 1001 anyway.
   *    • Run while already running — a no-op there, so don't spam the FSM.
   *  Returns false to swallow the click. */
  private r1ClickGuard(action: RobotAction): boolean {
    if (cloudApi.connectFamily !== 'R1' || action.apiId !== G1_STATE_API_ID) return true;
    const state = r1ModeToState(this.robotState.mode);
    if (action.g1Key === G1_STATE.ZeroTorque && state !== G1_STATE.Damp) {
      this.notifyBlocked('Zero Torque needs the robot to be in Damping first.');
      return false;
    }
    return !(action.g1Key === G1_STATE.Run && state === G1_STATE.Run);
  }

  /** Shared transient toast used by the guarded paths. Throttled to once per
   *  second so a held joystick (or a jabbed action row) can't strobe it. */
  private notifyBlocked(message: string): void {
    const now = performance.now();
    if (now - this.estopToastLastShownAt < 1000) return;
    this.estopToastLastShownAt = now;

    if (this.estopToastTimer) clearTimeout(this.estopToastTimer);
    if (!this.estopToastEl) {
      this.estopToastEl = document.createElement('div');
      this.estopToastEl.className = 'estop-blocked-toast';
      (this.controlUi ?? document.body).appendChild(this.estopToastEl);
    }
    this.estopToastEl.textContent = message;
    this.estopToastEl.classList.add('show');
    this.estopToastTimer = setTimeout(() => {
      this.estopToastEl?.classList.remove('show');
    }, 2500);
  }

  private clearEstopToast(): void {
    if (this.estopToastTimer) {
      clearTimeout(this.estopToastTimer);
      this.estopToastTimer = null;
    }
    this.estopToastEl?.remove();
    this.estopToastEl = null;
  }

  private sendRadarToggle(enabled: boolean): void {
    this.hudSeen.avoid = true;
    this.settingsState.radarOn = enabled;
    this.publishRequestLogged(
      RTC_TOPIC.OBSTACLES_AVOID, 1001,
      JSON.stringify({ enable: enabled }),
      { label: `obstacles_avoid/set-radar ${enabled ? 'on' : 'off'}` },
    );
  }

  private sendLidarToggle(enabled: boolean): void {
    this.settingsState.lidarOn = enabled;
    const state = enabled ? 'ON' : 'OFF';
    for (let i = 0; i < 5; i++) {
      setTimeout(() => this.dataHandler?.publish(RTC_TOPIC.LIDAR_SWITCH, state), i * 100);
    }
    if (!enabled) this.scene3d?.voxelMap.clear();
    this.scene3d?.robotModel.setRadarSpinning(enabled);
  }

  private sendLamp(level: number): void {
    this.hudSeen.lamp = true;
    this.settingsState.brightness = level;
    this.publishRequestLogged(
      RTC_TOPIC.VUI, 1005,
      JSON.stringify({ brightness: level }),
      { label: `vui/set-brightness ${level}` },
    );
  }

  /** Set the RGB status LED to a named colour (vui api_id 1007). `time` is the
   *  on-duration in seconds (999 ≈ persistent, matching the app); `flash_cycle`
   *  is the blink period in milliseconds (the SDK example uses 500). Colours:
   *  white/red/yellow/blue/green/cyan/purple. */
  private sendLed(color: string, blink: boolean): void {
    this.lastLed = { color, blink };
    const param: Record<string, unknown> = { color, time: 999 };
    if (blink) param.flash_cycle = 500;
    this.publishRequestLogged(
      RTC_TOPIC.VUI, 1007,
      JSON.stringify(param),
      { label: `vui/led-set ${color}${blink ? ' blink' : ''}` },
    );
  }

  /** Turn the RGB status LED off (vui api_id 1008). */
  private sendLedOff(): void {
    this.lastLed = 'off';
    this.publishRequestLogged(
      RTC_TOPIC.VUI, 1008, '{}',
      { label: 'vui/led-quit' },
    );
  }

  private sendVolume(level: number): void {
    this.hudSeen.volume = true;
    this.settingsState.volume = level;
    if (isG1Family(cloudApi.connectFamily)) {
      // G1 speaker volume is on the voice service, scale 0-100; map our 0-10
      // slider level back up (×10).
      this.publishRequestLogged(
        RTC_TOPIC.VOICE, 1006,
        JSON.stringify({ volume: level * 10 }),
        { label: `voice/set-volume ${level * 10}` },
      );
    } else {
      this.publishRequestLogged(
        RTC_TOPIC.VUI, 1003,
        JSON.stringify({ volume: level }),
        { label: `vui/set-volume ${level}` },
      );
    }
  }

  /** Toggle the dog's RF remote-control radio. APK fires
   *  demarcate_turnon_clicker.sh / demarcate_turnoff_clicker.sh via the
   *  BashRunner topic; the on path also re-fetches the bound ID. */
  private sendRemoteSwitch(enabled: boolean): void {
    this.runBashScript(enabled ? 'demarcate_turnon_clicker.sh' : 'demarcate_turnoff_clicker.sh');
  }

  /** Bind a new BLE remote by ID — APK fires set_remote_id.sh <id>.
   *  Response is followed by an automatic get_rfid.sh re-read. */
  private sendRemoteIdSet(id: string): void {
    const trimmed = id.trim();
    if (!trimmed) return;
    this.runBashScript(`set_remote_id.sh ${trimmed}`);
  }

  /** Toggle the cloud / internet remote-connection permission.
   *  rt/api/rm_con/request — api_id 1002, params { enable_status: 2|1 }.
   *  enable_status == 2 means enabled. Verified from NetPermissionModel.kt. */
  private sendInternetRemote(enabled: boolean): void {
    this.settingsState.internetRemoteOn = enabled;
    this.publishRequestLogged(
      RTC_TOPIC.PERMISSION_NET,
      1002,
      JSON.stringify({ enable_status: enabled ? 2 : 1 }),
      { label: `permission_net/set ${enabled ? 'on' : 'off'}` },
    );
  }

  private disconnect(): void {
    if (this.validationTimer) { clearTimeout(this.validationTimer); this.validationTimer = null; }
    this.mobileSuspend();
    this.driveViewport?.destroy(); this.driveViewport = null;
    const wasRemote = this.connectionConfig?.mode === 'STA-T';

    this.stopJoystickLoop();
    this.setActiveInputSource(null);
    this.stopBgNoise();
    this.dataHandler?.destroy();
    this.dataHandler = null;
    const closingConnection = this.webrtc;
    this.webrtc = null;
    closingConnection?.close();
    void releaseRobotNetwork().catch(() => {});
    this.videoStream = null;
    this.clearMainVideo();
    this.pipCamera?.destroy();
    this.pipCamera = null;
    this.navBar = null;
    this.actionBar = null;
    this.settingsDrawer?.destroy();
    this.settingsDrawer = null;
    this.audioEl?.pause();
    this.audioEl?.remove();
    this.audioEl = null;
    this.pttActive = false;
    this.audioMonitorActive = false;
    this.audioRecorder?.destroy();
    this.audioRecorder = null;
    this.audioListCache = null;
    this.audioPending.clear();
    this.armPending.clear();
    this.mcfSeedPending.clear();
    this.stopTeachHeartbeat();
    this.teachingPage?.destroy();
    this.teachingPage = null;
    this.clearEstopToast();
    this.emergencyStopped = false;
    this.statusPage = null;
    this.servicesPage = null;
    this.settingsPage = null;
    this.errorsPage = null;
    this.errorStore.clear();
    this.mappingPage?.destroy();
    this.mappingPage = null;
    this.accountPage?.destroy();
    this.accountPage = null;
    this.appSettingsPage?.destroy();
    this.appSettingsPage = null;
    this.serviceEntries = [];
    this.settingsState = {
      radarOn: false, lidarOn: true, volume: 0, brightness: 0, waistLocked: false,
      remoteSwitchOn: false, remoteId: '', internetRemoteOn: false,
      inputSources: [], activeInputSourceId: null,
    };
    if (this.serviceReportTimer) {
      clearInterval(this.serviceReportTimer);
      this.serviceReportTimer = null;
    }
    this.scene3d?.destroy();
    this.scene3d = null;
    this.viewMode = 'three';
    if (this.sceneToastTimer) { clearTimeout(this.sceneToastTimer); this.sceneToastTimer = null; }
    this.sceneToastEl?.remove();
    this.sceneToastEl = null;

    // Auto-connect means the hub is always backed by an active WebRTC
    // session. On disconnect (any mode) drop back to landing — re-entering
    // Connect → robot will re-establish the session.
    void wasRemote;
    this.connectionConfig = null;
    this.showLandingScreen();
  }
}
