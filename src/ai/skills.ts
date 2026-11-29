/**
 * The skill allowlist and the plan validator: the safety gate between the
 * language model and the robot.
 *
 * The model never sees an api_id. It names skills from SKILLS; anything else
 * is rejected, numbers are clamped, prerequisites (e.g. standing up before
 * walking) are inserted, and the whole plan is bounded in length and time.
 *
 * Deliberately NOT here: flips, jumps, pounce, handstand, rage, wiggle, and
 * the 1029 "greet" (the dog fell backward on it). Add one only on purpose.
 */

import { SPORT_CMD } from '../protocol/topics';
import type { Posture } from './robot-port';

export type SkillName =
  | 'stand' | 'sit' | 'lie_down'
  | 'hello' | 'stretch' | 'heart' | 'dance_1' | 'dance_2'
  | 'walk' | 'turn' | 'wait';

export interface SkillDef {
  name: SkillName;
  description: string;
  kind: 'posture' | 'trick' | 'walk' | 'turn' | 'wait';
  apiId?: number;
  /** How long to wait after sending before the next step (estimates; tune on the dog). */
  settleMs: number;
  /** Posture the robot is in afterwards. */
  after?: Posture;
  /** Must be the last step of a plan (long, cannot be timed precisely). */
  mustBeLast?: boolean;
}

export const SKILLS: Record<SkillName, SkillDef> = {
  stand:    { name: 'stand',    kind: 'posture', apiId: SPORT_CMD.RecoveryStand, settleMs: 3000, after: 'standing',
              description: 'Stand up (from sitting or lying).' },
  sit:      { name: 'sit',      kind: 'posture', apiId: SPORT_CMD.Sit,           settleMs: 2500, after: 'sitting',
              description: 'Sit down.' },
  lie_down: { name: 'lie_down', kind: 'posture', apiId: SPORT_CMD.StandDown,     settleMs: 3000, after: 'lying',
              description: 'Lie down flat.' },
  hello:    { name: 'hello',    kind: 'trick',   apiId: SPORT_CMD.Hello,         settleMs: 5000, after: 'standing',
              description: 'Wave a paw / shake hand. Also use for "hi five" and greetings.' },
  stretch:  { name: 'stretch',  kind: 'trick',   apiId: SPORT_CMD.Stretch,       settleMs: 5000, after: 'standing',
              description: 'Take a bow / stretch like a cat.' },
  heart:    { name: 'heart',    kind: 'trick',   apiId: SPORT_CMD.FingerHeart,   settleMs: 5000, after: 'standing',
              description: 'Make a heart with a paw.' },
  dance_1:  { name: 'dance_1',  kind: 'trick',   apiId: SPORT_CMD.Dance1,        settleMs: 25000, after: 'standing', mustBeLast: true,
              description: 'Dance routine 1 (about 25 s). Must be the last step.' },
  dance_2:  { name: 'dance_2',  kind: 'trick',   apiId: SPORT_CMD.Dance2,        settleMs: 25000, after: 'standing', mustBeLast: true,
              description: 'Dance routine 2 (about 25 s). Must be the last step.' },
  walk:     { name: 'walk',     kind: 'walk',    settleMs: 0, after: 'standing',
              description: 'Walk forward. Params: meters (0.2-2, default 1).' },
  turn:     { name: 'turn',     kind: 'turn',    settleMs: 0, after: 'standing',
              description: 'Turn in place. Params: degrees (15-180, default 90), direction ("left" or "right").' },
  wait:     { name: 'wait',     kind: 'wait',    settleMs: 0,
              description: 'Pause. Params: seconds (0.5-10, default 1).' },
};

export const SKILL_NAMES = Object.keys(SKILLS) as SkillName[];

export const LIMITS = {
  maxSteps: 8,            // what the model may ask for
  maxExpandedSteps: 12,   // after prerequisite stands are inserted
  maxTotalMs: 120_000,
  walkMin: 0.2, walkMax: 2, walkTotalMax: 4,
  turnMin: 15, turnMax: 180, turnTotalMax: 360,
  waitMin: 0.5, waitMax: 10,
  sayMax: 160,
} as const;

