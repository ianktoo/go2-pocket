/**
 * 3D graphics settings for the simulator views. A preset sets everything at once; each option can then
 * be changed on its own (the preset shows as "Custom"). "Auto" picks a preset from the device's cores
 * and memory. Changes apply live to open 3D views, except smooth edges (anti-aliasing), which the
 * browser only allows when a view opens.
 */

export type Preset = 'auto' | 'low' | 'medium' | 'high' | 'custom';

export interface Gfx {
  preset: Preset;
  shadows: boolean;
  reflections: boolean;
  antialias: boolean;
  /** Highest device-pixel ratio to render at: 0.75 (light), 1 (normal) or 2 (native/sharp). */
  resolution: 0.75 | 1 | 2;
  fps: 30 | 60;
  fog: boolean;
  showFps: boolean;
}

type Concrete = Omit<Gfx, 'preset' | 'showFps'>;

export const PRESET_VALUES: Record<'low' | 'medium' | 'high', Concrete> = {
  low:    { shadows: false, reflections: false, antialias: false, resolution: 0.75, fps: 30, fog: false },
  medium: { shadows: true,  reflections: false, antialias: false, resolution: 1,    fps: 60, fog: true },
  high:   { shadows: true,  reflections: true,  antialias: true,  resolution: 2,    fps: 60, fog: true },
};

const KEY = 'go2_gfx_v1';

/** What this device can probably handle. */
export function autoPreset(): 'low' | 'medium' | 'high' {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
  const coarse = matchMedia('(pointer: coarse)').matches;           // phones and tablets
  if (!coarse && cores >= 8 && mem >= 8) return 'high';
  if (cores >= 6 && mem >= 4) return 'medium';
  return coarse && cores < 8 ? 'low' : 'medium';
}

const DEFAULT: Gfx = { preset: 'auto', ...PRESET_VALUES.medium, showFps: false };

function load(): Gfx {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Gfx> | null;
    if (!raw) return { ...DEFAULT };
    const preset = (['auto', 'low', 'medium', 'high', 'custom'] as const).includes(raw.preset as Preset) ? raw.preset as Preset : 'auto';
    const b = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
    return {
      preset, shadows: b(raw.shadows, true), reflections: b(raw.reflections, false), antialias: b(raw.antialias, false),
      resolution: raw.resolution === 0.75 || raw.resolution === 2 ? raw.resolution : 1, fps: raw.fps === 30 ? 30 : 60,
      fog: b(raw.fog, true), showFps: b(raw.showFps, false),
    };
  } catch { return { ...DEFAULT }; }
}

type Listener = (g: Gfx) => void;

class GfxManager {
  private g: Gfx = load();
  private listeners = new Set<Listener>();

  /** The saved choice (what the settings page shows). */
  get saved(): Gfx { return { ...this.g }; }

  /** What to actually render with: for Auto, the preset picked for this device. */
  get effective(): Gfx {
    if (this.g.preset !== 'auto') return { ...this.g };
    return { ...this.g, ...PRESET_VALUES[autoPreset()] };
  }

  setPreset(p: Preset): void {
    if (p === 'custom') return;
    this.g = p === 'auto' ? { ...this.g, preset: 'auto', ...PRESET_VALUES[autoPreset()] } : { ...this.g, preset: p, ...PRESET_VALUES[p] };
    this.commit();
  }

  /** Change one option; the preset becomes Custom. */
  set<K extends keyof Concrete | 'showFps'>(key: K, value: Gfx[K]): void {
    this.g = { ...this.g, [key]: value, preset: key === 'showFps' ? this.g.preset : 'custom' };
    this.commit();
  }

  onChange(fn: Listener): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  private commit(): void {
    try { localStorage.setItem(KEY, JSON.stringify(this.g)); } catch { /* private mode: keep it for this session */ }
    const e = this.effective; for (const l of this.listeners) { try { l(e); } catch { /* a view must not break settings */ } }
  }
}

export const gfx = new GfxManager();
