/**
 * The one place that knows whether the app is driving the real dog or the simulator, and holds the
 * simulator connection. The Drive screen, the AI page and the Sim workspace all read it, so flipping
 * the choice anywhere flips it everywhere. Remembered between launches.
 */

import { native } from '../mobile/platform';
import { createSimPort, type SimPort } from './sim-adapter';
import { resolveSim } from './sim-transport';

export type ControlTarget = 'real' | 'sim';

const TARGET_KEY = 'go2_ai_target_v1';
const SIM_URL_KEY = 'go2_ai_sim_url_v1';
export const DEFAULT_SIM_URL = '/sim';   // the dev server forwards this to the simulator on :8399

class SimSession {
  private t: ControlTarget = localStorage.getItem(TARGET_KEY) === 'sim' ? 'sim' : 'real';
  private p: SimPort | null = null;
  private listeners = new Set<(t: ControlTarget) => void>();
  /** Told when the simulator is asked for something it cannot do (e.g. a trick). */
  unsupported: ((what: string) => void) | null = null;

  get target(): ControlTarget { return this.t; }
  get active(): boolean { return this.t === 'sim'; }
  get url(): string { return localStorage.getItem(SIM_URL_KEY) || DEFAULT_SIM_URL; }

  set(t: ControlTarget): void {
    if (t === this.t) return;
    this.t = t; localStorage.setItem(TARGET_KEY, t);
    if (t === 'sim') this.port();
    for (const l of this.listeners) l(t);
  }

  setUrl(url: string): void {
    localStorage.setItem(SIM_URL_KEY, url.trim() || DEFAULT_SIM_URL);
    this.p?.dispose(); this.p = null;
    if (this.t === 'sim') this.port();
  }

  /** The simulator connection (created on first use). */
  port(): SimPort {
    if (!this.p) {
      const t = resolveSim(this.url, native);     // the installed phone app reaches the simulator through its native HTTP bridge
      this.p = createSimPort({ baseUrl: t.baseUrl, headers: t.headers, pollMs: native ? 80 : 40, onUnsupported: w => this.unsupported?.(w) });
      this.p.start();
    }
    return this.p;
  }

  onChange(fn: (t: ControlTarget) => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
}

export const simSession = new SimSession();
