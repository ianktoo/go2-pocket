/**
 * RobotPort for the MuJoCo-Go2 simulator service (python -m go2.service).
 * Lets plans be proven on the laptop before they touch the real dog.
 *
 * The simulator has stand / sit / move / stop and a pose, but no tricks, so
 * tricks are logged and approximated by waiting. Posture and odometry feedback
 * come from /pose and from the commands we send.
 *
 * Browsers need CORS to call the service from a page; Node (the test harness)
 * does not. If you want to drive the sim from the phone, add an
 * Access-Control-Allow-Origin header in MuJoCo-Go2's web.py _send().
 */

import { SPORT_CMD } from '../protocol/topics';
import type { FetchLike } from './llm/types';
import type { Posture, RobotPort, RobotSnapshot } from './robot-port';

/** One piece of scenery as described by the simulator's /world endpoint (sim frame: x forward, y left, z up). */
export interface WorldItem {
  name: string; shape: 'box' | 'cylinder' | 'sphere' | 'capsule'; solid: boolean;
  pos: number[]; size: number[]; euler: number[]; rgba: number[];
}
export interface WorldData {
  name: string; floor: { rgb1: number[]; rgb2: number[] }; sky: { rgb1: number[]; rgb2: number[] };
  items: WorldItem[]; worlds: string[];
}
/** One LiDAR sweep (/lidar): ranges are metres in the dog's frame, null where nothing was hit. */
export interface LidarScan {
  pose: [number, number, number]; rays: number; angle_min_deg: number; angle_inc_deg: number;
  max_range: number; ranges: Array<number | null>;
}

/** The auto-map grid (/map): cells is base64, one byte each (0 unknown, 1 free, 2 solid), row 0 = smallest y. */
export interface MapData {
  resolution: number; origin: [number, number]; shape: [number, number]; cells: string;
  pose: [number, number, number]; goal: [number, number] | null; trail: Array<[number, number]>;
  state: string; message: string; elapsed: number; explored: number;
}

/** The room's extent (x0, y0, x1, y1) from its solid scenery, kept just inside the outer walls; null if there is none. */
export function worldBounds(w: WorldData): number[] | null {
  const solid = w.items.filter(i => i.solid);
  if (!solid.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of solid) { x0 = Math.min(x0, i.pos[0] - i.size[0]); x1 = Math.max(x1, i.pos[0] + i.size[0]); y0 = Math.min(y0, i.pos[1] - i.size[1]); y1 = Math.max(y1, i.pos[1] + i.size[1]); }
  return [Math.min(x0, -0.8) + 0.1, y0 + 0.1, x1 - 0.1, y1 - 0.1];   // always includes the start position
}

export interface SimPort extends RobotPort {
  /** Ask the simulator's planner to explore `area` (x0,y0,x1,y1 metres) by itself; true if it started. */
  automapStart(area?: number[], seconds?: number, res?: number): Promise<boolean>;
  automapStop(): void;
  automapMap(): Promise<MapData | null>;
  /** The scenery the simulator is using, or null if it cannot say. */
  world(): Promise<WorldData | null>;
  /** Switch the simulator to another world (the dog starts again at the origin). True if it loaded. */
  loadWorld(name: string): Promise<boolean>;
  /** One LiDAR sweep, or null if unavailable. */
  lidar(rays?: number, range?: number): Promise<LidarScan | null>;
  /** One picture from the dog's own head camera (what it sees), or null if unavailable. */
  eyes(width?: number, height?: number): Promise<Blob | null>;
  /** Begin polling /pose. */
  start(): void;
  dispose(): void;
  /** Put the simulated dog back at the origin, standing. */
  reset(): void;
}

export interface SimOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  /** Sent with every request (the phone app uses this to say which host the simulator is on). */
  headers?: Record<string, string>;
  pollMs?: number;
  /** Called for commands the simulator cannot perform (tricks). */
  onUnsupported?: (what: string) => void;
  /** Simulator speed per unit of stick deflection. */
  maxForward?: number; // m/s at stick 1
  maxTurn?: number;    // rad/s at stick 1
}

