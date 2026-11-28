/**
 * The one seam between the AI layer and a robot.
 *
 * Everything in src/ai talks to a RobotPort and nothing else, so the same
 * planner, validator and sequencer run against the real dog (pocket-adapter)
 * and against the MuJoCo simulator (sim-adapter). Plans are proven on the
 * simulator before they touch the 15 kg robot.
 */

export type Posture = 'unknown' | 'standing' | 'sitting' | 'lying';

export interface RobotSnapshot {
  connected: boolean;
  /** The app's emergency stop is engaged. Nothing may move. */
  estopped: boolean;
  /** 0-100, or 0 when the battery level is not known yet. */
  batteryPercent: number;
  posture: Posture;
  /** Odometry, metres / radians. Undefined until the robot has reported it. */
  x?: number;
  y?: number;
  yaw?: number;
  /** Largest of |roll| and |pitch| in radians. Undefined when unknown. */
  tilt?: number;
  /** How old the position above is, in milliseconds. Undefined when the source cannot say. */
  poseAgeMs?: number;
}

export interface RobotPort {
  readonly name: string;
  snapshot(): RobotSnapshot;
  /** Fire one sport-mode request (posture or trick). */
  sport(apiId: number, param?: string): void;
  /**
   * Hold a body velocity as joystick deflection, -1..1 per axis.
   * forward > 0 walks forward; turn > 0 turns RIGHT (clockwise), turn < 0 LEFT,
   * matching the on-screen right stick. (0, 0) releases.
   * The value persists until changed; the caller must release it.
   */
  drive(forward: number, turn: number): void;
  /** StopMove: cancel any motion or trick in progress. Never damps the motors. */
  stopMove(): void;
}
