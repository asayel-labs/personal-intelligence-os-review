import * as THREE from "three";
import { approach, easeOut, type Director } from "@/components/mind/director";
import { contactShadow, loadPerson, PEOPLE, type Person } from "@/components/mind/people";
import { buildCortex, liteDevice, type Cortex } from "@/components/mind/cortex";
import { readPalette, type Palette } from "@/components/world/palette";
import { R_NOW, R_PAST, walkLength, walkPath, type Layout } from "./walk";

/**
 * The home scene: a person walks into the mind. The room is built only from the account's
 * own knowledge — a sheet per item, a thread per link, a ring per month — and she walks the aisle
 * from the oldest layer to the present. The way in is short and can be skipped or paused; after it
 * the camera rests on the whole room and nothing moves but her breathing. Sheets are clickable
 * (the DOM card carries the title and the way into the memory). No AI, no network beyond the model.
 */
const PACE = 1.15; // m/s, the walk clip's own stride (no foot sliding)
const TURN = 1.1; // s to turn and face the room after arriving
const SETTLE = 2.4; // s for the camera to rise into the resting view
const SHEET_W = 0.44;
const SHEET_H = 0.58;

type Phase = "waiting" | "walking" | "arriving" | "resting";

function sheetTexture(p: Palette): THREE.CanvasTexture {
  // A sheet's face: margin rule and ruled lines in faded ink. Generic marks, never real text.
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 168;
  const g = c.getContext("2d")!;
  g.fillStyle = `#${p.paper0.getHexString()}`;
  g.fillRect(0, 0, 128, 168);
  g.fillStyle = `#${p.navy.getHexString()}`;
  g.globalAlpha = 0.55;
  g.fillRect(14, 16, 70, 7);
  g.globalAlpha = 0.18;
  for (let y = 36; y < 156; y += 11) g.fillRect(14, y, y % 3 ? 100 : 72, 2);
  g.globalAlpha = 0.35;
  g.fillStyle = `#${p.brassDeep.getHexString()}`;
  g.fillRect(6, 12, 2, 144);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class MindWalkScene implements Director {
  private pal: Palette;
  private root = new THREE.Group();
  private sheets: THREE.InstancedMesh | null = null;
  private threads: THREE.LineSegments | null = null;
  private threadColors: Float32Array | null = null;
  private layout: Layout | null = null;
  private person: Person | null = null;
  private shadow: THREE.Mesh | null = null;
  private disposables: { dispose(): void }[] = [];
  private cortex: Cortex | null = null;
  private phase: Phase = "waiting";
  private clock = 0; // seconds into the current phase
  private paused = false;
  private reduced = false;
  private hovered: string | null = null;
  private selected: string | null = null;
  private glow: number[] = [];
  private orbit = 0;
  private orbitTarget = 0;
  private camPos = new THREE.Vector3(0, 1.9, -R_PAST - 4.5);
  private camLook = new THREE.Vector3(0, 1.2, -R_PAST);
  private tmp = new THREE.Object3D();
  private colour = new THREE.Color();
  private walkSeconds = walkLength() / PACE;
  private waitTimer = 0;
  private alive = true;
  onPhase?: (phase: Phase) => void;

  constructor() {
    this.pal = readPalette();
  }

  attach(scene: THREE.Scene) {
    const P = this.pal;
    const lite = liteDevice();
    scene.background = null;
    // The room is a mind: cortex walls far enough out for the knowledge to breathe; the fog
    // only softens the far folds, it no longer swallows them.
    scene.fog = new THREE.Fog(P.ink0, 13, 38);
    scene.add(this.root);
    this.cortex = buildCortex(P, { radius: 17, height: 10, below: 3, folds: 11, relief: 0.6, bump: 10, neurons: 22, lite });
    this.root.add(this.cortex.group);

    // Light: a soft sky, one warm key that casts the only shadows, a cool rim, and the present glowing low.
    this.root.add(new THREE.HemisphereLight(P.paper0.clone().lerp(P.brassLight, 0.12), P.ink0.clone().lerp(P.navy, 0.25), 1.7));
    const key = new THREE.DirectionalLight(P.paper0.clone().lerp(P.brassLight, 0.3), 2.5);
    key.position.set(4.5, 10, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(lite ? 512 : 1024);
    key.shadow.intensity = 0.6; // soft: depth, not stains
    const sc = key.shadow.camera;
    sc.left = sc.bottom = -9.5;
    sc.right = sc.top = 9.5;
    sc.near = 2;
    sc.far = 28;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 4;
    this.root.add(key, key.target);
    const rim = new THREE.DirectionalLight(P.signal, 0.6);
    rim.position.set(-6, 4, -8);
    this.root.add(rim);
    const heartGlow = new THREE.PointLight(P.brassLight, 3.5, 7, 1.7);
    heartGlow.position.set(0, 0.35, 0);
    this.root.add(heartGlow);

    // The floor: ink, with the present lit faintly at the centre; it takes her shadow and the sheets'.
    const floorGeo = new THREE.CircleGeometry(R_PAST + 3.5, 96);
    const floorMat = new THREE.MeshStandardMaterial({ color: P.ink2.clone().lerp(P.navy, 0.14), roughness: 0.9, metalness: 0 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.root.add(floor);
    const heartGeo = new THREE.CircleGeometry(1.3, 64);
    const heartMat = new THREE.MeshBasicMaterial({ color: P.brass, transparent: true, opacity: 0.09, depthWrite: false });
    const heart = new THREE.Mesh(heartGeo, heartMat);
    heart.rotation.x = -Math.PI / 2;
    heart.position.y = 0.004;
    this.root.add(heart);
    this.disposables.push(floorGeo, floorMat, heartGeo, heartMat);

    this.shadow = contactShadow();
    this.shadow.visible = false;
    this.root.add(this.shadow);
    if (this.layout) this.build(this.layout);

    loadPerson(PEOPLE.hero)
      .then((p) => {
        if (!this.alive) return p.dispose();
        this.person = p;
        const start = walkPath(0);
        p.root.position.set(start.x, 0, start.z);
        p.root.rotation.y = start.heading;
        p.play(this.reduced ? "idle" : "walk_self_assured", 0);
        this.root.add(p.root);
        this.shadow!.visible = true;
        if (this.reduced) this.skip();
        else if (this.phase === "waiting") this.setPhase("walking");
      })
      .catch(() => {
        // Without her the room still stands: go straight to the resting view.
        if (this.alive) this.skip();
      });
  }

  setReduced(reduced: boolean) {
    this.reduced = reduced;
    if (reduced) this.skip();
  }

  setLayout(l: Layout) {
    this.layout = l;
    if (this.root.parent) this.build(l);
  }

  /** Pause or resume everything that moves (the walk, the camera, her breathing). */
  setPaused(p: boolean) {
    this.paused = p;
  }

  /** Jump to the resting view: she stands at the centre, facing the room. */
  skip() {
    const end = walkPath(1);
    if (this.person) {
      this.person.root.position.set(end.x, 0, end.z);
      this.person.root.rotation.y = 0;
      this.person.play("idle", 0);
    }
    this.setPhase("resting");
    this.clock = SETTLE;
  }

  setHovered(id: string | null) {
    this.hovered = id;
  }

  setSelected(id: string | null) {
    this.selected = id;
  }

  dragBy(dx: number) {
    if (this.phase !== "resting") return;
    this.orbitTarget = THREE.MathUtils.clamp(this.orbitTarget + dx * 0.004, -0.7, 0.7);
  }

  pick(ray: THREE.Raycaster): string | null {
    if (!this.sheets || !this.layout) return null;
    const hit = ray.intersectObject(this.sheets, false)[0];
    return hit?.instanceId != null ? this.layout.sheets[hit.instanceId].id : null;
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.clock = 0;
    this.onPhase?.(p);
  }

  private build(l: Layout) {
    const P = this.pal;
    if (this.sheets) {
      this.sheets.removeFromParent();
      this.sheets.dispose();
    }
    if (this.threads) {
      this.threads.removeFromParent();
      this.threads.geometry.dispose();
    }
    this.root.children.filter((c) => c.userData.ring).forEach((c) => {
      c.removeFromParent();
      (c as THREE.Mesh).geometry.dispose();
    });

    // Rings: one per layer of time, brass hairlines on the floor.
    const ringMat = new THREE.MeshBasicMaterial({ color: P.brassDeep, transparent: true, opacity: 0.55, depthWrite: false });
    this.disposables.push(ringMat);
    for (const r of l.rings) {
      const geo = new THREE.RingGeometry(r.r - 0.012, r.r + 0.012, 160);
      const ring = new THREE.Mesh(geo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.006;
      ring.userData.ring = true;
      this.root.add(ring);
    }

    // Sheets: one instanced paper per piece of knowledge.
    const geo = new THREE.PlaneGeometry(SHEET_W, SHEET_H);
    const tex = sheetTexture(P);
    const mat = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    this.disposables.push(geo, tex, mat);
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, l.sheets.length));
    mesh.count = l.sheets.length;
    mesh.castShadow = true;
    l.sheets.forEach((s, i) => {
      this.tmp.position.set(s.x, s.y, s.z);
      this.tmp.rotation.set(-0.06, s.yaw, 0);
      this.tmp.scale.setScalar(1);
      this.tmp.updateMatrix();
      mesh.setMatrixAt(i, this.tmp.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    this.sheets = mesh;
    this.glow = l.sheets.map(() => 1);
    this.root.add(mesh);

    // Threads: one arc per real link, hung between the two sheets.
    const SEG = 12;
    const pos = new Float32Array(l.threads.length * SEG * 2 * 3);
    this.threadColors = new Float32Array(pos.length);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    let o = 0;
    for (const [i, j] of l.threads) {
      const s = l.sheets[i];
      const t = l.sheets[j];
      a.set(s.x, s.y + SHEET_H / 2, s.z);
      b.set(t.x, t.y + SHEET_H / 2, t.z);
      mid.addVectors(a, b).multiplyScalar(0.5);
      mid.y += 0.25 + a.distanceTo(b) * 0.22;
      const pts = curve.getPoints(SEG);
      for (let k = 0; k < SEG; k++) {
        pos.set([pts[k].x, pts[k].y, pts[k].z, pts[k + 1].x, pts[k + 1].y, pts[k + 1].z], o);
        o += 6;
      }
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    lineGeo.setAttribute("color", new THREE.BufferAttribute(this.threadColors, 3));
    const lineMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false });
    this.disposables.push(lineMat);
    this.threads = new THREE.LineSegments(lineGeo, lineMat);
    this.root.add(this.threads);
    this.paint(true, 0);
  }

  /** Focus: the hovered or selected sheet, its threads and the sheets at their other ends stay lit; the rest recede. */
  private paint(snap: boolean, dt: number): boolean {
    const l = this.layout;
    if (!l || !this.sheets) return false;
    const P = this.pal;
    const focus = this.hovered ?? this.selected;
    const fi = focus ? l.sheets.findIndex((s) => s.id === focus) : -1;
    const near = new Set<number>();
    if (fi >= 0) for (const [i, j] of l.threads) if (i === fi) near.add(j); else if (j === fi) near.add(i);
    let moving = false;
    l.sheets.forEach((s, i) => {
      const target = fi < 0 ? 1 : i === fi ? 1.25 : near.has(i) ? 1 : 0.35;
      const g = snap || this.reduced ? target : approach(this.glow[i], target, 7, dt);
      if (Math.abs(g - target) > 0.003) moving = true;
      this.glow[i] = g;
      // Paper ages: the newest is the cleanest cream; old sheets fade towards the floor.
      const base = i === fi ? P.white : s.recent ? P.paper0.clone().lerp(P.brassLight, 0.35) : P.paper0.clone().lerp(P.paper1, s.age);
      this.colour.copy(P.ink2).lerp(base, Math.min(1, 0.25 + 0.6 * g));
      this.sheets!.setColorAt(i, this.colour);
    });
    if (this.sheets.instanceColor) this.sheets.instanceColor.needsUpdate = true;
    if (this.threads && this.threadColors) {
      const SEGV = 24; // vertices per thread
      l.threads.forEach(([i, j], k) => {
        const on = fi >= 0 && (i === fi || j === fi);
        const c = on ? P.signal : P.brass;
        const w = fi < 0 ? 0.55 : on ? 1 : 0.12;
        for (let v = 0; v < SEGV; v++) this.threadColors!.set([c.r * w, c.g * w, c.b * w], (k * SEGV + v) * 3);
      });
      (this.threads.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    }
    return moving;
  }

  /** The resting view: the whole room, a little above eye height, framed for any aspect. */
  private restPose(aspect: number, camera: THREE.PerspectiveCamera, out: THREE.Vector3, look: THREE.Vector3) {
    const portrait = aspect < 1;
    camera.fov = portrait ? 46 : 34;
    camera.updateProjectionMatrix();
    const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const halfW = R_PAST + 0.6;
    const halfH = 3.6;
    const dist = Math.max(halfH / t, halfW / (t * aspect)) * (portrait ? 0.4 : 0.66);
    const el = portrait ? 0.46 : 0.4;
    const az = this.orbit;
    out.set(Math.sin(az) * Math.cos(el) * dist, 0.9 + Math.sin(el) * dist, Math.cos(az) * Math.cos(el) * dist);
    look.set(0, 0.75, -1.2);
  }

  update(dt: number, camera: THREE.PerspectiveCamera, aspect: number): boolean {
    const run = !this.paused;
    const step = run ? dt : 0;
    const person = this.person;
    if (this.phase === "waiting") {
      // The model is still loading: hold the doorway view; give up waiting after a few seconds.
      this.waitTimer += dt;
      if (this.waitTimer > 6) this.skip();
    }
    this.clock += step;
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (this.phase === "walking" && person) {
      const u = Math.min(1, this.clock / this.walkSeconds);
      const p = walkPath(u);
      person.root.position.set(p.x, 0, p.z);
      person.root.rotation.y = p.heading;
      // Over her shoulder, a step behind and to the side; the lens leads where she is going.
      const back = new THREE.Vector3(Math.sin(p.heading), 0, Math.cos(p.heading));
      desiredPos.set(p.x - back.x * 3.1 + back.z * 0.9, 1.85, p.z - back.z * 3.1 - back.x * 0.9);
      desiredLook.set(p.x + back.x * 2.4, 1.15, p.z + back.z * 2.4);
      if (u >= 1) {
        person.play("idle", 0.6);
        this.setPhase("arriving");
      }
    } else if (this.phase === "arriving" && person) {
      // She turns to face the room while the camera rises.
      const k = easeOut(this.clock / TURN);
      const from = walkPath(1).heading;
      person.root.rotation.y = from + (0 - from) * k;
      this.restPose(aspect, camera, desiredPos, desiredLook);
      if (this.clock > SETTLE) this.setPhase("resting");
    } else {
      this.restPose(aspect, camera, desiredPos, desiredLook);
    }

    if (this.phase === "waiting") {
      desiredPos.set(0.9, 1.9, -R_PAST - 4.6);
      desiredLook.set(0, 1.2, -R_PAST / 2);
    }
    const rate = this.phase === "walking" ? 3.2 : 1.8;
    if (this.reduced || (this.phase === "resting" && this.clock >= SETTLE && this.camPos.distanceTo(desiredPos) < 0.002)) {
      this.camPos.copy(desiredPos);
      this.camLook.copy(desiredLook);
    } else if (run) {
      this.camPos.set(approach(this.camPos.x, desiredPos.x, rate, dt), approach(this.camPos.y, desiredPos.y, rate, dt), approach(this.camPos.z, desiredPos.z, rate, dt));
      this.camLook.set(approach(this.camLook.x, desiredLook.x, rate, dt), approach(this.camLook.y, desiredLook.y, rate, dt), approach(this.camLook.z, desiredLook.z, rate, dt));
    }
    this.orbit = this.reduced ? this.orbitTarget : approach(this.orbit, this.orbitTarget, 5, dt);
    camera.position.copy(this.camPos);
    camera.lookAt(this.camLook);

    if (person) {
      if (run && !this.reduced) person.tick(dt);
      this.shadow!.position.set(person.root.position.x, 0.005, person.root.position.z);
    }
    const lit = this.paint(false, dt);
    const camMoving = this.camPos.distanceTo(desiredPos) > 0.002 || Math.abs(this.orbit - this.orbitTarget) > 1e-4;
    // Breathing keeps frames coming while visible; paused or reduced, the scene is still.
    const breathing = Boolean(person) && run && !this.reduced;
    return breathing || lit || camMoving || this.phase !== "resting";
  }

  /** Screen position of the given sheet's top edge (CSS px), for the DOM card; null when off-screen or behind. */
  anchorOf(id: string, camera: THREE.Camera, w: number, h: number): { x: number; y: number } | null {
    const s = this.layout?.sheets.find((x) => x.id === id);
    if (!s) return null;
    const v = new THREE.Vector3(s.x, s.y + SHEET_H / 2 + 0.05, s.z).project(camera);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  }

  /** Screen positions for the time-ring labels (along the aisle) and region labels (outer edge of each sector). */
  labelAnchors(camera: THREE.Camera, w: number, h: number) {
    const l = this.layout;
    if (!l) return [];
    const out: { key: string; x: number; y: number; hidden: boolean }[] = [];
    const v = new THREE.Vector3();
    const put = (key: string, x: number, y: number, z: number) => {
      v.set(x, y, z).project(camera);
      out.push({ key, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, hidden: v.z > 1 || v.x < -1.05 || v.x > 1.05 || v.y < -1.05 || v.y > 1.05 });
    };
    // Ring dates on the near side of the floor (towards the camera), where the rings spread apart;
    // a date that would touch the previous one is left out rather than stacked.
    let last = -Infinity;
    l.rings.forEach((r, i) => {
      put(`ring:${i}`, 0.25, 0.02, r.r);
      const a = out[out.length - 1];
      if (Math.abs(a.y - last) < 18) a.hidden = true;
      else last = a.y;
    });
    // Region names float above the middle of their sector.
    const mid = (R_NOW + R_PAST) / 2;
    for (const s of l.sectors) put(`region:${s.region}`, Math.cos(s.angle) * mid, 2.15, Math.sin(s.angle) * mid);
    return out;
  }

  get resting() {
    return this.phase === "resting";
  }

  dispose() {
    this.alive = false;
    this.cortex?.dispose();
    this.person?.dispose();
    this.sheets?.dispose();
    this.threads?.geometry.dispose();
    this.shadow?.geometry.dispose();
    (this.shadow?.material as THREE.MeshBasicMaterial | undefined)?.map?.dispose();
    (this.shadow?.material as THREE.Material | undefined)?.dispose();
    this.root.children.filter((c) => c.userData.ring).forEach((c) => (c as THREE.Mesh).geometry.dispose());
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.root.removeFromParent();
  }
}
