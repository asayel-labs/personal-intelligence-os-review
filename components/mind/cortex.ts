import * as THREE from "three";
import type { Palette } from "@/components/world/palette";

/**
 * The inside of a mind: the room's walls as cortex — rounded gyri with narrow sulci between
 * them — and a few faint neurons resting on the folds. Environment only: it carries no data, so it
 * never draws a link (knowledge threads stay brass/blue and belong to the scene). Deterministic
 * (seeded noise, no Math.random), static (no animation, so a scene at rest costs no frames). The
 * gyri are baked once into two textures (a bump height and a colour) shared across mounts, so the
 * mesh stays light and the folds stay crisp at any distance.
 */

// --- seeded value noise (3D), enough for organic folds; no dependency ---
function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
const fade = (t: number) => t * t * (3 - 2 * t);
function noise(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf,
  );
}
function fbm(x: number, y: number, z: number, oct = 3): number {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise(x * f, y * f, z * f);
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return s / n;
}
const smooth = (e0: number, e1: number, x: number) => fade(Math.min(1, Math.max(0, (x - e0) / (e1 - e0))));

/**
 * Fold height at a unit direction: 0 in a sulcus, 1 on a gyrus crest. The gyri are the contour bands
 * of a smooth, domain-warped noise field: bands of near-even width that meander and branch, as cortex
 * does; the crest is rounded and the sulcus narrow.
 */
function fold(d: THREE.Vector3, freq: number): number {
  // Stripes that run around the room, bent by two scales of warp: near-even width, meandering,
  // closing into loops where the warp is strong.
  const a = fbm(d.x * 1.7 + 7.1, d.y * 1.7, d.z * 1.7, 3) - 0.5;
  const b = fbm(d.x * 4.3, d.y * 4.3 + 3.7, d.z * 4.3 - 1.9, 2) - 0.5;
  const phase = d.y + a * 0.95 + b * 0.16;
  const band = 0.5 + 0.5 * Math.cos(phase * freq * Math.PI * 2);
  return Math.pow(smooth(0.03, 1, band), 0.6);
}

export type CortexOptions = {
  /** Horizontal radius of the room (metres). */
  radius: number;
  /** Height of the vault above the floor. */
  height: number;
  /** Depth of the bowl below the floor (the floor disc sits in it). */
  below?: number;
  /** Number of gyri across the wall's height: higher = more, narrower folds. */
  folds?: number;
  /** Depth of the broad lobes in the vault's shape (metres). */
  relief?: number;
  /** Number of faint neurons on the folds (0 = none). */
  neurons?: number;
  /** Lower geometry for small screens. */
  lite?: boolean;
  /** Strength of the fold relief in the lighting (bump). */
  bump?: number;
};

export type Cortex = { group: THREE.Group; dispose(): void };

/** The fold field, baked once per size into two textures (height for the bump, colour for the
 * sulci) and shared across scene mounts: deterministic, so the cache never goes stale. */
const baked = new Map<string, { height: THREE.DataTexture; color: THREE.DataTexture; users: number }>();

function bake(P: Palette, o: Required<Pick<CortexOptions, "radius" | "height" | "below" | "folds">>, lite: boolean) {
  const W = lite ? 512 : 1024;
  const H = W / 2;
  const key = `${W}|${o.radius}|${o.height}|${o.below}|${o.folds}|${P.ink0.getHexString()}${P.navy.getHexString()}`;
  const hit = baked.get(key);
  if (hit) {
    hit.users++;
    return { key, ...hit };
  }
  const hdata = new Uint8Array(W * H * 4);
  const cdata = new Uint8Array(W * H * 4);
  const deep = P.ink0.clone().lerp(P.navy, 0.18);
  const crest = P.ink2.clone().lerp(P.navy, 0.62).lerp(P.paper1, 0.15).lerp(P.brassDeep, 0.03);
  const c = new THREE.Color();
  const q = new THREE.Vector3();
  for (let j = 0; j < H; j++) {
    // DataTexture rows start at uv.y = 0, the bottom of a SphereGeometry (theta = PI).
    const theta = Math.PI * (1 - (j + 0.5) / H);
    const y = Math.cos(theta);
    const st = Math.sin(theta);
    const vy = y >= 0 ? o.height / o.radius : o.below / o.radius;
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * Math.PI * 2;
      const h = fold(q.set(-Math.cos(phi) * st, y * vy, Math.sin(phi) * st), o.folds);
      const k = (j * W + i) * 4;
      const hv = Math.round(h * 255);
      hdata[k] = hdata[k + 1] = hdata[k + 2] = hv;
      hdata[k + 3] = 255;
      // Sulci sink into shadow; crests carry a breath of paper; the dome darkens towards the top.
      c.copy(deep).lerp(crest, Math.pow(h, 1.6) * (1 - Math.max(0, y) * 0.35));
      c.convertLinearToSRGB();
      cdata[k] = Math.round(c.r * 255);
      cdata[k + 1] = Math.round(c.g * 255);
      cdata[k + 2] = Math.round(c.b * 255);
      cdata[k + 3] = 255;
    }
  }
  const mk = (data: Uint8Array, srgb: boolean) => {
    const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    t.wrapS = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  const entry = { height: mk(hdata, false), color: mk(cdata, true), users: 1 };
  baked.set(key, entry);
  return { key, ...entry };
}

