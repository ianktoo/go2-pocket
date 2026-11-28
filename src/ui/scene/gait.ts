/**
 * Walking gait for the 3D Go2: where each foot should be, and the thigh / calf angles that put it there.
 *
 * Go2 leg: thigh and calf are 0.213 m. Foot position from the hip (x forward, z up):
 *     x = -L sin(q1) - L sin(q1 + q2)        z = -L cos(q1) - L cos(q1 + q2)
 * Raising q1 swings the leg backward (checked against the model). Standing is q1 0.8, q2 -1.5.
 *
 * A step has two parts. PLANTED: the foot is on the ground and slides back, relative to the body, at
 * exactly the ground speed, so it never skids. SWING: the foot lifts, carries forward and sets down.
 * A trot moves diagonal legs together.
 */

export const LEG_L = 0.213;
export const FOOT_X0 = -0.0155;
export const FOOT_Z0 = -0.311;
/** Sideways offset of each leg from the body centre; order FR, FL, RR, RL (right is -y). */
export const LEG_Y = [-0.15, 0.15, -0.15, 0.15];
export const DUTY = 0.62;                   // fraction of a step a foot is on the ground
export const MAX_HALF_STRIDE = 0.13;

export function footForward(q1: number, q2: number): { x: number; z: number } {
  return { x: -LEG_L * Math.sin(q1) - LEG_L * Math.sin(q1 + q2), z: -LEG_L * Math.cos(q1) - LEG_L * Math.cos(q1 + q2) };
}

/** Thigh and calf angles that put the foot at (x, z). Out-of-reach targets are pulled in to the reachable range. */
export function footInverse(x: number, z: number): [number, number] {
  const d = Math.min(0.41, Math.max(0.15, Math.hypot(x, z)));
  const theta = Math.atan2(-x, -z), a = Math.acos(d / (2 * LEG_L));
  return [theta + a, -2 * a];
}

export interface FootTarget { x: number; z: number; planted: boolean }

/**
 * Foot target for one leg.
 * @param leg    0 FR, 1 FL, 2 RR, 3 RL
 * @param phase  gait phase in whole cycles
 * @param vF     forward speed, m/s (negative when backing up)
 * @param wZ     turn rate, rad/s, counter-clockwise positive
 * @param freq   steps per second
 * @param lift   how high a swinging foot rises, metres
 */
export function footTarget(leg: number, phase: number, vF: number, wZ: number, freq: number, lift: number): FootTarget {
  const veff = vF - wZ * LEG_Y[leg];                              // ground speed under this foot: turning changes it per side
  const half = Math.max(-MAX_HALF_STRIDE, Math.min(MAX_HALF_STRIDE, (veff * DUTY) / freq / 2));
  const diag = leg === 0 || leg === 3 ? 0 : 0.5;
  let ph = (phase + diag) % 1; if (ph < 0) ph += 1;
  if (ph < DUTY) return { x: FOOT_X0 + half * (1 - (2 * ph) / DUTY), z: FOOT_Z0, planted: true };
  const u = (ph - DUTY) / (1 - DUTY);
  return { x: FOOT_X0 - half * Math.cos(Math.PI * u), z: FOOT_Z0 + lift * Math.sin(Math.PI * u) * Math.min(1, Math.abs(half) / 0.03), planted: false };
}

/** Joint angles [hip, thigh, calf] for one leg at this moment of the gait. */
export function legJoints(leg: number, phase: number, vF: number, wZ: number, freq: number, lift: number): number[] {
  const f = footTarget(leg, phase, vF, wZ, freq, lift);
  const [q1, q2] = footInverse(f.x, f.z);
  return [0, q1, q2];
}
