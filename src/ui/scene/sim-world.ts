/**
 * Draws the simulator's world (from its /world endpoint) in three.js, and the LiDAR sweep on top of it.
 * Z-up like the simulator: x forward, y left. Solid obstacles get dark outlines so edges read clearly.
 */

import * as THREE from 'three';
import type { LidarScan, WorldData, WorldItem } from '../../ai/sim-adapter';

const rgb = (c: number[]): THREE.Color => new THREE.Color(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0);

function geometryFor(it: WorldItem): THREE.BufferGeometry {
  const [sx, sy, sz] = it.size;
  switch (it.shape) {
    case 'box': return new THREE.BoxGeometry(sx * 2, sy * 2, sz * 2);
    case 'sphere': return new THREE.SphereGeometry(sx, 32, 20);
    case 'cylinder': { const g = new THREE.CylinderGeometry(sx, sx, sz * 2, 40); g.rotateX(Math.PI / 2); return g; }   // MuJoCo cylinders stand on z
    case 'capsule': { const g = new THREE.CapsuleGeometry(sx, sz * 2, 8, 24); g.rotateX(Math.PI / 2); return g; }
  }
}

export class SimWorld {
  readonly group = new THREE.Group();
  private disposables: Array<{ dispose(): void }> = [];
  private floorMat: THREE.MeshStandardMaterial | null = null;

  constructor(data: WorldData) {
    const floorTex = this.checker(rgb(data.floor.rgb1), rgb(data.floor.rgb2));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.9, metalness: 0 }));
    this.floorMat = floor.material as THREE.MeshStandardMaterial; floor.receiveShadow = true; this.group.add(floor); this.track(floor.geometry, floor.material as THREE.Material, floorTex);

    for (const it of data.items) {
      const geo = geometryFor(it);
      const [r, g, b, a] = it.rgba;
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(r, g, b), roughness: 0.75, metalness: 0.05, transparent: a < 1, opacity: a });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(it.pos[0], it.pos[1], it.pos[2]);
      mesh.rotation.set(THREE.MathUtils.degToRad(it.euler[0]), THREE.MathUtils.degToRad(it.euler[1]), THREE.MathUtils.degToRad(it.euler[2]));
      mesh.castShadow = it.solid; mesh.receiveShadow = true;
      this.group.add(mesh); this.track(geo, mat);
      if (it.solid) {
        const edges = new THREE.EdgesGeometry(geo, 30);
        const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x15171c, transparent: true, opacity: 0.55 }));
        line.position.copy(mesh.position); line.rotation.copy(mesh.rotation); this.group.add(line); this.track(edges, line.material as THREE.Material);
      }
    }
  }

  /** A glossier floor shows reflections of the room (High quality). */
  setGloss(on: boolean): void { if (this.floorMat) { this.floorMat.roughness = on ? 0.42 : 0.9; this.floorMat.needsUpdate = true; } }

  private track(...d: Array<{ dispose(): void }>): void { this.disposables.push(...d); }

  private checker(c1: THREE.Color, c2: THREE.Color): THREE.CanvasTexture {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    g.fillStyle = `#${c1.getHexString()}`; g.fillRect(0, 0, 128, 128);
    g.fillStyle = `#${c2.getHexString()}`; g.fillRect(0, 0, 64, 64); g.fillRect(64, 64, 64, 64);
    g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = 2; g.strokeRect(1, 1, 126, 126);
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(30, 30);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  }

  dispose(): void { for (const d of this.disposables) d.dispose(); this.group.removeFromParent(); }
}

/**
 * LiDAR drawn in the 3D scene, the way a real scanner looks: hit points coloured by distance (warm = close,
 * cool = far) that glow and fade over the last few sweeps, a bright beam that sweeps round, faint rays,
 * and range rings. The simulator's scan is a single flat ring at the lidar's height; the Go2 Pro's real
 * L1 also looks up and down, which is not simulated.
 */
export class LidarLayer {
  readonly group = new THREE.Group();
  private rays: THREE.LineSegments;
  private pts: THREE.Points;
  private beam: THREE.Line;
  private rings: THREE.Mesh[] = [];
  private maxRays = 720;
  private memory = 6;                          // sweeps kept for the afterglow
  private hist: Array<Float32Array> = [];     // x,y,range triples per sweep, newest first
  private height = 0.28;

