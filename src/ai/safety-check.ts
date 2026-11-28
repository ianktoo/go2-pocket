/**
 * The pre-use safety checklist for the real dog. Some items the app can check by itself (connected,
 * battery, e-stop released, desk mode on); the rest you tick after doing them. Ticks are remembered for
 * 12 hours, so the list is done once per outing, not forever. Pure logic: the screen lives in
 * src/ui/components/ai-safety-page.ts.
 */

export const TICKS_KEY = 'go2_ai_safety_ticks_v1';
export const TICK_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const MIN_BATTERY = 30;

/** What the app can see for itself. Unknown values count as "not OK yet". */
export interface AutoInputs {
  usingSim: boolean;
  connected: boolean;
  dogBattery: number;            // percent; 0 = not known yet
  phoneBattery: number | null;   // percent; null = this device cannot say (not a failure)
  estopped: boolean;
  desk: boolean;
  askFirst: boolean;
  wake: boolean;
}

export type Group = 'Before you start' | 'Test the dog' | 'At the venue';

export interface CheckItem { id: string; group: Group; title: string; hint: string; kind: 'auto' | 'manual' }

export const ITEMS: CheckItem[] = [
  { id: 'clear', group: 'Before you start', kind: 'manual', title: 'Clear, flat space', hint: 'Nobody within 2 metres, no stairs or edges, a floor that is not slippery.' },
  { id: 'connected', group: 'Before you start', kind: 'auto', title: 'Connected to the dog', hint: 'Connect to the robot first.' },
  { id: 'battery', group: 'Before you start', kind: 'auto', title: `Batteries above ${MIN_BATTERY}%`, hint: 'Charge the dog or the phone. The app refuses routines under 15%.' },
  { id: 'estop-off', group: 'Before you start', kind: 'auto', title: 'Red e-stop is released', hint: 'Swipe the red bar to release it.' },
  { id: 'desk', group: 'Before you start', kind: 'auto', title: 'Desk mode is on', hint: 'In AI settings, turn on Desk mode so Go stays in place.' },
  { id: 'ask', group: 'Before you start', kind: 'auto', title: 'Ask before moving is on', hint: 'In AI settings, turn on Ask before moving so you see each plan first.' },
  { id: 'estop-test', group: 'Test the dog', kind: 'manual', title: 'Tested the red e-stop', hint: 'Tap it: the dog goes limp. Swipe to release. Do this once with space around the dog.' },
  { id: 'stop-test', group: 'Test the dog', kind: 'manual', title: 'Tested STOP', hint: 'Start Say Hi, press STOP: the dog must stop at once. Try saying "stop" too.' },
  { id: 'turn-test', group: 'Test the dog', kind: 'manual', title: 'Checked turning', hint: 'Only with a lot of clear space: with Desk mode off, ask "turn left 45 degrees". It must turn left. Then turn Desk mode back on.' },
  { id: 'helper', group: 'At the venue', kind: 'manual', title: 'Someone is watching the dog', hint: 'A person who keeps children from touching or crowding it, and can reach the e-stop.' },
  { id: 'wake-off', group: 'At the venue', kind: 'auto', title: 'Wake word is off in loud rooms', hint: 'In AI settings, turn Wake word off. Use the buttons instead.' },
  { id: 'venue', group: 'At the venue', kind: 'manual', title: 'Tested the connection at the venue', hint: 'Connect there and run Say Hi once before people arrive.' },
  { id: 'backup', group: 'At the venue', kind: 'manual', title: 'Backup ready', hint: 'The official Unitree app is installed, in case this one has a problem.' },
];

export interface AutoResult { ok: boolean; text: string }

/** The live result for an automatic item, or null for a manual one. */
export function autoStatus(id: string, a: AutoInputs): AutoResult | null {
  switch (id) {
    case 'connected':
      if (a.usingSim) return { ok: true, text: 'Using the simulator: nothing real will move.' };
      return a.connected ? { ok: true, text: 'Connected.' } : { ok: false, text: 'Not connected to the dog yet.' };
    case 'battery': {
      if (a.usingSim) return { ok: true, text: 'Simulator.' };
      const dogKnown = a.dogBattery > 0, dogOk = dogKnown && a.dogBattery >= MIN_BATTERY;
      const phoneOk = a.phoneBattery === null || a.phoneBattery >= MIN_BATTERY;
      const parts = [dogKnown ? `Dog ${Math.round(a.dogBattery)}%` : 'Dog battery not known yet'];
      if (a.phoneBattery !== null) parts.push(`phone ${Math.round(a.phoneBattery)}%`);
      return { ok: dogOk && phoneOk, text: parts.join(', ') + '.' };
    }
    case 'estop-off': return a.estopped ? { ok: false, text: 'The e-stop is engaged.' } : { ok: true, text: 'Released.' };
    case 'desk': return a.desk ? { ok: true, text: 'On: Go stays in place.' } : { ok: false, text: 'Off: Go may walk, turn and dance.' };
    case 'ask': return a.askFirst ? { ok: true, text: 'On: you see each plan first.' } : { ok: false, text: 'Off: plans run without asking.' };
    case 'wake-off': return a.wake ? { ok: false, text: 'Wake word is on.' } : { ok: true, text: 'Off.' };
    default: return null;
  }
}

export interface Ticks { at: number; done: Record<string, boolean> }

export function loadTicks(now: number = Date.now()): Ticks {
  try {
    const raw = JSON.parse(localStorage.getItem(TICKS_KEY) ?? 'null') as Partial<Ticks> | null;
    if (raw && typeof raw.at === 'number' && now - raw.at <= TICK_LIFETIME_MS && raw.done && typeof raw.done === 'object') {
      const done: Record<string, boolean> = {};
      for (const it of ITEMS) if (it.kind === 'manual' && raw.done[it.id] === true) done[it.id] = true;
      return { at: raw.at, done };
    }
  } catch { /* fall through */ }
  return { at: now, done: {} };
}

export function saveTicks(t: Ticks): void { try { localStorage.setItem(TICKS_KEY, JSON.stringify(t)); } catch { /* private mode: lasts this session only */ } }

export function setTick(id: string, on: boolean, now: number = Date.now()): Ticks {
  const t = loadTicks(now);
  if (!ITEMS.some(i => i.id === id && i.kind === 'manual')) return t;
  const next: Ticks = { at: Object.keys(t.done).length ? t.at : now, done: { ...t.done, [id]: on } };
  if (!on) delete next.done[id];
  saveTicks(next); return next;
}

export function resetTicks(): void { try { localStorage.removeItem(TICKS_KEY); } catch { /* ignore */ } }

export interface Summary { total: number; done: number; pending: string[]; ready: boolean }

export function summarize(a: AutoInputs, t: Ticks): Summary {
  const pending: string[] = []; let done = 0;
  for (const it of ITEMS) {
    const ok = it.kind === 'auto' ? !!autoStatus(it.id, a)?.ok : t.done[it.id] === true;
    if (ok) done++; else pending.push(it.title);
  }
  return { total: ITEMS.length, done, pending, ready: pending.length === 0 };
}
