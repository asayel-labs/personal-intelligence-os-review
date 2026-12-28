import * as THREE from "three";
import { readPalette, type Palette } from "@/components/world/palette";
import { approach, easeOut, type Director } from "@/components/mind/director";
import type { RoomState, SeatKey } from "@/lib/council/room";
import { contactShadow, loadPerson, PEOPLE, type Person } from "@/components/mind/people";
import { buildCortex, liteDevice } from "@/components/mind/cortex";

/**
 * The Council Room: five seated advisors (plaster busts stand in until the people load, or
 * if they cannot) around a lacquered round table under one warm lamp. An absent advisor (light
 * mode) leaves an empty chair. An advisor moves — leans in, thinks — only while a real request for
 * that seat is in flight, and for a few seconds after something stored changes; otherwise still.
 * Everything that changes is bound to stored state (lib/council/room.ts) plus one live flag,
 * "thinking", set only while a request for that seat is in flight:
 *   evidence papers travel to the seated advisors once their step starts;
 *   an advisor's sheet appears only when its turn is stored ok;
 *   review threads run reviewer → author (brass = conceded, muted red = rebutted);
 *   the centre paper lights only for a stored, valid synthesis, and dims on failure.
 * Text never lives in WebGL: names, states and content are DOM.
 */

const SEATS: SeatKey[] = ["chair", "strategic", "technical", "creative", "critical"];
/** Angle from the viewer's axis (+z), clockwise seen from above. Right side = Arabic reading start. */
const ANGLE: Record<SeatKey, number> = { chair: Math.PI, strategic: 2.3, technical: 1.42, creative: -2.3, critical: -1.42 };
const SEAT_R = 2.5;
const MODEL: Record<SeatKey, string> = { strategic: PEOPLE.strategist, creative: PEOPLE.creative, critical: PEOPLE.critic, technical: PEOPLE.technical, chair: PEOPLE.chair };
const SETTLE_S = 6; // seconds of breathing after a change before the room holds still
const BUST = 1.18;
const TABLE_R = 2.05;
const TABLE_Y = 0.7;
/** The pendant lamp hangs low over the table centre, above the line of sight to the far advisor. */
const LAMP_Y = 2.68;
const LAMP_I = 13;

type SeatRig = {
  key: SeatKey;
  group: THREE.Group;
  bust: THREE.Group;
  light: THREE.SpotLight;
  sheet: THREE.Mesh;
  mark: THREE.Mesh;
  anchor: THREE.Vector3;
  sheetAt: THREE.Vector3;
  pickables: THREE.Object3D[];
  person: Person | null;
  clip: string;
  // animated values
  presence: number;
  glow: number;
  sheetIn: number;
};

type Paper = { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; t: number; target: number; seat: SeatKey | null };
type Thread = { key: string; mesh: THREE.Mesh; count: number; drawn: number };

function seatPos(key: SeatKey, r: number, y = 0): THREE.Vector3 {
  const a = ANGLE[key];
  return new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);
}

