/**
 * RobotPort for the real dog, built on the app's existing request path.
 * The app passes in small callbacks, so nothing here reaches into App internals
 * and the whole thing is unit-testable.
 */

import type { Posture, RobotPort, RobotSnapshot } from './robot-port';
import { postureFromGo2State } from './posture';

export interface PocketLiveState {
  batteryPercent: number;
  /** LF_SPORT_MOD_STATE.position */
  position?: number[];
  /** LF_SPORT_MOD_STATE.imu_state.quaternion, [w, x, y, z] */
  quaternion?: number[];
  /** When position/orientation last arrived from the robot (ms since 1970). */
  poseAt?: number;
  /** Decoded Go2 sport state name (go2DecodeState), if known. */
  go2State?: string;
}

export interface PocketDeps {
  isConnected(): boolean;
  isEstopped(): boolean;
  /** Publish rt/api/sport/request. */
  sendSport(apiId: number, param?: string): void;
  /** Set the on-screen joystick values; the app's 20 Hz loop publishes them and sends the release. */
  setStick(forward: number, turn: number): void;
  /** Send StopMove (1003). */
  sendStopMove(): void;
  state(): PocketLiveState;
}

/** Yaw (rad, CCW positive) from a [w, x, y, z] quaternion. */
export function yawFromQuaternion(q: number[]): number {
  const [w, x, y, z] = q;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

/** Largest of |roll| and |pitch| in radians from a [w, x, y, z] quaternion. */
export function tiltFromQuaternion(q: number[]): number {
  const [w, x, y, z] = q;
  const roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const s = Math.max(-1, Math.min(1, 2 * (w * y - z * x)));
  const pitch = Math.asin(s);
  return Math.max(Math.abs(roll), Math.abs(pitch));
}

const isQuat = (q: number[] | undefined): q is number[] =>
  Array.isArray(q) && q.length >= 4 && q.slice(0, 4).every(n => typeof n === 'number' && Number.isFinite(n));

export function createPocketPort(deps: PocketDeps): RobotPort {
  return {
    name: 'Go2 (real)',
    snapshot(): RobotSnapshot {
      const s = deps.state();
      const posture: Posture = postureFromGo2State(s.go2State);
      const snap: RobotSnapshot = {
        connected: deps.isConnected(),
        estopped: deps.isEstopped(),
        batteryPercent: s.batteryPercent,
        posture,
      };
      if (s.position && s.position.length >= 2 && Number.isFinite(s.position[0]) && Number.isFinite(s.position[1])) {
        snap.x = s.position[0];
        snap.y = s.position[1];
      }
      if (s.poseAt) snap.poseAgeMs = Date.now() - s.poseAt;
      if (isQuat(s.quaternion)) {
        snap.yaw = yawFromQuaternion(s.quaternion);
        snap.tilt = tiltFromQuaternion(s.quaternion);
      }
      return snap;
    },
    sport(apiId, param) { deps.sendSport(apiId, param); },
    drive(forward, turn) {
      const c = (v: number): number => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
      deps.setStick(c(forward), c(turn));
    },
    stopMove() { deps.sendStopMove(); },
  };
}
