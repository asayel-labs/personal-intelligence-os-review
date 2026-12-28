import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * The people of the scenes: rigged, animated humans from the Microsoft Rocketbox Avatar
 * Library (MIT; licence beside the files in public/models/people). Converted to glTF with their own
 * clips; walks are in place, so a scene moves the person. Feet at y = 0, facing +Z, metres.
 * Loading is optional by design: a scene works without its people, and a failed load is silent.
 */
export const PEOPLE = {
  hero: "/models/people/business_female_04.glb",
  strategist: "/models/people/business_male_02.glb",
  creative: "/models/people/female_adult_09.glb",
  critic: "/models/people/business_female_02.glb",
  technical: "/models/people/male_adult_03.glb",
  chair: "/models/people/male_adult_19.glb",
} as const;

export type Person = {
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  play(clip: string, fade?: number): void;
  /** Advance the animation; returns false when the person is frozen. */
  tick(dt: number): void;
  /** 0..1: fade the whole figure (materials are per-person, so this touches no one else). */
  setOpacity(a: number): void;
  dispose(): void;
};

const loader = typeof window !== "undefined" ? new GLTFLoader() : null;

export async function loadPerson(url: string): Promise<Person> {
  if (!loader) throw new Error("no loader");
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  const materials: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isMesh) return;
    m.frustumCulled = false; // skinned bounds follow the bind pose, not the walk
    m.castShadow = true; // only a scene's one shadow light uses it
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const s = mat as THREE.MeshStandardMaterial;
      s.roughness = Math.max(s.roughness ?? 1, 0.72); // matte, editorial: no plastic sheen
      s.metalness = 0;
      s.userData.baseOpacity = s.opacity;
      s.userData.baseTransparent = s.transparent;
      materials.push(s);
    }
  });
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));
  let current: THREE.AnimationAction | null = null;
  return {
    root,
    mixer,
    play(clip, fade = 0.4) {
      const next = actions.get(clip);
      if (!next || next === current) return;
      next.reset().setEffectiveWeight(1).play();
      if (current && fade > 0) current.crossFadeTo(next, fade, false);
      else current?.stop();
      current = next;
    },
    tick(dt) {
      mixer.update(dt);
    },
    setOpacity(a) {
      for (const s of materials) {
        s.opacity = (s.userData.baseOpacity as number) * a;
        s.transparent = a < 1 || (s.userData.baseTransparent as boolean);
        s.depthWrite = a >= 1;
      }
    },
    dispose() {
      mixer.stopAllAction();
      root.removeFromParent();
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
          mat.dispose();
        }
      });
    },
  };
}

/** A soft contact shadow: one transparent disc, no shadow maps. */
export function contactShadow(radius = 0.42, opacity = 0.45): THREE.Mesh {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(0,0,0,1)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, depthWrite: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.005;
  mesh.renderOrder = 1;
  return mesh;
}
