/**
 * Runs a validated plan on a RobotPort, one step at a time, watching the robot
 * the whole way and stopping the instant anything looks wrong.
 *
 * Safety properties (all covered by scripts/check-ai.mjs):
 *  - stop() halts the robot synchronously (zero velocity + StopMove) before it
 *    even cancels the run loop, so STOP does not depend on a timer firing.
 *  - Every move ends with an explicit release + StopMove, success or failure.
 *  - Walks and turns are closed-loop on odometry, with a timeout, a
 *    "the dog is not moving" check, and a turn-direction check.
 *  - Lost connection, emergency stop, a tilted body, or a low battery abort the
 *    rest of the plan.
 *  - The drive command is set once, never re-asserted, so if the app suspends
 *    the joystick (backgrounded, screen lock) the dog simply stops.
 */

import type { RobotPort } from './robot-port';
import { MOTION, SKILLS, turnTimeoutMs, walkTimeoutMs, type PlanStep, type ValidPlan } from './skills';

export const SAFETY = {
  /** Position older than this is not trusted to judge "is the dog moving". */
  staleJudgeMs: 800,
  /** Position older than this and a walk or turn is stopped: we can no longer see what the dog is doing. */
  staleAbortMs: 2500,
  minBatteryPercent: 15,
  /** Radians (~34 degrees) of roll/pitch beyond which the dog is considered in trouble. */
  maxTilt: 0.6,
} as const;

const TICK_MS = 50;
const WALK_MARGIN_M = 0.07;
const SETTLE_AFTER_MOVE_MS = 700;

export class RunAbort extends Error {
  constructor(public readonly kind: 'stopped' | 'failed', public readonly reason: string) {
    super(reason);
    this.name = 'RunAbort';
  }
}

export interface SequencerEnv {
  now(): number;
  /** Resolves after ms; rejects with RunAbort('stopped') as soon as the signal aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const realEnv: SequencerEnv = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(new RunAbort('stopped', 'Stopped')); return; }
    const onAbort = (): void => { clearTimeout(timer); reject(new RunAbort('stopped', 'Stopped')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  }),
};

export type StepStatus = 'running' | 'done' | 'failed' | 'stopped';

export interface RunResult {
  status: 'completed' | 'stopped' | 'failed';
  reason?: string;
  completedSteps: number;
}

export interface SequencerEvents {
  onStep?(index: number, step: PlanStep, status: StepStatus, detail?: string): void;
  onFinish?(result: RunResult): void;
}

const wrapAngle = (a: number): number => {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
};

export class Sequencer {
  private ctl: AbortController | null = null;
  private stopReason: string | null = null;
  private moved = false;

  constructor(
    private readonly port: RobotPort,
    private readonly env: SequencerEnv = realEnv,
    private readonly events: SequencerEvents = {},
  ) {}

  get running(): boolean { return this.ctl !== null; }

  /** STOP. Safe to call at any time, including when nothing is running. */
  stop(reason = 'Stopped'): void {
    if (this.ctl) this.stopReason = this.stopReason ?? reason;
    this.halt();
    this.ctl?.abort();
  }

  private halt(): void {
    try { this.port.drive(0, 0); } catch { /* keep going: the next call matters more */ }
    try { this.port.stopMove(); } catch { /* ignore */ }
  }

  private preflight(plan: ValidPlan): string | null {
    const s = this.port.snapshot();
    if (!s.connected) return 'Not connected to the dog.';
    if (s.estopped) return 'Emergency stop is engaged. Release it first.';
    if (s.tilt !== undefined && s.tilt > SAFETY.maxTilt) return 'The dog is tilted; set it upright first.';
    const moves = plan.steps.some(st => st.skill !== 'wait');
    if (moves && s.batteryPercent > 0 && s.batteryPercent < SAFETY.minBatteryPercent) {
      return `Battery is at ${Math.round(s.batteryPercent)}%. Charge before running routines.`;
    }
    return null;
  }

  private guard(): void {
    const s = this.port.snapshot();
    if (!s.connected) throw new RunAbort('failed', 'Lost connection to the dog.');
    if (s.estopped) throw new RunAbort('stopped', 'Emergency stop engaged.');
    if (s.tilt !== undefined && s.tilt > SAFETY.maxTilt) throw new RunAbort('failed', 'The dog is tilted too far.');
  }

  private async wait(ms: number, signal: AbortSignal): Promise<void> {
    const end = this.env.now() + ms;
    for (;;) {
      if (signal.aborted) throw new RunAbort('stopped', 'Stopped');
      this.guard();
      const left = end - this.env.now();
      if (left <= 0) return;
      await this.env.sleep(Math.min(100, left), signal);
    }
  }