  constructor(accent = 0x31d0ff) {
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.maxRays * 6), 3));
    rg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.maxRays * 6), 3)); rg.setDrawRange(0, 0);
    this.rays = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    const cap = this.maxRays * this.memory;
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
    pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cap * 3), 3)); pg.setDrawRange(0, 0);
    this.pts = new THREE.Points(pg, new THREE.PointsMaterial({ vertexColors: true, size: 0.075, sizeAttenuation: true, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending }));
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.beam = new THREE.Line(bg, new THREE.LineBasicMaterial({ color: 0xbdf3ff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    for (const r of [1, 2, 3, 4, 5, 6]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.01, r + 0.01, 128), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: r % 2 ? 0.2 : 0.1, side: THREE.DoubleSide, depthWrite: false }));
      ring.position.z = 0.012; this.rings.push(ring); this.group.add(ring);
    }
    for (const o of [this.rays, this.pts, this.beam]) { o.frustumCulled = false; this.group.add(o); }
    this.group.visible = false;
  }

  set visible(v: boolean) { this.group.visible = v; if (!v) this.hist = []; }
  get visible(): boolean { return this.group.visible; }

  /** Distance to colour: close = hot orange/red, mid = yellow-green, far = cyan/blue. */
  private static shade(range: number, max: number, out: number[]): void {
    const t = Math.min(1, Math.max(0, range / Math.max(0.1, max)));
    const c = new THREE.Color().setHSL(0.02 + 0.58 * Math.pow(t, 0.8), 0.95, 0.55);
    out[0] = c.r; out[1] = c.g; out[2] = c.b;
  }

  update(scan: LidarScan): void {
    const [px, py, yaw] = scan.pose;
    const n = Math.min(scan.rays, this.maxRays);
    const rp = this.rays.geometry.getAttribute('position') as THREE.BufferAttribute, rc = this.rays.geometry.getAttribute('color') as THREE.BufferAttribute;
    const pp = this.pts.geometry.getAttribute('position') as THREE.BufferAttribute, pc = this.pts.geometry.getAttribute('color') as THREE.BufferAttribute;
    const sweep = new Float32Array(n * 3); let hits = 0, ri = 0; const col = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const r = scan.ranges[i];
      if (r === null || r === undefined) continue;
      const a = yaw + THREE.MathUtils.degToRad(scan.angle_min_deg + i * scan.angle_inc_deg);
      const hx = px + Math.cos(a) * r, hy = py + Math.sin(a) * r;
      sweep[hits * 3] = hx; sweep[hits * 3 + 1] = hy; sweep[hits * 3 + 2] = r; hits++;
      LidarLayer.shade(r, scan.max_range, col);
      rp.setXYZ(ri, px, py, this.height); rc.setXYZ(ri++, col[0] * 0.05, col[1] * 0.05, col[2] * 0.05);   // the ray fades in from the dog
      rp.setXYZ(ri, hx, hy, this.height); rc.setXYZ(ri++, col[0] * 0.5, col[1] * 0.5, col[2] * 0.5);
    }
    this.hist.unshift(sweep.subarray(0, hits * 3)); if (this.hist.length > this.memory) this.hist.pop();
    let pi = 0;
    this.hist.forEach((h, age) => {
      const fade = Math.pow(1 - age / this.memory, 1.6);
      for (let k = 0; k < h.length; k += 3) {
        LidarLayer.shade(h[k + 2], scan.max_range, col);
        pp.setXYZ(pi, h[k], h[k + 1], this.height + age * 0.004); pc.setXYZ(pi++, col[0] * fade, col[1] * fade, col[2] * fade);
      }
    });
    rp.needsUpdate = rc.needsUpdate = pp.needsUpdate = pc.needsUpdate = true;
    this.rays.geometry.setDrawRange(0, ri); this.pts.geometry.setDrawRange(0, pi);
    // the sweeping beam turns once about every 1.2 s, like a spinning scanner
    const sa = (performance.now() / 1200) * Math.PI * 2;
    const bp = this.beam.geometry.getAttribute('position') as THREE.BufferAttribute;
    bp.setXYZ(0, px, py, this.height); bp.setXYZ(1, px + Math.cos(sa) * scan.max_range, py + Math.sin(sa) * scan.max_range, this.height); bp.needsUpdate = true;
    this.rings.forEach((m, i) => { m.visible = i + 1 <= scan.max_range + 0.01; m.position.x = px; m.position.y = py; });
  }

  dispose(): void {
    for (const o of [this.rays, this.pts, this.beam]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    for (const r of this.rings) { r.geometry.dispose(); (r.material as THREE.Material).dispose(); }
    this.group.removeFromParent();
  }
}
