/**
 * What posture is the dog in? The robot's own report is ambiguous at rest: a
 * lying dog and a standing dog can both read as "balanceStand" / mode 0, so we
 * only trust it when it says the dog is sitting or lying. Otherwise we fall
 * back to what our own last plan left it doing, for a short while, and then to
 * "unknown", which makes the validator stand the dog up first (harmless if it
 * is already standing).
 */

import type { Posture } from './robot-port';

/** Map the action-bar's decoded Go2 state name to a posture we are willing to trust. */
export function postureFromGo2State(state: string | undefined): Posture {
  switch (state) {
    case 'sit': return 'sitting';
    case 'lieDown':
    case 'damping': return 'lying';
    default: return 'unknown';
  }
}

export const ASSUMED_POSTURE_TTL_MS = 120_000;

export class PostureTracker {
  private assumed: Posture = 'unknown';
  private at = 0;

  /** Record where a finished (completed) plan left the dog. Anything else resets to unknown. */
  noteRun(finalPosture: Posture | undefined, completed: boolean, now: number): void {
    this.assumed = completed && finalPosture ? finalPosture : 'unknown';
    this.at = now;
  }

  reset(): void { this.assumed = 'unknown'; }

  effective(reported: Posture, now: number): Posture {
    if (reported === 'sitting' || reported === 'lying') return reported;
    if (this.assumed !== 'unknown' && now - this.at <= ASSUMED_POSTURE_TTL_MS) return this.assumed;
    return 'unknown';
  }
}

/** Posture a plan leaves the dog in, from its last posture-defining step. */
export function finalPostureOf(steps: ReadonlyArray<{ skill: string }>): Posture | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    switch (steps[i].skill) {
      case 'sit': return 'sitting';
      case 'lie_down': return 'lying';
      case 'stand':
      case 'hello': case 'stretch': case 'heart': case 'dance_1': case 'dance_2':
      case 'walk': case 'turn': return 'standing';
      default: break;
    }
  }
  return undefined;
}
