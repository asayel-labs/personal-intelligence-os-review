import { PEER_LABELS, type AdvisorRole, type PeerLabel } from "./protocol.ts";

/**
 * Seeded, deterministic shuffle (cyrb53 seed → mulberry32 PRNG → Fisher–Yates).
 * Deterministic so a resumed or re-inspected session shows the same order the model saw;
 * seeded per reviewer so each reviewer sees its peers in a different order.
 */
export function hashSeed(seed: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0) ^ (h1 >>> 0);
}

export function rng(seed: string): () => number {
  let a = hashSeed(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const next = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export type Peer<T> = { advisor: AdvisorRole; turnId: string; content: T };
export type AnonymousPeer<T> = { label: PeerLabel; turnId: string; content: T };

/**
 * The three peers a reviewer reads in step 3: never itself, shuffled with a per-session,
 * per-reviewer seed, and relabelled A/B/C. The advisor role is dropped from what is returned,
 * so prompt builders cannot leak it; `turnId` stays for the stored, inspectable input record.
 */
export function anonymizePeers<T>(reviewer: AdvisorRole, peers: Peer<T>[], seed: string): AnonymousPeer<T>[] {
  const others = peers.filter((p) => p.advisor !== reviewer);
  if (others.length !== PEER_LABELS.length) throw new Error("cross-review needs exactly three peer assessments");
  return seededShuffle(others, `${seed}:${reviewer}`).map((p, i) => ({ label: PEER_LABELS[i], turnId: p.turnId, content: p.content }));
}
