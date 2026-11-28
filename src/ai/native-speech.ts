/**
 * Speech recognition for the installed phone app. Android's WebView has no browser SpeechRecognition, so
 * this wraps the native one (via a Capacitor plugin) in the same shape VoiceController already uses. It
 * handles one phrase at a time: it listens, streams partial results (so a spoken "stop" is caught while you
 * are still talking), then reports the final text when the phone stops listening. The wake word is not
 * offered here: the native recognizer ends after every phrase and would beep between them.
 */

import { registerPlugin } from '@capacitor/core';

export interface SpeechPlugin {
  available(): Promise<{ available: boolean }>;
  checkPermissions(): Promise<{ speechRecognition: string }>;
  requestPermissions(): Promise<{ speechRecognition: string }>;
  start(o: { language?: string; maxResults?: number; partialResults?: boolean; popup?: boolean }): Promise<unknown>;
  stop(): Promise<void>;
  addListener(event: 'partialResults', f: (d: { matches?: string[] }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'listeningState', f: (d: { status: 'started' | 'stopped' }) => void): Promise<{ remove(): Promise<void> }>;
}

/** The app's own Android plugin (android/.../NativeSpeechPlugin.java). */
export const nativeSpeech = registerPlugin<SpeechPlugin>('NativeSpeech');

/** The recognizer class VoiceController expects (see src/ai/voice.ts), backed by the given plugin. */
export function createNativeRecognizer(plugin: SpeechPlugin) {
  return class NativeRecognizer {
    lang = 'en-US'; interimResults = true; continuous = false; maxAlternatives = 1;
    onresult: ((e: any) => void) | null = null;
    onerror: ((e: any) => void) | null = null;
    onend: (() => void) | null = null;
    private last = '';
    private finished = false;
    private handles: Array<{ remove(): Promise<void> }> = [];

    start(): void { void this.begin(); }
    stop(): void { void this.shutdown(false); }
    abort(): void { void this.shutdown(true); }

    private emit(text: string, isFinal: boolean): void {
      this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] });
    }

    private async begin(): Promise<void> {
      try {
        let perm = await plugin.checkPermissions();
        if (perm.speechRecognition !== 'granted') perm = await plugin.requestPermissions();
        if (perm.speechRecognition !== 'granted') { this.fail('not-allowed'); return; }
        if (!(await plugin.available()).available) { this.fail('service-not-allowed'); return; }
        this.handles.push(await plugin.addListener('partialResults', d => {
          const text = d.matches?.[0]?.trim(); if (!text || this.finished) return;
          this.last = text; this.emit(text, false);
        }));
        this.handles.push(await plugin.addListener('listeningState', d => { if (d.status === 'stopped') void this.complete(); }));
        await plugin.start({ language: this.lang, maxResults: 1, partialResults: true, popup: false });
      } catch { this.fail('audio-capture'); }
    }

    private async complete(): Promise<void> {
      if (this.finished) return;
      if (this.last) this.emit(this.last, true);      // the phone has stopped listening: what we heard last is the phrase
      await this.shutdown(false);
    }

    private fail(error: string): void { this.onerror?.({ error }); void this.shutdown(true); }

    private async shutdown(_silent: boolean): Promise<void> {
      if (this.finished) return; this.finished = true;
      for (const h of this.handles.splice(0)) { try { await h.remove(); } catch { /* ignore */ } }
      try { await plugin.stop(); } catch { /* already stopped */ }
      this.onend?.();
    }
  };
}
