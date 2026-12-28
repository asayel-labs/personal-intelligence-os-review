import * as THREE from "three";

/**
 * Colours of the 3D world, read at runtime from the design tokens (app/styles/tokens.css) so the
 * tokens stay the only place raw colours live. Derived tones are mixes of tokens.
 */
export type Palette = {
  ink0: THREE.Color;
  ink2: THREE.Color;
  inkText: THREE.Color;
  paper0: THREE.Color;
  paper1: THREE.Color;
  navy: THREE.Color;
  signal: THREE.Color;
  signalDeep: THREE.Color;
  brass: THREE.Color;
  brassLight: THREE.Color;
  brassDeep: THREE.Color;
  violet: THREE.Color;
  rose: THREE.Color;
  white: THREE.Color;
  /** Pencil: paper pulled towards ink. */
  graphite: THREE.Color;
  /** Blue ink on paper: navy pulled towards signal-deep. */
  inkBlue: THREE.Color;
  /** Lacquered council wood: a lifted ink. */
  lacquer: THREE.Color;
};

export function readPalette(el: HTMLElement = document.documentElement): Palette {
  const cs = getComputedStyle(el);
  const c = (name: string) => {
    const v = cs.getPropertyValue(name).trim();
    return new THREE.Color().setStyle(v || "white");
  };
  const ink0 = c("--ink-0");
  const paper0 = c("--paper-0");
  const navy = c("--navy");
  const signalDeep = c("--signal-deep");
  return {
    ink0,
    ink2: c("--ink-2"),
    inkText: c("--ink-text"),
    paper0,
    paper1: c("--paper-1"),
    navy,
    signal: c("--signal"),
    signalDeep,
    brass: c("--brass"),
    brassLight: c("--brass-light"),
    brassDeep: c("--brass-deep"),
    violet: c("--violet"),
    rose: c("--rose"),
    white: c("--white"),
    graphite: paper0.clone().lerp(ink0, 0.5),
    inkBlue: navy.clone().lerp(signalDeep, 0.45),
    lacquer: c("--ink-2").clone().lerp(navy, 0.25),
  };
}