  async run(plan: ValidPlan): Promise<RunResult> {
    if (this.ctl) throw new Error('A plan is already running.');
    const blocked = this.preflight(plan);
    if (blocked) {
      const r: RunResult = { status: 'failed', reason: blocked, completedSteps: 0 };
      this.events.onFinish?.(r);
      return r;
    }
    const ctl = new AbortController();
    this.ctl = ctl;
    this.stopReason = null;
    this.moved = false;
    let done = 0;
    let index = 0;
    let result: RunResult = { status: 'completed', completedSteps: 0 };
    try {
      for (index = 0; index < plan.steps.length; index++) {
        const step = plan.steps[index];
        this.events.onStep?.(index, step, 'running');
        await this.runStep(step, ctl.signal);
        this.events.onStep?.(index, step, 'done');
        done++;
      }
      result = { status: 'completed', completedSteps: done };
    } catch (e) {
      const step = plan.steps[index];
      if (e instanceof RunAbort) {
        const reason = e.kind === 'stopped' ? (this.stopReason ?? e.reason) : e.reason;
        result = { status: e.kind, reason, completedSteps: done };
        if (step) this.events.onStep?.(index, step, e.kind === 'stopped' ? 'stopped' : 'failed', reason);
      } else {
        const reason = e instanceof Error ? e.message : String(e);
        result = { status: 'failed', reason, completedSteps: done };
        if (step) this.events.onStep?.(index, step, 'failed', reason);
      }
      this.halt();
    } finally {
      if (this.moved) this.halt();
      this.ctl = null;
    }
    this.events.onFinish?.(result);
    return result;
  }

  private async runStep(step: PlanStep, signal: AbortSignal): Promise<void> {
    const def = SKILLS[step.skill];
    switch (def.kind) {
      case 'posture':
      case 'trick':
        if (def.apiId === undefined) throw new RunAbort('failed', `${step.skill} has no command.`);
        this.port.sport(def.apiId);
        await this.wait(def.settleMs, signal);
        return;
      case 'wait':
        await this.wait((step.seconds ?? 1) * 1000, signal);
        return;
      case 'walk':
        await this.walk(step.meters ?? 1, signal);
        return;
      case 'turn':
        await this.turn(step.degrees ?? 90, step.direction ?? 'left', signal);
        return;
    }
  }

  private async walk(meters: number, signal: AbortSignal): Promise<void> {
    const s0 = this.port.snapshot();
    const haveOdo = s0.x !== undefined && s0.y !== undefined;
    const t0 = this.env.now();
    this.moved = true;
    this.port.drive(MOTION.walkStick, 0);
    try {
      for (;;) {
        if (signal.aborted) throw new RunAbort('stopped', 'Stopped');
        this.guard();
        await this.env.sleep(TICK_MS, signal);
        const elapsed = this.env.now() - t0;
        if (haveOdo) {
          const s = this.port.snapshot();
          if (s.x === undefined || s.y === undefined) throw new RunAbort('failed', 'Lost odometry while walking.');
          const age = s.poseAgeMs ?? 0;
          if (age > SAFETY.staleAbortMs) throw new RunAbort('failed', "Lost the dog's position (no updates). Stopped.");
          const d = Math.hypot(s.x - (s0.x as number), s.y - (s0.y as number));
          if (d >= meters - WALK_MARGIN_M) break;
          if (elapsed > 2500 && d < 0.03 && age <= SAFETY.staleJudgeMs) throw new RunAbort('failed', 'The dog is not moving (blocked, or not standing?).');
          if (elapsed > walkTimeoutMs(meters)) {
            throw new RunAbort('failed', `Walked ${d.toFixed(2)} m of ${meters.toFixed(1)} m before time ran out.`);
          }
        } else if (elapsed >= (meters / MOTION.fallbackWalkMps) * 1000) {
          break; // no odometry: time-based, conservative speed
        }
      }
    } finally {
      this.port.drive(0, 0);
      this.port.stopMove();
    }
    await this.wait(SETTLE_AFTER_MOVE_MS, signal);
  }

  private async turn(degrees: number, direction: 'left' | 'right', signal: AbortSignal): Promise<void> {
    const s0 = this.port.snapshot();
    const haveYaw = s0.yaw !== undefined;
    const t0 = this.env.now();
    // Left is counter-clockwise: yaw increases. The stick pushes the other way (right = positive).
    const expectSign = direction === 'left' ? 1 : -1;
    const stick = direction === 'left' ? -MOTION.turnStick : MOTION.turnStick;
    const margin = Math.min(10, degrees * 0.3);
    let prev = s0.yaw ?? 0;
    let total = 0; // radians, signed
    this.moved = true;
    this.port.drive(0, stick);
    try {
      for (;;) {
        if (signal.aborted) throw new RunAbort('stopped', 'Stopped');
        this.guard();
        await this.env.sleep(TICK_MS, signal);
        const elapsed = this.env.now() - t0;
        if (haveYaw) {
          const s = this.port.snapshot();
          if (s.yaw === undefined) throw new RunAbort('failed', 'Lost heading while turning.');
          const age = s.poseAgeMs ?? 0;
          if (age > SAFETY.staleAbortMs) throw new RunAbort('failed', "Lost the dog's position (no updates). Stopped.");
          total += wrapAngle(s.yaw - prev);
          prev = s.yaw;
          const deg = (total * expectSign * 180) / Math.PI; // positive = turned the requested way
          if (deg >= degrees - margin) break;
          if (deg < -10) throw new RunAbort('failed', 'The dog is turning the wrong way; stopped.');
          if (elapsed > 2500 && Math.abs(deg) < 2 && age <= SAFETY.staleJudgeMs) throw new RunAbort('failed', 'The dog is not turning (blocked, or not standing?).');
          if (elapsed > turnTimeoutMs(degrees)) {
            throw new RunAbort('failed', `Turned ${Math.max(0, deg).toFixed(0)} of ${degrees} degrees before time ran out.`);
          }
        } else if (elapsed >= (degrees / MOTION.fallbackTurnDps) * 1000) {
          break;
        }
      }
    } finally {
      this.port.drive(0, 0);
      this.port.stopMove();
    }
    await this.wait(SETTLE_AFTER_MOVE_MS, signal);
  }
}
