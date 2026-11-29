/**
 * Measures how loud an audio stream is (0-1), for the HUD's waveform. It only listens: the stream is not
 * connected to the speakers by this, so playback is not affected.
 */
export class LevelMeter {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Uint8Array<ArrayBuffer> | null = null;

  constructor(stream: MediaStream) {
    try {
      const Ctx = (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext | undefined;
      if (!Ctx) return;
      this.ctx = new Ctx(); this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 256;
      this.ctx.createMediaStreamSource(stream).connect(this.analyser); this.buf = new Uint8Array(this.analyser.fftSize);
    } catch { this.destroy(); }
  }

  /** Loudness right now, 0 (silence) to 1. */
  read(): number {
    if (!this.analyser || !this.buf) return 0;
    this.analyser.getByteTimeDomainData(this.buf);
    let sum = 0; for (const v of this.buf) { const x = (v - 128) / 128; sum += x * x; }
    return Math.min(1, Math.sqrt(sum / this.buf.length) * 3.2);
  }

  destroy(): void { try { void this.ctx?.close(); } catch { /* ignore */ } this.ctx = null; this.analyser = null; this.buf = null; }
}