/** Lathe profile of a plaster bust: plinth, shoulders, neck. Head is separate (its own facets). */
function torsoGeometry(): THREE.BufferGeometry {
  const p = [
    [0, 0], [0.34, 0], [0.35, 0.04], [0.33, 0.08], [0.36, 0.1], [0.4, 0.22], [0.39, 0.36], [0.33, 0.46], [0.22, 0.53], [0.11, 0.57], [0.085, 0.6], [0.08, 0.7], [0, 0.7],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const g = new THREE.LatheGeometry(p, 48);
  g.scale(1.5, 0.86, 0.7); // broad, flat shoulders
  g.computeVertexNormals();
  return g;
}

function headGeometry(facets: number): THREE.BufferGeometry {
  const p = [
    [0, 0], [0.07, 0.01], [0.105, 0.05], [0.13, 0.11], [0.145, 0.18], [0.145, 0.25], [0.13, 0.31], [0.1, 0.355], [0.055, 0.38], [0, 0.385],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const g = new THREE.LatheGeometry(p, facets);
  g.scale(0.9, 1, 1.08);
  g.computeVertexNormals();
  return g;
}

export class CouncilScene implements Director {
  private pal: Palette;
  private root = new THREE.Group();
  private disposables: { dispose(): void }[] = [];
  private seats = new Map<SeatKey, SeatRig>();
  private papers: Paper[] = [];
  private threads = new Map<string, Thread>();
  private threadGroup = new THREE.Group();
  private centre!: THREE.Mesh;
  private centreMat!: THREE.MeshStandardMaterial;
  private seal!: THREE.Mesh;
  private marks = new THREE.Group();
  private lamp!: THREE.SpotLight;
  private state: RoomState | null = null;
  private thinking = new Set<SeatKey>();
  private reduced = false;
  private time = 0;
  private orbit = 0;
  private orbitTarget = 0;
  private lift = 0;
  private selected: SeatKey | null = null;
  private hovered: SeatKey | null = null;
  private centreLit = 0;
  private centreDim = 0;
  private sealIn = 0;
  private camGoal = new THREE.Vector3();
  private look = new THREE.Vector3(0, TABLE_Y + 0.1, -0.15);
  private settled = false;
  private dot: { geo: THREE.BufferGeometry; agree: THREE.Material; differ: THREE.Material } | null = null;
  private stirUntil = 0;
  private alive = true;

  constructor() {
    this.pal = readPalette();
  }

  private keep<T extends { dispose(): void }>(x: T): T {
    this.disposables.push(x);
    return x;
  }

  attach(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const P = this.pal;
    scene.background = P.ink0.clone();
    // The room is a mind: cortex walls around the table, softened, not swallowed, by the fog.
    scene.fog = new THREE.Fog(P.ink0.clone(), 12, 34);
    scene.add(this.root);
    const lite = liteDevice();
    const cortex = buildCortex(P, { radius: 14, height: 10.5, below: 3, folds: 11, relief: 0.5, bump: 10, neurons: 16, lite });
    this.root.add(cortex.group);
    this.disposables.push(cortex);

    this.root.add(new THREE.HemisphereLight(P.navy.clone().lerp(P.paper0, 0.55), P.ink0, 0.85));

    // The lamp: a brass pendant over the table centre; its warm pool falls on the table and the
    // advisors and gives them soft shadows. Everything else is lit by attention.
    const pendant = this.pendant();
    pendant.position.set(0, LAMP_Y, 0);
    this.root.add(pendant);
    // Wide enough that the seated advisors stand inside the pool, not in its fall-off.
    this.lamp = new THREE.SpotLight(P.paper0.clone().lerp(P.brassLight, 0.65), LAMP_I, 10, 1.3, 0.3, 1.4);
    this.lamp.position.set(0, LAMP_Y - 0.06, 0);
    this.lamp.target.position.set(0, 0, 0);
    this.lamp.castShadow = true;
    this.lamp.shadow.mapSize.setScalar(lite ? 512 : 1024);
    this.lamp.shadow.intensity = 0.8;
    this.lamp.shadow.camera.near = 0.3;
    this.lamp.shadow.camera.far = 9;
    this.lamp.shadow.bias = -0.0005;
    this.lamp.shadow.normalBias = 0.04;
    this.lamp.shadow.focus = 0.75; // a tighter shadow frustum: sharper where the advisors sit
    this.lamp.shadow.radius = 5;
    this.root.add(this.lamp, this.lamp.target);
    // A cool rim from behind the far wall: it grazes the folds and separates the advisors from the dark.
    const rim = new THREE.DirectionalLight(P.signal, 0.55);
    rim.position.set(-5, 6, -9);
    this.root.add(rim);

    // Floor: a dark disc that catches the lamp's falloff and the room's shadows.
    const floor = new THREE.Mesh(this.keep(new THREE.CircleGeometry(9, 64)), this.keep(new THREE.MeshStandardMaterial({ color: P.ink2.clone().lerp(P.navy, 0.1), roughness: 0.95 })));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.root.add(floor);

    // Table: lacquer top with a bevelled edge and a brass inlay ring; a single column below.
    const top = new THREE.LatheGeometry(
      // Bottom centre first and the top last, so the lathe's normals face up on the top (the lamp lights it).
      [[0, -0.05], [TABLE_R - 0.12, -0.05], [TABLE_R - 0.02, -0.02], [TABLE_R, 0.03], [TABLE_R - 0.06, 0.06], [0, 0.06]].map(([x, y]) => new THREE.Vector2(x, y)),
      96,
    );
    const lacquer = this.keep(new THREE.MeshStandardMaterial({ color: P.lacquer, roughness: 0.52, metalness: 0.1 }));
    // The top: the same lacquer, a shade warmer, so the lamp's pool reads as light and not only as a reflection.
    const topLacquer = this.keep(new THREE.MeshStandardMaterial({ color: P.lacquer.clone().lerp(P.brassDeep, 0.22).lerp(P.paper1, 0.05), roughness: 0.55, metalness: 0.08 }));
    const table = new THREE.Mesh(this.keep(top), topLacquer);
    table.position.y = TABLE_Y;
    table.receiveShadow = true; // it takes the advisors' shadows; it casts none of its own (self-shadow acne under a wide lamp)
    this.root.add(table);
    const column = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.32, 0.55, TABLE_Y - 0.05, 32)), lacquer);
    column.position.y = (TABLE_Y - 0.05) / 2;
    this.root.add(column);
    const brass = this.keep(new THREE.MeshStandardMaterial({ color: P.brass, roughness: 0.35, metalness: 0.75 }));
    const inlay = new THREE.Mesh(this.keep(new THREE.TorusGeometry(TABLE_R - 0.22, 0.006, 6, 160)), brass);
    inlay.rotation.x = -Math.PI / 2;
    inlay.position.y = TABLE_Y + 0.062;
    this.root.add(inlay);

    // Centre paper: the decision. Lit only by a valid synthesis.
    this.centreMat = this.keep(new THREE.MeshStandardMaterial({ color: P.paper0, roughness: 0.92, emissive: P.brassLight, emissiveIntensity: 0 }));
    this.centre = new THREE.Mesh(this.keep(new THREE.PlaneGeometry(0.62, 0.82)), this.centreMat);
    this.centre.rotation.x = -Math.PI / 2;
    this.centre.position.set(0, TABLE_Y + 0.066, 0);
    this.centre.name = "centre";
    this.centre.receiveShadow = true;
    this.root.add(this.centre);
    // Approval seal: a brass disc pressed into the corner of the paper.
    this.seal = new THREE.Mesh(this.keep(new THREE.CircleGeometry(0.065, 32)), brass);
    this.seal.rotation.x = -Math.PI / 2;
    this.seal.position.set(0.19, TABLE_Y + 0.068, 0.27);
    this.seal.scale.setScalar(0.001);
    this.root.add(this.seal);
    this.marks.position.set(0, TABLE_Y + 0.068, 0);
    this.root.add(this.marks);
    this.root.add(this.threadGroup);

    const plaster = this.keep(new THREE.MeshStandardMaterial({ color: P.paper0.clone().lerp(P.paper1, 0.35), roughness: 0.88 }));
    const plasterFacet = this.keep(new THREE.MeshStandardMaterial({ color: P.paper0.clone().lerp(P.paper1, 0.35), roughness: 0.8, flatShading: true }));
    const torso = this.keep(torsoGeometry());
    const head = this.keep(headGeometry(40));
    const headFacet = this.keep(headGeometry(7));
    const sheetGeo = this.keep(new THREE.PlaneGeometry(0.3, 0.4));
    const markGeo = this.keep(new THREE.CircleGeometry(0.03, 20));

    for (const key of SEATS) {
      const group = new THREE.Group();
      const at = seatPos(key, SEAT_R);
      group.position.copy(at);
      group.lookAt(0, 0, 0);
      const bust = new THREE.Group();
      const isChair = key === "chair";
      const scale = isChair ? 1.08 : 1;
      const t = new THREE.Mesh(torso, plaster);
      const h = new THREE.Mesh(key === "critical" ? headFacet : head, key === "critical" ? plasterFacet : plaster);
      h.position.y = 0.585; // sits on the neck (torso is scaled to 0.86 height)
      h.rotation.x = 0.1; // a slight bow towards the table
      bust.add(t, h);
      t.castShadow = h.castShadow = true;
      bust.scale.setScalar(scale * BUST);
      bust.position.y = 0.02;
      this.attribute(key, bust, brass);
      group.add(bust);

      // A pool of attention from above the seat.
      const light = new THREE.SpotLight(P.paper0, 0, 5, 0.42, 0.9, 1.4);
      light.position.set(0, 3.6, 0.9);
      light.target.position.set(0, 0.9, 0);
      group.add(light, light.target);

      // The advisor's sheet: on the table in front of the seat, appears only when the turn is stored ok.
      const sheetAt = seatPos(key, TABLE_R - 0.55, TABLE_Y + 0.067);
      const sheet = new THREE.Mesh(sheetGeo, this.keep(new THREE.MeshStandardMaterial({ color: P.paper0, roughness: 0.92, transparent: true, opacity: 0 })));
      sheet.rotation.set(-Math.PI / 2, 0, -ANGLE[key]);
      sheet.position.copy(sheetAt);
      sheet.receiveShadow = true;
      this.root.add(sheet);
      // A small muted-red mark where a failed turn would have put its sheet.
      const mark = new THREE.Mesh(markGeo, this.keep(new THREE.MeshBasicMaterial({ color: P.rose, transparent: true, opacity: 0 })));
      mark.rotation.x = -Math.PI / 2;
      mark.position.copy(sheetAt).add(new THREE.Vector3(0, 0.002, 0));
      this.root.add(mark);

      // The chair stays even when its advisor is absent: an empty seat is the honest light mode.
      const chair = this.chair(lacquer, brass);
      chair.position.copy(seatPos(key, SEAT_R + 0.08));
      chair.lookAt(0, 0, 0);
      this.root.add(chair);
      // An invisible hit volume per seat, so picking does not raycast skinned meshes.
      const hit = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.36, 0.36, 1.5, 12)), this.keep(new THREE.MeshBasicMaterial()));
      hit.position.y = 0.75;
      hit.visible = false;
      group.add(hit);

      this.root.add(group);
      const anchor = at.clone().add(new THREE.Vector3(0, 1.52, 0));
      group.traverse((o) => (o.userData.seat = key));
      const rig: SeatRig = { key, group, bust, light, sheet, mark, anchor, sheetAt, pickables: [hit], person: null, clip: "", presence: 1, glow: 0, sheetIn: 0 };
      this.seats.set(key, rig);
      loadPerson(MODEL[key])
        .then((p) => {
          if (!this.alive) return p.dispose();
          rig.person = p;
          p.root.traverse((o) => (o.userData.seat = key));
          group.add(p.root, contactShadow(0.5, 0.35));
          bust.visible = false;
          this.stirUntil = this.time + SETTLE_S;
          this.settled = false;
        })
        .catch(() => undefined); // the bust stays: the room still reads
    }
    this.frame(camera, 16 / 9, true);
  }

  /** The pendant: a cord from the dark above, a brass shade, a warm bulb inside. Casts no shadow. */
  private pendant(): THREE.Group {
    const P = this.pal;
    const g = new THREE.Group();
    const cord = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.008, 0.008, 6, 6)), this.keep(new THREE.MeshStandardMaterial({ color: P.ink0, roughness: 0.7 })));
    cord.position.y = 3.25;
    // Bottom rim first, so the lathe's front faces point outwards (brass outside, lining inside).
    const profile = [[0.24, 0], [0.216, 0.016], [0.16, 0.064], [0.096, 0.128], [0.056, 0.176], [0.04, 0.2], [0.024, 0.208]].map(([x, y]) => new THREE.Vector2(x, y));
    const shell = new THREE.Mesh(this.keep(new THREE.LatheGeometry(profile, 64)), this.keep(new THREE.MeshStandardMaterial({ color: P.brass, roughness: 0.32, metalness: 0.8 })));
    const lining = new THREE.Mesh(
      this.keep(new THREE.LatheGeometry(profile.map((v) => new THREE.Vector2(v.x * 0.97, v.y - 0.004)), 64)),
      this.keep(new THREE.MeshBasicMaterial({ color: P.paper0.clone().lerp(P.brassLight, 0.55), side: THREE.BackSide, fog: false })),
    );
    const bulb = new THREE.Mesh(this.keep(new THREE.SphereGeometry(0.04, 20, 12)), this.keep(new THREE.MeshBasicMaterial({ color: P.paper0.clone().lerp(P.white, 0.6), fog: false })));
    bulb.position.y = 0.04;
    g.add(cord, shell, lining, bulb);
    return g;
  }

  /** A plain lacquer chair (seat at sitting height, a low back), facing the table along +Z. */
  private chair(wood: THREE.Material, brass: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const seat = new THREE.Mesh(this.keep(new THREE.BoxGeometry(0.5, 0.05, 0.46)), wood);
    seat.position.y = 0.47;
    const back = new THREE.Mesh(this.keep(new THREE.BoxGeometry(0.5, 0.5, 0.04)), wood);
    back.position.set(0, 0.76, -0.22);
    back.rotation.x = -0.08;
    const rail = new THREE.Mesh(this.keep(new THREE.BoxGeometry(0.5, 0.012, 0.012)), brass);
    rail.position.set(0, 1.01, -0.24);
    g.add(seat, back, rail);
    seat.castShadow = back.castShadow = true;
    for (const [x, z] of [[-0.21, -0.19], [0.21, -0.19], [-0.21, 0.19], [0.21, 0.19]]) {
      const leg = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.018, 0.014, 0.45, 8)), wood);
      leg.position.set(x, 0.225, z);
      g.add(leg);
    }
    return g;
  }

  /** One quiet attribute per advisor, in brass: how each one looks at a decision. */
  private attribute(key: SeatKey, bust: THREE.Group, brass: THREE.Material) {
    const g = new THREE.Group();
    if (key === "strategic") {
      // بصيرة: an orbit at eye level — seeing further out.
      const ring = new THREE.Mesh(this.keep(new THREE.TorusGeometry(0.22, 0.005, 6, 96)), brass);
      ring.position.y = 0.78;
      ring.rotation.set(Math.PI / 2 - 0.25, 0.3, 0);
      g.add(ring);
    } else if (key === "creative") {
      // أفق: a horizon arc rising behind the head.
      const arc = new THREE.Mesh(this.keep(new THREE.TorusGeometry(0.3, 0.006, 6, 96, Math.PI)), brass);
      arc.position.set(0, 0.62, -0.12);
      g.add(arc);
    } else if (key === "technical") {
      // مِعمار: a square frame — the plan behind the idea.
      const box = this.keep(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.46, 0.46, 0.001)));
      const frame = new THREE.LineSegments(box, this.keep(new THREE.LineBasicMaterial({ color: this.pal.brass })));
      frame.position.set(0, 0.76, -0.16);
      frame.rotation.z = Math.PI / 4;
      g.add(frame);
    } else if (key === "critical") {
      // ناقد: a faceted head (set above) and a single vertical blade-line before the chest.
      const blade = new THREE.Mesh(this.keep(new THREE.BoxGeometry(0.008, 0.32, 0.008)), brass);
      blade.position.set(0, 0.32, 0.3);
      g.add(blade);
    } else {
      // ميزان: a balance beam above the head, two pans level.
      const beam = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.005, 0.005, 0.56, 8)), brass);
      beam.rotation.z = Math.PI / 2;
      beam.position.y = 1.1;
      const post = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.004, 0.004, 0.1, 8)), brass);
      post.position.y = 1.03;
      g.add(beam, post);
      for (const s of [-1, 1]) {
        const pan = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.06, 0.045, 0.012, 24)), brass);
        pan.position.set(0.27 * s, 1.0, 0);
        const cord = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.002, 0.002, 0.1, 4)), brass);
        cord.position.set(0.27 * s, 1.05, 0);
        g.add(pan, cord);
      }
    }
    bust.add(g);
  }

  setReduced(reduced: boolean) {
    this.reduced = reduced;
  }

  setSelected(key: SeatKey | null) {
    this.selected = key;
    this.settled = false;
  }

  setHovered(key: SeatKey | null) {
    this.hovered = key;
    this.settled = false;
    if (key) this.stirUntil = Math.max(this.stirUntil, this.time + 2);
  }

  /** Feed stored state + which seats are working right now. Returns nothing; the host wakes. */
  setState(state: RoomState, thinking: SeatKey[]) {
    const first = this.state === null;
    this.state = state;
    this.thinking = new Set(thinking);
    this.settled = false;
    this.stirUntil = this.time + SETTLE_S;
    this.syncPapers(first);
    this.syncThreads(first);
    this.syncMarks();
  }

  /** Evidence papers: on the table centre, then one copy before each seated advisor once step 2 starts. */
  private syncPapers(snap: boolean) {
    const s = this.state!;
    const count = Math.min(s.evidence, 8);
    const seated = s.seats.filter((x) => x.role !== "chair" && x.state !== "absent").map((x) => x.role);
    const started = s.seats.some((x) => x.role !== "chair" && x.state !== "waiting" && x.state !== "absent") || s.next.some((k) => k !== "chair" && this.thinking.has(k));
    const want = count === 0 ? 0 : count + (started ? seated.length : 0);
    const geo = this.papers[0]?.mesh.geometry ?? this.keep(new THREE.PlaneGeometry(0.16, 0.21));
    while (this.papers.length < want) {
      const mat = this.keep(new THREE.MeshStandardMaterial({ color: this.pal.paper0.clone().lerp(this.pal.paper1, 0.5), roughness: 0.95 }));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      this.root.add(mesh);
      this.papers.push({ mesh, from: new THREE.Vector3(), to: new THREE.Vector3(), t: 1, target: 1, seat: null });
    }
    for (let i = 0; i < this.papers.length; i++) {
      const p = this.papers[i];
      p.mesh.visible = i < want;
      // The pinned evidence: a loose fan on the near side of the decision paper.
      const pile = new THREE.Vector3(-0.55 + (i % 4) * 0.36, TABLE_Y + 0.064 + i * 0.0006, 0.62 + Math.floor(i / 4) * 0.05);
      if (i < count) {
        p.to.copy(pile);
        p.mesh.rotation.z = (i % 2 ? 1 : -1) * 0.06 * (i % 3);
        if (snap || p.seat === null) {
          p.from.copy(pile);
          p.t = 1;
        }
        p.seat = null;
        continue;
      }
      const seat = seated[i - count];
      if (!seat) continue;
      const dest = seatPos(seat, TABLE_R - 0.95, TABLE_Y + 0.066);
      if (p.seat !== seat) {
        p.from.set(0, TABLE_Y + 0.064, 0.62);
        p.to.copy(dest);
        p.seat = seat;
        p.mesh.rotation.z = -ANGLE[seat];
        p.t = snap || this.reduced ? 1 : 0;
      }
    }
  }

  private syncThreads(snap: boolean) {
    const s = this.state!;
    const keys = new Set<string>();
    for (const th of s.threads) {
      const key = `${th.from}>${th.to}`;
      keys.add(key);
      if (this.threads.has(key)) continue;
      const a = this.seats.get(th.from)!.sheetAt.clone();
      const b = this.seats.get(th.to)!.sheetAt.clone();
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y += 0.42 + 0.08 * this.threads.size;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const geo = this.keep(new THREE.TubeGeometry(curve, 64, 0.006, 6, false));
      const mat = this.keep(new THREE.MeshBasicMaterial({ color: th.response === "concede" ? this.pal.brass : this.pal.rose, transparent: true, opacity: 0.9 }));
      const mesh = new THREE.Mesh(geo, mat);
      const count = geo.index ? geo.index.count : 0;
      const drawn = snap || this.reduced ? count : 0;
      geo.setDrawRange(0, drawn);
      this.threadGroup.add(mesh);
      this.threads.set(key, { key, mesh, count, drawn });
    }
    for (const [k, t] of this.threads) {
      if (!keys.has(k)) {
        this.threadGroup.remove(t.mesh);
        this.threads.delete(k);
      }
    }
  }

  /** The disagreement map on the decision paper: brass ticks for agreements, muted red for disagreements. */
  private syncMarks() {
    this.marks.clear();
    const m = this.state!.map;
    if (!m) return;
    this.dot ??= {
      geo: this.keep(new THREE.CircleGeometry(0.018, 16)),
      agree: this.keep(new THREE.MeshBasicMaterial({ color: this.pal.brassDeep })),
      differ: this.keep(new THREE.MeshBasicMaterial({ color: this.pal.rose })),
    };
    const { geo, agree, differ } = this.dot;
    const all = [...Array(Math.min(m.agreements, 6)).fill(agree), ...Array(Math.min(m.disagreements, 6)).fill(differ)];
    all.forEach((mat, i) => {
      const dot = new THREE.Mesh(geo, mat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(0.2 - (i % 6) * 0.075, 0, -0.26 + Math.floor(i / 6) * 0.075);
      this.marks.add(dot);
    });
  }

  dragBy(dx: number) {
    this.orbitTarget = THREE.MathUtils.clamp(this.orbitTarget - dx * 0.004, -0.5, 0.5);
    this.settled = false;
  }

  pick(ray: THREE.Raycaster): string | null {
    const objs: THREE.Object3D[] = [];
    for (const r of this.seats.values()) if (r.group.visible) objs.push(...r.pickables);
    objs.push(this.centre);
    const hit = ray.intersectObjects(objs, false)[0];
    if (!hit) return null;
    return hit.object === this.centre ? "centre" : ((hit.object.userData.seat as string) ?? null);
  }

  /** Screen anchor of a seat's name plate (and of the centre), in CSS pixels. */
  anchors(camera: THREE.Camera, w: number, h: number): { key: string; x: number; y: number; behind: boolean }[] {
    const out: { key: string; x: number; y: number; behind: boolean }[] = [];
    const v = new THREE.Vector3();
    const put = (key: string, p: THREE.Vector3) => {
      v.copy(p).applyMatrix4(this.root.matrixWorld).project(camera);
      out.push({ key, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, behind: v.z > 1 });
    };
    for (const r of this.seats.values()) put(r.key, r.anchor);
    put("centre", new THREE.Vector3(0, TABLE_Y - 0.12, TABLE_R + 0.35));
    return out;
  }

  private frame(camera: THREE.PerspectiveCamera, aspect: number, snap = false) {
    // Portrait screens step back and up so the whole table stays in view.
    const portrait = aspect < 1;
    const dist = portrait ? 8.4 + (1 - aspect) * 3 : 6.9;
    const height = portrait ? 5.6 : 3.9;
    camera.fov = portrait ? 44 : 33;
    camera.updateProjectionMatrix();
    this.camGoal.set(Math.sin(this.orbit) * dist, height + this.lift, Math.cos(this.orbit) * dist);
    if (snap) camera.position.copy(this.camGoal);
  }

  update(dt: number, camera: THREE.PerspectiveCamera, aspect: number): boolean {
    this.time += dt;
    const s = this.state;
    let moving = false;
    const rate = this.reduced ? 60 : 4;

    this.orbit = approach(this.orbit, this.orbitTarget, rate, dt);
    this.frame(camera, aspect);
    camera.position.x = approach(camera.position.x, this.camGoal.x, rate, dt);
    camera.position.y = approach(camera.position.y, this.camGoal.y, rate, dt);
    camera.position.z = approach(camera.position.z, this.camGoal.z, rate, dt);
    camera.lookAt(this.look);
    if (camera.position.distanceTo(this.camGoal) > 0.002) moving = true;
    if (!s) return moving;

    for (const seat of s.seats) {
      const r = this.seats.get(seat.role)!;
      const absent = seat.state === "absent";
      const thinking = this.thinking.has(seat.role);
      r.group.visible = !absent || r.presence > 0.01;
      const presence = approach(r.presence, absent ? 0 : 1, rate, dt);
      if (Math.abs(presence - r.presence) > 1e-4) moving = true;
      r.presence = presence;
      r.bust.scale.setScalar((seat.role === "chair" ? 1.08 : 1) * BUST * (0.6 + 0.4 * presence));
      if (r.person) {
        // Absent (light mode): the advisor leaves; the chair stays.
        r.person.root.visible = presence > 0.02;
        r.person.setOpacity(Math.min(1, presence * 1.2));
        const clip = thinking ? "sit_table_thoughtful" : "sit_table_breathe";
        if (clip !== r.clip) {
          r.person.play(clip, r.clip ? 0.8 : 0);
          r.clip = clip;
        }
        // Motion only while a real request runs for this seat, or briefly after a stored change.
        const stir = !this.reduced && (thinking || this.time < this.stirUntil);
        r.person.tick(stir ? dt : 0);
        if (stir) moving = true;
      }
      if (absent && presence < 0.02) r.group.visible = false;

      // Light = attention: thinking breathes (a real request is in flight), done is warm, failed is low and cool.
      let target = seat.state === "done" ? 7 : seat.state === "failed" || seat.state === "redacted" ? 2.2 : 4.6;
      if (seat.role === "chair" && s.centre === "synthesized") target = 8;
      if (thinking) target = this.reduced ? 10 : 8.5 + Math.sin(this.time * 2.4) * 2.5;
      if (this.selected === seat.role) target += 4;
      else if (this.hovered === seat.role) target += 2;
      if (this.selected && this.selected !== seat.role) target *= 0.55;
      r.glow = approach(r.glow, target, thinking && !this.reduced ? 30 : rate, dt);
      if (Math.abs(r.glow - target) > 0.01) moving = true;
      r.light.intensity = r.glow * (absent ? 0 : 1);
      r.light.color.copy(seat.state === "failed" ? this.pal.paper0.clone().lerp(this.pal.rose, 0.4) : this.pal.paper0);
      if (thinking && !this.reduced) moving = true;

      const sheetGoal = seat.state === "done" ? 1 : 0;
      const sheetIn = approach(r.sheetIn, sheetGoal, rate * 0.8, dt);
      if (Math.abs(sheetIn - sheetGoal) > 1e-3) moving = true;
      r.sheetIn = sheetIn;
      const sm = r.sheet.material as THREE.MeshStandardMaterial;
      sm.opacity = sheetIn;
      r.sheet.visible = sheetIn > 0.01;
      r.sheet.position.copy(r.sheetAt).add(new THREE.Vector3(0, (1 - sheetIn) * 0.12, 0));
      (r.mark.material as THREE.MeshBasicMaterial).opacity = seat.state === "failed" ? 0.9 : 0;
    }

    for (const p of this.papers) {
      if (!p.mesh.visible) continue;
      if (p.t < 1) {
        p.t = Math.min(1, p.t + dt / 1.4);
        moving = true;
      }
      const k = easeOut(p.t);
      p.mesh.position.lerpVectors(p.from, p.to, k);
      p.mesh.position.y += Math.sin(k * Math.PI) * 0.35;
    }

    for (const t of this.threads.values()) {
      if (t.drawn < t.count) {
        t.drawn = Math.min(t.count, t.drawn + Math.ceil(t.count * dt * 0.9));
        t.mesh.geometry.setDrawRange(0, t.drawn - (t.drawn % 3));
        moving = true;
      }
      const m = t.mesh.material as THREE.MeshBasicMaterial;
      const [from, to] = t.key.split(">");
      const focus = !this.selected || this.selected === from || this.selected === to;
      m.opacity = focus ? 0.9 : 0.18;
    }

    // Centre: lit only by a valid synthesis; a failure greys the paper and turns it slightly aside.
    const lit = s.centre === "synthesized" || s.centre === "approved" ? 1 : 0;
    const dim = s.centre === "failed" || s.centre === "rejected" || s.centre === "removed" ? 1 : 0;
    this.centreLit = approach(this.centreLit, lit, rate * 0.6, dt);
    this.centreDim = approach(this.centreDim, dim, rate * 0.6, dt);
    this.sealIn = approach(this.sealIn, s.centre === "approved" ? 1 : 0, rate, dt);
    if (Math.abs(this.centreLit - lit) + Math.abs(this.centreDim - dim) + Math.abs(this.sealIn - (s.centre === "approved" ? 1 : 0)) > 1e-3) moving = true;
    this.centreMat.emissiveIntensity = this.centreLit * 0.22;
    this.centreMat.color.copy(this.pal.paper0).lerp(this.pal.graphite, this.centreDim * 0.7);
    this.centre.rotation.z = this.centreDim * 0.12;
    this.centre.visible = s.centre !== "blank";
    this.seal.scale.setScalar(Math.max(0.001, this.sealIn));
    this.lamp.intensity = LAMP_I * (1 + this.centreLit * 0.4 - this.centreDim * 0.25);

    if (!moving) this.settled = true;
    return moving || !this.settled;
  }

  dispose() {
    this.alive = false;
    for (const r of this.seats.values()) r.person?.dispose();
    this.root.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