/** Joystick deflections. Deliberately gentle. */
export const MOTION = {
  walkStick: 0.3,
  turnStick: 0.4,
  /** Conservative speeds used only to size timeouts and when odometry is missing. */
  walkAssumedMps: 0.15,
  fallbackWalkMps: 0.2,
  turnAssumedDps: 15,
  fallbackTurnDps: 25,
} as const;

export interface PlanStep {
  skill: SkillName;
  meters?: number;
  degrees?: number;
  direction?: 'left' | 'right';
  seconds?: number;
  /** Inserted by the validator (a prerequisite), not asked for. */
  auto?: boolean;
}

export interface ValidPlan {
  ok: true;
  steps: PlanStep[];
  say: string;
  warnings: string[];
  estimatedMs: number;
  /** The raw model output, kept so the plan can be re-validated against live posture. */
  source: unknown;
}
export interface InvalidPlan { ok: false; errors: string[]; say: string }
export type ValidatedPlan = ValidPlan | InvalidPlan;

export const walkTimeoutMs = (meters: number): number =>
  Math.min(20_000, 2500 + (meters / MOTION.walkAssumedMps) * 1000);
export const turnTimeoutMs = (degrees: number): number =>
  Math.min(20_000, 2500 + (degrees / MOTION.turnAssumedDps) * 1000);

export function stepDurationMs(s: PlanStep): number {
  switch (s.skill) {
    case 'walk': return walkTimeoutMs(s.meters ?? 1);
    case 'turn': return turnTimeoutMs(s.degrees ?? 90);
    case 'wait': return (s.seconds ?? 1) * 1000;
    default: return SKILLS[s.skill].settleMs;
  }
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v
  : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v)
  : undefined;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const normName = (s: string): string => s.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** Strip control characters and cap length; the text is shown/spoken, never executed. */
export function cleanSay(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, LIMITS.sayMax);
}

/**
 * Validate the model's `{ say, steps }` against the allowlist and limits.
 * `startPosture` is the robot's posture now; prerequisites are inserted so the
 * plan is safe from there. Pure function: no I/O.
 */