export function createSimPort(opts: SimOptions): SimPort {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const raw: FetchLike = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const extra = opts.headers ?? {};
  const doFetch: FetchLike = Object.keys(extra).length ? (i, init) => raw(i, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), ...extra } }) : raw;
  const maxForward = opts.maxForward ?? 1.0;
  const maxTurn = opts.maxTurn ?? 1.5;
  let x: number | undefined;
  let y: number | undefined;
  let yaw: number | undefined;
  let lastOk = 0;
  let lastPoseAt = 0;
  let posture: Posture = 'standing';
  let timer: ReturnType<typeof setInterval> | null = null;
  let polling = false;

  const cmd = (query: string): void => {
    void doFetch(`${base}/cmd?${query}`).catch(() => { /* surfaced as connected=false by the poll */ });
  };

  const poll = async (): Promise<void> => {
    if (polling) return;
    polling = true;
    try {
      const r = await doFetch(`${base}/pose`);
      if (r.ok) {
        const p = (await r.json()) as { x?: number; y?: number; yaw?: number };
        if (typeof p.x === 'number' && typeof p.y === 'number') { x = p.x; y = p.y; lastPoseAt = Date.now(); }
        if (typeof p.yaw === 'number') yaw = p.yaw;
        lastOk = Date.now();
      }
    } catch { /* leave lastOk stale */ } finally { polling = false; }
  };

  return {
    name: 'MuJoCo simulator',
    start() { if (!timer) { void poll(); timer = setInterval(() => void poll(), opts.pollMs ?? 40); } },
    dispose() { if (timer) clearInterval(timer); timer = null; },
    reset() { posture = 'standing'; cmd('reset=1'); },
    async automapStart(area, seconds = 150, res = 0.05) {
      const a = area && area.length === 4 ? `&area=${area.map(v => v.toFixed(2)).join(',')}` : '';
      try { const r = await doFetch(`${base}/automap/start?seconds=${seconds}&speed=0.3&range=4&res=${res}${a}`); return r.ok; } catch { return false; }
    },
    automapStop() { void doFetch(`${base}/automap/stop`).catch(() => { /* the poll shows the result */ }); },
    async automapMap() {
      try { const r = await doFetch(`${base}/map`); return r.ok ? ((await r.json()) as MapData) : null; } catch { return null; }
    },
    async loadWorld(name) {
      try { const r = await doFetch(`${base}/world/load?name=${encodeURIComponent(name)}`); if (r.ok) posture = 'standing'; return r.ok; } catch { return false; }
    },
    async world() {
      try { const r = await doFetch(`${base}/world`); return r.ok ? ((await r.json()) as WorldData) : null; } catch { return null; }
    },
    async lidar(rays = 180, range = 6) {
      try { const r = await doFetch(`${base}/lidar?rays=${rays}&range=${range}`); return r.ok ? ((await r.json()) as LidarScan) : null; } catch { return null; }
    },
    async eyes(width = 480, height = 270) {
      try { const r = await doFetch(`${base}/camera?camera=head&width=${width}&height=${height}`); return r.ok ? await r.blob() : null; } catch { return null; }
    },
    snapshot(): RobotSnapshot {
      return {
        connected: Date.now() - lastOk < 6000,      // tolerant: drawing the 3D room can stall the page for a few seconds on a slow device
        estopped: false,
        batteryPercent: 100,
        posture,
        x, y, yaw,
        tilt: 0,
        poseAgeMs: lastPoseAt ? Date.now() - lastPoseAt : undefined,
      };
    },
    sport(apiId) {
      switch (apiId) {
        case SPORT_CMD.RecoveryStand: case SPORT_CMD.StandUp: posture = 'standing'; cmd('stand=1'); break;
        case SPORT_CMD.Sit: posture = 'sitting'; cmd('sit=1'); break;
        case SPORT_CMD.StandDown: posture = 'lying'; cmd('sit=1'); opts.onUnsupported?.('lie_down (approximated as sit)'); break;
        default: opts.onUnsupported?.(`sport command ${apiId}`);
      }
    },
    drive(forward, turn) {
      // Stick right (turn > 0) is clockwise = negative yaw rate in the simulator.
      cmd(`vx=${(forward * maxForward).toFixed(3)}&vy=0&wz=${(-turn * maxTurn).toFixed(3)}`);
    },
    stopMove() { cmd('stop=1'); },
  };
}
