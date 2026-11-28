/**
 * Voice input: tap-to-talk and an optional wake word, built on the browser's
 * SpeechRecognition (Chrome / Edge / Android Chrome; needs a network connection
 * and microphone permission). Android's Capacitor WebView has no
 * SpeechRecognition, so there `supported` is false and the panel says so.
 *
 * Safety:
 *  - A spoken "stop" is matched ON DEVICE on every result, interim ones too, and
 *    never goes through the language model.
 *  - The wake word is off by default. Loud rooms cause missed and false wakes:
 *    use tap-to-talk there.
 *  - The recognizer is ignored while the phone is speaking, so the dog does not
 *    hear itself.
 */

/** "hey go", "hi go", "ok go", "hi five", "high five". */
const WAKE_RE = /\b(?:(?:hey|hi|ok|okay|hello)[\s,.!-]+(?:go|go ?2|go two|dog|robo|robot)|(?:hi|high)[\s-]?five)\b[\s,.!:;-]*/i;
const STOP_RE = /\b(?:stop|halt|freeze|abort|emergency)\b/i;

export interface WakeMatch { woke: boolean; command: string }

export function matchWake(text: string): WakeMatch {
  const m = WAKE_RE.exec(text);
  if (!m) return { woke: false, command: '' };
  return { woke: true, command: text.slice(m.index + m[0].length).trim() };
}

export function isStopPhrase(text: string): boolean { return STOP_RE.test(text); }

export type VoiceState = 'off' | 'wake' | 'armed' | 'once';

export interface VoiceHandlers {
  onCommand(text: string): void;
  onStop(): void;
  onState(state: VoiceState): void;
  onError(message: string): void;
  isSpeaking(): boolean;
}

interface Rec {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecCtor = new () => Rec;

export function recognitionCtor(): RecCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ARM_MS = 7000;

export class VoiceController {
  private rec: Rec | null = null;
  private mode: VoiceState = 'off';
  private armedUntil = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly h: VoiceHandlers, private readonly ctor: RecCtor | null = recognitionCtor(),
      private readonly now: () => number = () => Date.now()) {}

  get supported(): boolean { return this.ctor !== null; }
  get state(): VoiceState { return this.mode === 'wake' && this.now() < this.armedUntil ? 'armed' : this.mode; }

  startWake(): void { this.begin('wake'); }
  /** One utterance, then stop. */
  listenOnce(): void { this.begin('once'); }
  stop(): void { this.mode = 'off'; this.teardown(); this.h.onState('off'); }

  private begin(mode: 'wake' | 'once'): void {
    if (!this.ctor) { this.h.onError('Voice input is not available in this browser or WebView. Use Chrome or Edge, or type.'); return; }
    this.teardown();
    this.mode = mode; this.armedUntil = 0;
    this.h.onState(mode);
    this.spawn();
  }

  private spawn(): void {
    if (!this.ctor || this.mode === 'off') return;
    const r = new this.ctor();
    r.lang = 'en-US'; r.interimResults = true; r.continuous = this.mode === 'wake'; r.maxAlternatives = 1;
    r.onresult = e => this.onResult(e);
    r.onerror = e => {
      const err = String(e?.error ?? '');
      if (err === 'not-allowed' || err === 'service-not-allowed') { this.mode = 'off'; this.h.onError('Microphone permission was denied.'); this.h.onState('off'); }
      else if (err === 'network') { this.mode = 'off'; this.h.onError('Voice needs an internet connection.'); this.h.onState('off'); }
      else if (err === 'audio-capture') { this.mode = 'off'; this.h.onError('No microphone found.'); this.h.onState('off'); }
    };
    r.onend = () => {
      if (this.rec !== r) return;
      this.rec = null;
      if (this.mode === 'wake') this.restartTimer = setTimeout(() => this.spawn(), 300); // browsers end sessions on silence
      else if (this.mode === 'once') { this.mode = 'off'; this.h.onState('off'); }
    };
    this.rec = r;
    try { r.start(); } catch { this.rec = null; this.restartTimer = setTimeout(() => this.spawn(), 800); }
  }

  private onResult(e: any): void {
    for (let i = e.resultIndex ?? 0; i < e.results.length; i++) {
      const res = e.results[i]; const text: string = String(res?.[0]?.transcript ?? '');
      if (!text) continue;
      if (isStopPhrase(text)) { this.h.onStop(); continue; }          // never waits for "final", never asks the AI
      if (!res.isFinal || this.h.isSpeaking()) continue;
      this.final(text.trim());
    }
  }

  private final(text: string): void {
    if (this.mode === 'once') { this.mode = 'off'; this.teardown(); this.h.onState('off'); this.h.onCommand(text); return; }
    const m = matchWake(text);
    if (m.woke) {
      if (m.command) { this.armedUntil = 0; this.h.onState('wake'); this.h.onCommand(m.command); }
      else { this.armedUntil = this.now() + ARM_MS; this.h.onState('armed'); }
    } else if (this.now() < this.armedUntil) {
      this.armedUntil = 0; this.h.onState('wake'); this.h.onCommand(text);
    }
  }

  private teardown(): void {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const r = this.rec; this.rec = null;
    if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch { /* ignore */ } }
  }
}