export function validatePlan(raw: unknown, startPosture: Posture = 'unknown', opts: { stationary?: boolean } = {}): ValidatedPlan {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as { say?: unknown; steps?: unknown };
  const say = cleanSay(obj.say);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Array.isArray(obj.steps)) return { ok: false, errors: ['"steps" must be an array (use [] to just talk).'], say };
  if (obj.steps.length > LIMITS.maxSteps) {
    return { ok: false, errors: [`Too many steps (${obj.steps.length}); the maximum is ${LIMITS.maxSteps}.`], say };
  }

  const requested: PlanStep[] = [];
  obj.steps.forEach((item, i) => {
    const at = `step ${i + 1}`;
    if (!item || typeof item !== 'object') { errors.push(`${at}: not an object.`); return; }
    const it = item as Record<string, unknown>;
    const name = typeof it.skill === 'string' ? normName(it.skill) : '';
    if (!Object.prototype.hasOwnProperty.call(SKILLS, name)) {
      errors.push(`${at}: unknown skill "${String(it.skill)}". Allowed: ${SKILL_NAMES.join(', ')}.`);
      return;
    }
    const skill = name as SkillName;
    const step: PlanStep = { skill };
    if (skill === 'walk') {
      const m = num(it.meters) ?? 1;
      step.meters = clamp(m, LIMITS.walkMin, LIMITS.walkMax);
      if (step.meters !== m) warnings.push(`${at}: walk distance limited to ${step.meters} m.`);
    } else if (skill === 'turn') {
      const d = Math.abs(num(it.degrees) ?? 90);
      step.degrees = clamp(d, LIMITS.turnMin, LIMITS.turnMax);
      if (step.degrees !== d) warnings.push(`${at}: turn limited to ${step.degrees} degrees.`);
      const dir = typeof it.direction === 'string' ? normName(it.direction) : '';
      if (dir === 'left' || dir === 'right') step.direction = dir;
      else { step.direction = 'left'; warnings.push(`${at}: no valid direction, turning left.`); }
    } else if (skill === 'wait') {
      const s = num(it.seconds) ?? 1;
      step.seconds = clamp(s, LIMITS.waitMin, LIMITS.waitMax);
      if (step.seconds !== s) warnings.push(`${at}: wait limited to ${step.seconds} s.`);
    }
    requested.push(step);
  });
  if (errors.length) return { ok: false, errors, say };

  // Desk mode: the dog never leaves its spot (no walking, turning or dancing).
  if (opts.stationary) {
    for (const s of requested) {
      if (s.skill === 'walk' || s.skill === 'turn' || s.skill === 'dance_1' || s.skill === 'dance_2') {
        errors.push(`Desk mode is on: the dog must stay in place, so ${s.skill} is not allowed. Use stand, sit, lie_down, hello, stretch, heart or wait.`);
      }
    }
    if (errors.length) return { ok: false, errors: [...new Set(errors)], say };
  }

  // Dances run long and cannot be timed precisely: only as the final step.
  requested.forEach((s, i) => {
    if (SKILLS[s.skill].mustBeLast && i !== requested.length - 1) {
      errors.push(`${s.skill} must be the last step of a plan.`);
    }
  });
  if (requested.filter(s => SKILLS[s.skill].mustBeLast).length > 1) errors.push('Only one dance per plan.');
  if (errors.length) return { ok: false, errors, say };

  // Insert prerequisite stands by simulating posture from where the robot is now.
  const steps: PlanStep[] = [];
  let posture: Posture = startPosture;
  for (const s of requested) {
    const def = SKILLS[s.skill];
    const needsStanding = def.kind === 'trick' || def.kind === 'walk' || def.kind === 'turn' || s.skill === 'sit';
    // Unknown posture counts as "not known to be standing": stand first, it is harmless when already up.
    if (needsStanding && posture !== 'standing') {
      steps.push({ skill: 'stand', auto: true });
      posture = 'standing';
    } else if (s.skill === 'lie_down' && posture === 'sitting') {
      steps.push({ skill: 'stand', auto: true });
      posture = 'standing';
    }
    steps.push(s);
    if (def.after) posture = def.after;
  }

  if (steps.length > LIMITS.maxExpandedSteps) {
    return { ok: false, errors: [`Plan needs ${steps.length} steps after setup; the maximum is ${LIMITS.maxExpandedSteps}.`], say };
  }
  const walked = steps.reduce((a, s) => a + (s.meters ?? 0), 0);
  if (walked > LIMITS.walkTotalMax) errors.push(`Total walking ${walked.toFixed(1)} m exceeds ${LIMITS.walkTotalMax} m.`);
  const turned = steps.reduce((a, s) => a + (s.degrees ?? 0), 0);
  if (turned > LIMITS.turnTotalMax) errors.push(`Total turning ${turned} degrees exceeds ${LIMITS.turnTotalMax}.`);
  const estimatedMs = steps.reduce((a, s) => a + stepDurationMs(s), 0);
  if (estimatedMs > LIMITS.maxTotalMs) {
    errors.push(`Plan would take about ${Math.round(estimatedMs / 1000)} s; the maximum is ${LIMITS.maxTotalMs / 1000} s.`);
  }
  if (errors.length) return { ok: false, errors, say };

  return { ok: true, steps, say, warnings, estimatedMs, source: raw };
}

/** Human-readable one-liner for the preview list. */
export function describeStep(s: PlanStep): string {
  const label: Partial<Record<SkillName, string>> = {
    stand: 'Stand up', sit: 'Sit', lie_down: 'Lie down', hello: 'Wave hello', stretch: 'Stretch / bow',
    heart: 'Make a heart', dance_1: 'Dance 1', dance_2: 'Dance 2',
  };
  switch (s.skill) {
    case 'walk': return `Walk forward ${(s.meters ?? 1).toFixed(1)} m`;
    case 'turn': return `Turn ${s.direction ?? 'left'} ${Math.round(s.degrees ?? 90)} degrees`;
    case 'wait': return `Wait ${(s.seconds ?? 1).toFixed(1)} s`;
    default: return (label[s.skill] ?? s.skill) + (s.auto ? ' (setup)' : '');
  }
}
