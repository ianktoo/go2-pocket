/**
 * The simulator's 3D world as a reusable component: the real Go2 model, the world the simulator is
 * actually using, an optional LiDAR overlay, a path trail, and camera modes (chase / top / free).
 * Used as the Drive screen's main view and inside the Sim workspace.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RobotModel } from '../scene/robot-model';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { SimWorld, LidarLayer } from '../scene/sim-world';
import { gfx, type Gfx } from '../gfx-settings';
import { legJoints } from '../scene/gait';
import { worldBounds, type SimPort } from '../../ai/sim-adapter';

export type CamMode = 'chase' | 'top' | 'free';

export interface SimStageOptions {
  port: SimPort;
  /** A short tap (not a drag) on the floor, in simulator metres. */
  onTap?(x: number, y: number): void;
  onInfo?(text: string): void;
  onWorld?(name: string, all: string[]): void;
  onCamMode?(mode: CamMode): void;
}

const wrap = (a: number): number => { let x = a; while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; return x; };
const STAND = [[0, 0.8, -1.5], [0, 0.8, -1.5], [0, 0.8, -1.5], [0, 0.8, -1.5]];
const SIT = [[0, 0.8, -1.5], [0, 0.8, -1.5], [0, 1.45, -2.45], [0, 1.45, -2.45]];
const LIE = [[0, 1.36, -2.65], [0, 1.36, -2.65], [0, 1.36, -2.65], [0, 1.36, -2.65]];