export function buildCortex(P: Palette, o: CortexOptions): Cortex {
  const group = new THREE.Group();
  group.name = "cortex";
  const own: { dispose(): void }[] = [];
  const folds = o.folds ?? 11;
  const relief = o.relief ?? o.radius * 0.035;
  const below = o.below ?? o.height * 0.25;
  const lite = !!o.lite;

  // The vault: an ellipsoid with broad, slow lobes in its shape; the gyri themselves are in the
  // baked textures, so they stay crisp at any distance without a dense mesh.
  const dir = new THREE.Vector3();
  const v = new THREE.Vector3();
  const lobe = (d: THREE.Vector3) => fbm(d.x * 1.4 + 3.1, d.y * 1.4, d.z * 1.4 - 2.2, 2);
  const wallAt = (d: THREE.Vector3, out: THREE.Vector3) => {
    const vy = d.y >= 0 ? o.height / o.radius : below / o.radius;
    const r = o.radius - relief * 2.2 * lobe(d);
    return out.set(d.x * r, d.y * r * vy, d.z * r);
  };
  const tex = bake(P, { radius: o.radius, height: o.height, below, folds }, lite);
  const geo = new THREE.SphereGeometry(1, lite ? 96 : 160, lite ? 56 : 96);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    dir.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
    wallAt(dir, v);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    map: tex.color,
    bumpMap: tex.height,
    bumpScale: o.bump ?? 6,
    side: THREE.BackSide,
    roughness: 0.78,
    metalness: 0,
  });
  const vault = new THREE.Mesh(geo, mat);
  vault.renderOrder = -1;
  group.add(vault);
  own.push(geo, mat, {
    dispose() {
      const e = baked.get(tex.key);
      if (e && --e.users <= 0) {
        e.height.dispose();
        e.color.dispose();
        baked.delete(tex.key);
      }
    },
  });

  // --- a few neurons resting on the folds: a soma and three or four branching dendrites ---
  const count = lite ? Math.round((o.neurons ?? 0) * 0.6) : o.neurons ?? 0;
  if (count > 0) {
    let seed = 1;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const lines: number[] = [];
    const shade: number[] = [];
    const somas: number[] = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const tan = new THREE.Vector3();
    const axis = new THREE.Vector3();
    const toWall = (d: THREE.Vector3, out: THREE.Vector3) => {
      wallAt(d, out);
      return out.multiplyScalar(0.985); // just off the surface, never inside it
    };
    const grow = (from: THREE.Vector3, heading: THREE.Vector3, steps: number, depth: number, w: number) => {
      const d = from.clone();
      const h = heading.clone();
      for (let s = 0; s < steps; s++) {
        toWall(d, a);
        // turn a little, stay tangent to the wall
        axis.copy(d);
        h.applyAxisAngle(axis, (rnd() - 0.5) * 0.28);
        h.sub(axis.clone().multiplyScalar(h.dot(axis))).normalize();
        d.addScaledVector(h, 0.011 + rnd() * 0.006).normalize();
        toWall(d, b);
        const k = w * (1 - s / steps);
        lines.push(a.x, a.y, a.z, b.x, b.y, b.z);
        shade.push(k, k, k, k * 0.85, k * 0.85, k * 0.85);
        if (depth > 0 && rnd() < 0.1) grow(d, h.clone().applyAxisAngle(axis, (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.5)), Math.floor(steps * 0.55), depth - 1, k * 0.8);
      }
    };
    for (let n = 0; n < count; n++) {
      // spread around the room, mostly on the walls, a few on the vault
      const az = (n / count) * Math.PI * 2 + rnd() * 0.5;
      const el = -0.05 + Math.pow(rnd(), 1.6) * 0.95;
      dir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
      toWall(dir, v);
      somas.push(v.x, v.y, v.z);
      const branches = 3 + Math.floor(rnd() * 2);
      for (let k = 0; k < branches; k++) {
        tan.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(dir).normalize();
        grow(dir, tan, 14 + Math.floor(rnd() * 14), 2, 1);
      }
    }
    const fibre = P.signal.clone().lerp(P.paper0, 0.25);
    const lineCol = new Float32Array(shade.length);
    for (let i = 0; i < shade.length; i += 3) lineCol.set([fibre.r * shade[i], fibre.g * shade[i], fibre.b * shade[i]], i);
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
    lgeo.setAttribute("color", new THREE.BufferAttribute(lineCol, 3));
    const lmat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false, fog: true });
    const dendrites = new THREE.LineSegments(lgeo, lmat);
    group.add(dendrites);
    own.push(lgeo, lmat);

    // Somas: soft points of light, faint and still.
    const cv = document.createElement("canvas");
    cv.width = cv.height = 64;
    const g = cv.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.45)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    const sgeo = new THREE.BufferGeometry();
    sgeo.setAttribute("position", new THREE.Float32BufferAttribute(somas, 3));
    const smat = new THREE.PointsMaterial({
      map: tex,
      color: P.brassLight.clone().lerp(P.paper0, 0.4),
      size: o.radius * 0.03,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    group.add(new THREE.Points(sgeo, smat));
    own.push(tex, sgeo, smat);
  }

  return {
    group,
    dispose() {
      group.removeFromParent();
      for (const d of own) d.dispose();
    },
  };
}

/** True on small or low-power screens: lighter geometry and smaller shadow maps. */
export function liteDevice(): boolean {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(max-width: 720px)").matches || (navigator.hardwareConcurrency ?? 8) <= 4;
}
