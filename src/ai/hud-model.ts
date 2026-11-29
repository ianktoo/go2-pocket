/**
 * What the Drive screen's status HUD shows: a handful of tiny icons, like the speed readout a car projects
 * on its windscreen. This file only decides WHICH icons and in what state; the drawing is in
 * src/ui/components/status-hud.ts. Unknown values are shown as unknown, never guessed.
 */

export type HudState = 'on' | 'off' | 'warn' | 'unknown';

export interface HudData {
  mode: 'sim' | 'robot';
  connected: boolean;
  battery: number | null;            // percent, null = not known yet
  estopped: boolean;
  lamp: number | null;               // head lamp brightness 0-10
  led: { color: string; blink: boolean } | 'off' | null;   // the robot cannot report its LED: this is what this app last set
  volume: number | null;             // 0-10
  lidar: boolean | null;
  avoid: boolean | null;             // obstacle avoidance
  desk: boolean;
  speak: boolean;                    // Go answers out loud on the phone
  listening: boolean;
  checklistReady: boolean | null;
  /** Which microphone is open: this phone's (a spoken command, or push-to-talk) or the dog's (monitoring). */
  mic: 'off' | 'listening' | 'ptt' | 'dog';
  /** Sound coming out: the phone speaking Go's reply, or audio playing from the dog. level is 0-1 when it can be measured. */
  sound: { active: boolean; level: number | null; source: 'phone' | 'dog' | null };
}

export interface HudItem {
  id: string;
  label: string;
  state: HudState;
  /** Short text shown next to the icon (a number, a colour name), or ''. */
  value: string;
  /** One plain sentence for a tooltip / screen reader. */
  detail: string;
  /** A colour to paint on the icon (the LED). */
  swatch?: string;
}

export const LED_COLORS: Record<string, string> = {
  white: '#ffffff', red: '#ff3b30', yellow: '#ffd60a', blue: '#0a84ff', green: '#30d158', cyan: '#64d2ff', purple: '#bf5af2', orange: '#ff9f0a',
};
export const BATTERY_WARN = 30;

const level = (n: number | null): string => (n === null ? '' : String(Math.round(n)));

export function buildHud(d: HudData): HudItem[] {
  const robot = d.mode === 'robot';
  const out: HudItem[] = [];

  out.push({
    id: 'mode', label: robot ? 'Robot' : 'Simulator', state: d.connected ? 'on' : 'warn', value: robot ? 'ROBOT' : 'SIM',
    detail: `${robot ? 'The robot' : 'The simulator'} is ${d.connected ? 'connected' : 'not connected'}.`,
  });
  if (d.estopped) out.push({ id: 'estop', label: 'Emergency stop', state: 'warn', value: 'E-STOP', detail: 'The emergency stop is engaged.' });

  if (robot) {
    out.push(d.battery === null
      ? { id: 'battery', label: 'Battery', state: 'unknown', value: '', detail: 'Battery level not known yet.' }
      : { id: 'battery', label: 'Battery', state: d.battery < BATTERY_WARN ? 'warn' : 'on', value: `${level(d.battery)}%`, detail: `The dog's battery is at ${level(d.battery)}%.` });
    out.push(d.lamp === null
      ? { id: 'lamp', label: 'Head lamp', state: 'unknown', value: '', detail: 'Head lamp level not known yet.' }
      : { id: 'lamp', label: 'Head lamp', state: d.lamp > 0 ? 'on' : 'off', value: level(d.lamp), detail: d.lamp > 0 ? `The head lamp is at level ${level(d.lamp)} of 10.` : 'The head lamp is off.' });
    if (d.led === null) out.push({ id: 'led', label: 'Status LED', state: 'unknown', value: '', detail: 'The status LED colour is not set from this app yet.' });
    else if (d.led === 'off') out.push({ id: 'led', label: 'Status LED', state: 'off', value: '', detail: 'The status LED was switched off from this app.' });
    else out.push({ id: 'led', label: 'Status LED', state: 'on', value: d.led.color, swatch: LED_COLORS[d.led.color] ?? '#ffffff',
      detail: `The status LED is ${d.led.color}${d.led.blink ? ' and blinking' : ''}.` });
    out.push(d.volume === null
      ? { id: 'volume', label: 'Speaker volume', state: 'unknown', value: '', detail: 'Speaker volume not known yet.' }
      : { id: 'volume', label: 'Speaker volume', state: d.volume > 0 ? 'on' : 'off', value: level(d.volume), detail: d.volume > 0 ? `The speaker volume is ${level(d.volume)} of 10.` : 'The speaker is muted.' });
  }

  out.push(d.lidar === null
    ? { id: 'lidar', label: 'Lidar', state: 'unknown', value: '', detail: 'Lidar state not known yet.' }
    : { id: 'lidar', label: robot ? 'Lidar' : 'Lidar view', state: d.lidar ? 'on' : 'off', value: '', detail: robot ? `The lidar is ${d.lidar ? 'on' : 'off'}.` : `The lidar overlay is ${d.lidar ? 'on' : 'off'}.` });
  if (robot) out.push(d.avoid === null
    ? { id: 'avoid', label: 'Obstacle avoidance', state: 'unknown', value: '', detail: 'Obstacle avoidance state not known yet.' }
    : { id: 'avoid', label: 'Obstacle avoidance', state: d.avoid ? 'on' : 'off', value: '', detail: `Obstacle avoidance is ${d.avoid ? 'on' : 'off'}.` });

  const micLabel: Record<HudData['mic'], string> = { off: '', listening: 'LISTENING', ptt: 'TALKING', dog: 'DOG MIC' };
  out.push({ id: 'mic', label: d.mic === 'dog' ? "Dog's microphone" : 'Microphone', state: d.mic === 'off' ? 'off' : 'on', value: micLabel[d.mic],
    detail: d.mic === 'off' ? 'The microphone is off.' : d.mic === 'listening' ? "This phone's microphone is on, listening for a command." : d.mic === 'ptt' ? "This phone's microphone is on: you are talking through the dog's speaker." : "You are listening to the dog's microphone." });
  out.push({ id: 'wave', label: 'Sound', state: d.sound.active ? 'on' : 'off', value: '',
    detail: d.sound.active ? (d.sound.source === 'dog' ? "Sound is coming from the dog's speaker." : 'Go is speaking on this phone.') : 'No sound is playing.' });
  out.push({ id: 'desk', label: 'Desk mode', state: d.desk ? 'on' : 'warn', value: '', detail: d.desk ? 'Desk mode is on: Go stays in place.' : 'Desk mode is off: Go may walk, turn and dance.' });
  out.push({ id: 'voice', label: 'Voice', state: d.listening ? 'on' : d.speak ? 'on' : 'off', value: d.listening ? 'LISTENING' : '', detail: d.listening ? 'Listening for a command.' : d.speak ? 'Go speaks its replies out loud on this phone.' : 'Spoken replies are off.' });
  if (robot && d.checklistReady !== null) out.push({ id: 'check', label: 'Safety checklist', state: d.checklistReady ? 'on' : 'warn', value: '', detail: d.checklistReady ? 'The safety checklist is finished.' : 'The safety checklist is not finished.' });
  return out;
}

/** One sentence for a screen reader: only what needs attention, then the count of the rest. */
export function summarizeHud(items: HudItem[]): string {
  const warn = items.filter(i => i.state === 'warn').map(i => i.detail);
  return warn.length ? warn.join(' ') : 'Everything looks fine.';
}