export class SimStage {
  readonly canvas = document.createElement('canvas');
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.05, 300);
  private controls: OrbitControls;
  private dog: RobotModel;
  private world: SimWorld | null = null;
  private lidar = new LidarLayer();
  private sun = new THREE.DirectionalLight(0xffffff, 2.4);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x666666, 1.5);
  private trail: THREE.Line;
  private trailPts: number[] = [];
  private marker: THREE.Mesh;
  private mode: CamMode = 'chase';
  private raf = 0; private last = performance.now();
  private prev: { x: number; y: number; yaw: number } | null = null;
  private phase = 0;                      // gait phase in whole cycles (unwrapped)
  private vF = 0; private wZ = 0;          // smoothed forward speed (m/s) and turn rate (rad/s)
  private wasWalking = true;
  private pose = STAND.map(l => [...l]);
  private ro: ResizeObserver;
  private down: { x: number; y: number; t: number } | null = null;
  private lidarTimer: ReturnType<typeof setInterval> | null = null;
  private lidarBusy = false;
  private dead = false;
  private g: Gfx = gfx.effective;
  private envTex: THREE.Texture | null = null;
  private fogObj: THREE.Fog | null = null;
  private offGfx: () => void = () => {};
  private lastRender = 0; private fpsT0 = performance.now(); private fpsN = 0; private fpsText = '';
  private rend: { x: number; y: number; yaw: number } | null = null;
  /** The room's extent from the world description (x0, y0, x1, y1), once loaded. */
  bounds: number[] | null = null;
  /** Name of the world being shown (empty until it has loaded). */
  worldName = '';

  /** The simulator is polled a few times a second; the picture runs at 60. Glide toward each new pose
   *  instead of snapping to it, or the dog looks like it is being shoved along in steps. */
  private smooth(raw: { x: number; y: number; yaw: number }, dt: number): { x: number; y: number; yaw: number } {
    if (!this.rend || Math.hypot(raw.x - this.rend.x, raw.y - this.rend.y) > 1.5) { this.rend = { ...raw }; return this.rend; }
    const a = 1 - Math.exp(-dt / 0.07);
    this.rend.x += (raw.x - this.rend.x) * a; this.rend.y += (raw.y - this.rend.y) * a;
    this.rend.yaw += wrap(raw.yaw - this.rend.yaw) * a;
    return this.rend;
  }

  constructor(private readonly container: HTMLElement, private readonly o: SimStageOptions) {
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none';
    container.appendChild(this.canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: this.g.antialias, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.05;
    this.scene.background = new THREE.Color(0x24303c);
    this.scene.add(this.hemi, this.sun, this.sun.target, this.lidar.group);
    const sc = this.sun.shadow.camera; sc.left = -7; sc.right = 7; sc.top = 7; sc.bottom = -7; sc.near = 0.5; sc.far = 30; this.sun.shadow.bias = -0.0004;

    this.camera.up.set(0, 0, 1); this.camera.position.set(-1.7, -0.2, 1.0);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.set(0, 0, 0.18); this.controls.enableDamping = true; this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.49; this.controls.minDistance = 0.8; this.controls.maxDistance = 25;
    this.controls.addEventListener('start', () => { if (this.mode === 'chase') this.setCam('free'); });

    this.dog = new RobotModel(this.scene);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 800), 3)); g.setDrawRange(0, 0);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--pocket-accent').trim() || '#1d4d53';
    this.trail = new THREE.Line(g, new THREE.LineBasicMaterial({ color: new THREE.Color(accent), transparent: true, opacity: 0.8 }));
    this.trail.frustumCulled = false; this.scene.add(this.trail);
    this.marker = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.18, 32), new THREE.MeshBasicMaterial({ color: 0xe8a33d, side: THREE.DoubleSide }));
    this.marker.visible = false; this.marker.position.z = 0.02; this.scene.add(this.marker);

    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(container); this.resize();
    this.canvas.addEventListener('pointerdown', e => { this.down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    this.canvas.addEventListener('pointerup', e => this.tap(e));
    this.canvas.addEventListener('pointercancel', () => { this.down = null; });
    this.apply(this.g); this.offGfx = gfx.onChange(g => this.apply(g));
    if (location.search.includes('gaitdebug')) (window as unknown as { __go2stage?: SimStage }).__go2stage = this;   // test hook
    void this.loadWorld();
    this.raf = requestAnimationFrame(t => this.frame(t));
  }

  get camMode(): CamMode { return this.mode; }
  get lidarOn(): boolean { return this.lidar.visible; }

  setCam(m: CamMode): void { this.mode = m; this.o.onCamMode?.(m); }
  cycleCam(): CamMode { this.setCam(this.mode === 'chase' ? 'top' : this.mode === 'top' ? 'free' : 'chase'); return this.mode; }
  /** The simulator changed worlds: throw away the old scenery and draw the new one. */
  async reloadWorld(): Promise<void> {
    this.world?.dispose(); this.world = null; this.clearTrail(); this.marker.visible = false;
    await this.loadWorld();
  }
  clearTrail(): void { this.trailPts = []; this.prev = null; this.trail.geometry.setDrawRange(0, 0); }
  clearMarker(): void { this.marker.visible = false; }

  private eyesEl: HTMLElement | null = null;
  private eyesTimer: ReturnType<typeof setTimeout> | null = null;
  get eyesOn(): boolean { return !!this.eyesEl; }

  /** The dog's point of view: its head camera, shown as a small picture that refreshes a few times a second. */
  setEyes(on: boolean): boolean {
    const host = this.canvas.parentElement;
    if (!on || !host) { this.eyesEl?.remove(); this.eyesEl = null; if (this.eyesTimer) { clearTimeout(this.eyesTimer); this.eyesTimer = null; } return false; }
    if (this.eyesEl) return true;
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;right:max(14px,env(safe-area-inset-right));top:128px;z-index:6;width:200px;aspect-ratio:16/9;border-radius:12px;overflow:hidden;border:1px solid var(--pocket-line);box-shadow:var(--pocket-shadow);background:#0c1518;pointer-events:none';
    const img = document.createElement('img'); img.alt = "The dog's view"; img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
    const tag = document.createElement('span'); tag.textContent = 'DOG CAM';
    tag.style.cssText = 'position:absolute;left:8px;top:6px;font:700 10px system-ui,sans-serif;letter-spacing:.08em;color:#fff;text-shadow:0 1px 2px #000a;display:flex;align-items:center;gap:5px';
    const dot = document.createElement('i'); dot.style.cssText = 'width:6px;height:6px;border-radius:50%;background:#ff453a;display:inline-block'; tag.prepend(dot);
    const shade = document.createElement('div'); shade.style.cssText = 'position:absolute;inset:0;box-shadow:inset 0 0 28px 6px #0008;pointer-events:none';
    box.append(img, shade, tag); host.appendChild(box); this.eyesEl = box;
    let url = '';
    const pull = async (): Promise<void> => {
      if (this.dead || !this.eyesEl) return;
      const b = await this.o.port.eyes(480, 270);
      if (b && this.eyesEl) { const next = URL.createObjectURL(b); img.src = next; if (url) URL.revokeObjectURL(url); url = next; }
      if (this.eyesEl) this.eyesTimer = setTimeout(() => void pull(), 220);
    };
    void pull();
    return true;
  }

  setLidar(on: boolean): boolean {
    this.lidar.visible = on;
    if (on && !this.lidarTimer) {
      const pull = async (): Promise<void> => {
        if (this.lidarBusy || this.dead) return; this.lidarBusy = true;
        try { const s = await this.o.port.lidar(240, 6); if (s && !this.dead) this.lidar.update(s); } finally { this.lidarBusy = false; }
      };
      void pull(); this.lidarTimer = setInterval(() => void pull(), 120);
    } else if (!on && this.lidarTimer) { clearInterval(this.lidarTimer); this.lidarTimer = null; }
    return on;
  }

  private async loadWorld(): Promise<void> {
    const data = await this.o.port.world();
    if (this.dead) return;
    if (!data) {
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: 0x3a4a5a })); floor.receiveShadow = true;
      this.scene.add(floor, new THREE.GridHelper(60, 60, 0x8899aa, 0x556677).rotateX(Math.PI / 2));
      this.o.onWorld?.('unavailable', []); return;
    }
    this.world = new SimWorld(data); this.scene.add(this.world.group);
    this.bounds = worldBounds(data);
    const sky = new THREE.Color(...(data.sky.rgb1 as [number, number, number]));
    const floor = new THREE.Color(...(data.floor.rgb1 as [number, number, number]));
    this.scene.background = sky.clone().lerp(new THREE.Color(0x10141a), 0.35);
    this.fogObj = new THREE.Fog(this.scene.background as THREE.Color, 14, 42); this.scene.fog = this.g.fog ? this.fogObj : null;
    this.world.setGloss(this.g.reflections);
    this.hemi.color.copy(sky.clone().lerp(new THREE.Color(0xffffff), 0.5)); this.hemi.groundColor.copy(floor);
    this.worldName = data.name.replace(/^go2\s*/i, '');
    this.o.onWorld?.(this.worldName, data.worlds);
  }

  private tap(e: PointerEvent): void {
    const d = this.down; this.down = null;
    if (!this.o.onTap || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 350) return;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), hit)) return;
    this.marker.position.set(hit.x, hit.y, 0.02); this.marker.visible = true;
    this.o.onTap(hit.x, hit.y);
  }

  /** Apply graphics settings live (anti-aliasing is fixed when the view opens). */
  private apply(g: Gfx): void {
    this.g = g;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, g.resolution)); this.resize();
    this.renderer.shadowMap.enabled = g.shadows; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.sun.castShadow = g.shadows;
    const size = g.resolution >= 2 ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== size) this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose(); (this.sun.shadow as unknown as { map: unknown }).map = null;
    if (g.reflections && !this.envTex) { const pm = new THREE.PMREMGenerator(this.renderer); this.envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); }
    this.scene.environment = g.reflections ? this.envTex : null; this.scene.environmentIntensity = 0.6;
    this.world?.setGloss(g.reflections);
    if (this.fogObj) this.scene.fog = g.fog ? this.fogObj : null;
    this.scene.traverse(o => { const m = (o as THREE.Mesh).material; if (m) (Array.isArray(m) ? m : [m]).forEach(x => { x.needsUpdate = true; }); });
  }

  private resize(): void {
    const w = this.container.clientWidth || innerWidth, h = this.container.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  private frame(now: number): void {
    if (this.dead) return;
    this.raf = requestAnimationFrame(t => this.frame(t));
    if (now - this.lastRender < 1000 / this.g.fps - 3) return;     // frame-rate cap
    this.lastRender = now;
    this.fpsN++; if (now - this.fpsT0 >= 1000) { this.fpsText = `${Math.round((this.fpsN * 1000) / (now - this.fpsT0))} fps`; this.fpsN = 0; this.fpsT0 = now; }
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    const raw = this.o.port.snapshot();
    if (raw.x !== undefined && raw.y !== undefined && raw.yaw !== undefined) {
      const s = { ...raw, ...this.smooth({ x: raw.x, y: raw.y, yaw: raw.yaw }, dt) };
      let speed = 0, spin = 0, dx = 0, dy = 0;
      let vRaw = 0, wRaw = 0;
      if (this.prev && dt > 0) {
        dx = s.x - this.prev.x; dy = s.y - this.prev.y; speed = Math.hypot(dx, dy) / dt;
        wRaw = wrap(s.yaw - this.prev.yaw) / dt; spin = Math.abs(wRaw);
        vRaw = (dx * Math.cos(s.yaw) + dy * Math.sin(s.yaw)) / dt;      // + forward, - backward
      }
      this.prev = { x: s.x, y: s.y, yaw: s.yaw };
      const kf = Math.min(1, dt * 9); this.vF += (vRaw - this.vF) * kf; this.wZ += (wRaw - this.wZ) * kf;
      const posture = s.posture;
      const target = posture === 'sitting' ? SIT : posture === 'lying' ? LIE : STAND;
      const drop = posture === 'sitting' ? 0.07 : posture === 'lying' ? 0.14 : 0;
      const pitch = posture === 'sitting' ? -0.42 : 0;
      const walking = posture === 'standing' || posture === 'unknown';
      const sp = Math.min(1, speed / 0.7);
      // How hard the dog is moving, and how fast it steps (more speed, quicker steps).
      const m = Math.hypot(this.vF, this.wZ * 0.2), mf = Math.min(1, m / 0.6);
      const freq = 1.6 + 1.7 * Math.min(1, m / 1.0);                    // steps per second
      if (walking) this.phase += dt * freq;
      const lift = 0.03 + 0.045 * mf;                                    // how high the foot swings
      const kk = walking && this.wasWalking ? 1 : Math.min(1, dt * 10);  // ease in and out of sit / lie
      this.wasWalking = walking;
      const motors: { q: number }[] = [];
      for (let leg = 0; leg < 4; leg++) {                                // order: FR, FL, RR, RL
        const goal = walking ? legJoints(leg, this.phase, this.vF, this.wZ, freq, lift) : target[leg];
        for (let j = 0; j < 3; j++) { this.pose[leg][j] += (goal[j] - this.pose[leg][j]) * kk; motors.push({ q: this.pose[leg][j] }); }
      }
      this.dog.updateMotorState(motors);
      // body motion: two small bounces per stride, a slight rock side to side, and a lean into the move
      const bob = walking ? 0.011 * mf * Math.abs(Math.sin(Math.PI * 2 * this.phase)) : 0;
      const sway = walking ? 0.03 * mf * Math.sin(Math.PI * 2 * this.phase) : 0;
      const lean = 0.05 * sp * (this.vF >= 0 ? 1 : -0.6);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(sway, pitch + lean, s.yaw, 'ZYX'));
      this.dog.updateOdom({ x: s.x, y: s.y, z: 0.3 - drop + bob }, { x: q.x, y: q.y, z: q.z, w: q.w });
      const n = this.trailPts.length / 3;
      const lx = n ? this.trailPts[(n - 1) * 3] : Infinity, ly = n ? this.trailPts[(n - 1) * 3 + 1] : Infinity;
      if (Math.hypot(s.x - lx, s.y - ly) > 0.04) {
        this.trailPts.push(s.x, s.y, 0.02); if (this.trailPts.length > 2400) this.trailPts.splice(0, 3);
        const arr = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
        arr.array.set(this.trailPts); arr.needsUpdate = true; this.trail.geometry.setDrawRange(0, this.trailPts.length / 3);
      }
      this.sun.position.set(s.x + 3, s.y - 2.5, 6); this.sun.target.position.set(s.x, s.y, 0);
      this.follow(s.x, s.y, s.yaw, dx, dy);
      this.o.onInfo?.(`x ${s.x.toFixed(2)}  y ${s.y.toFixed(2)}  ${((wrap(s.yaw) * 180) / Math.PI).toFixed(0)}°  ${posture}${this.g.showFps ? `  ·  ${this.fpsText}` : ''}`);
    } else this.o.onInfo?.(raw.connected ? 'waiting for pose…' : 'simulator not running');
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private follow(x: number, y: number, yaw: number, dx: number, dy: number): void {
    if (this.mode === 'chase') {
      this.camera.position.lerp(new THREE.Vector3(x - Math.cos(yaw) * 1.7, y - Math.sin(yaw) * 1.7, 0.95), 0.08);
      this.controls.target.lerp(new THREE.Vector3(x, y, 0.18), 0.2);
    } else if (this.mode === 'top') {
      this.camera.position.lerp(new THREE.Vector3(x, y - 0.01, 6.5), 0.1);
      this.controls.target.lerp(new THREE.Vector3(x, y, 0), 0.2);
    } else {
      this.camera.position.x += dx; this.camera.position.y += dy; this.controls.target.x += dx; this.controls.target.y += dy;
    }
  }

  destroy(): void {
    this.dead = true; this.offGfx(); this.envTex?.dispose(); cancelAnimationFrame(this.raf); this.ro.disconnect();
    if (this.lidarTimer) clearInterval(this.lidarTimer);
    this.setEyes(false);
    this.controls.dispose(); this.dog.destroy(); this.world?.dispose(); this.lidar.dispose(); this.renderer.dispose();
    this.canvas.remove();
  }
}
