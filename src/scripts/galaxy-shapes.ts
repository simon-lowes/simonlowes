/**
 * Particle formations for the hero galaxy: where each particle sits in the
 * loose "cloud" state and in the "spiral" state. The vertex shader blends
 * between the two, so these run once at start-up and never per frame.
 *
 * Pure maths, no Three.js, so it is unit-tested in Node.
 */

export interface SpiralOptions {
  /** Outer radius of the disc in world units. */
  radius: number;
  /** Number of arms. */
  arms: number;
  /** How many times each arm wraps around the core. */
  windings: number;
  /** Disc thickness as a fraction of the radius. */
  thickness: number;
  /** Fraction of particles that form the central bulge. */
  bulgeFraction: number;
}

export interface Formation {
  /** xyz per particle. */
  positions: Float32Array;
  /** 0..1 per particle: how far from the core (0 = core), used for colour and size. */
  radial: Float32Array;
}

/** Small deterministic PRNG (mulberry32) so formations are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximately normal-distributed value (mean 0, sd 1). */
function gaussian(rng: () => number): number {
  // Box-Muller
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export const DEFAULT_SPIRAL: SpiralOptions = {
  radius: 320,
  arms: 3,
  windings: 1.0,
  thickness: 0.08,
  bulgeFraction: 0.18,
};

/**
 * A spiral galaxy seen face-on: a dense bulge, arms that wind outwards with a
 * little scatter, thinner and sparser towards the rim.
 */
export function spiralFormation(
  count: number,
  options: SpiralOptions = DEFAULT_SPIRAL,
  rng: () => number = seededRandom(7)
): Formation {
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);
  const { radius, arms, windings, thickness, bulgeFraction } = options;
  const bulgeCount = Math.floor(count * bulgeFraction);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    let x: number;
    let y: number;
    let z: number;
    let t: number;

    if (i < bulgeCount) {
      // Bulge: gaussian ball, slightly flattened
      const r = Math.abs(gaussian(rng)) * radius * 0.12;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      x = r * Math.sin(phi) * Math.cos(theta);
      y = r * Math.sin(phi) * Math.sin(theta);
      z = r * Math.cos(phi) * 0.6;
      t = Math.min(r / radius, 1);
    } else {
      // Arms: radius biased towards the middle of the disc
      t = Math.pow(rng(), 0.65);
      const arm = i % arms;
      const armAngle = (arm / arms) * Math.PI * 2;
      const angle = armAngle + t * windings * Math.PI * 2;
      // Scatter grows with radius so arms fray at the rim
      const scatter = gaussian(rng) * (0.03 + t * 0.11) * radius;
      const r = t * radius;
      x = Math.cos(angle) * r + Math.cos(angle + Math.PI / 2) * scatter;
      y = Math.sin(angle) * r + Math.sin(angle + Math.PI / 2) * scatter;
      z = gaussian(rng) * thickness * radius * (1 - t * 0.6);
    }

    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;
    radial[i] = t;
  }

  return { positions, radial };
}

/**
 * The dispersed state: a loose gaussian cloud with a denser heart, wider than
 * the galaxy so the morph reads as stars being drawn in.
 */
export function cloudFormation(
  count: number,
  radius: number = DEFAULT_SPIRAL.radius * 1.35,
  rng: () => number = seededRandom(11)
): Formation {
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    // Two populations: a compact core and a wide halo
    const core = rng() < 0.3;
    const spread = core ? 0.18 : 0.55;
    const x = gaussian(rng) * spread * radius;
    const y = gaussian(rng) * spread * radius * 0.75;
    const z = gaussian(rng) * spread * radius * 0.5;
    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;
    radial[i] = Math.min(Math.hypot(x, y, z) / radius, 1);
  }

  return { positions, radial };
}

export type GalaxyFormationId = "spiral" | "ring" | "helix" | "pulsar" | "cloud";

export const FORMATION_LABELS: Record<GalaxyFormationId, string> = {
  spiral: "Spiral Arm",
  ring: "Ring Nebula",
  helix: "Tidal Helix",
  pulsar: "Pulsar Vortex",
  cloud: "Star Cloud",
};

/**
 * Hoag's Object / Ring Nebula: a blazing golden-cyan circular ring suspended
 * around a compact luminous core, with delicate gossamer outer wisps.
 */
export function ringFormation(
  count: number,
  radius: number = DEFAULT_SPIRAL.radius,
  rng: () => number = seededRandom(19)
): Formation {
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);
  const coreCount = Math.floor(count * 0.14);
  const innerRingCount = Math.floor(count * 0.68);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    let x: number;
    let y: number;
    let z: number;
    let t: number;

    if (i < coreCount) {
      const r = Math.abs(gaussian(rng)) * radius * 0.085;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      x = r * Math.sin(phi) * Math.cos(theta);
      y = r * Math.sin(phi) * Math.sin(theta);
      z = r * Math.cos(phi) * 0.7;
      t = Math.min(r / radius, 1);
    } else if (i < coreCount + innerRingCount) {
      const theta = rng() * Math.PI * 2;
      // Primary luminous torus around 0.72 * radius with subtle organic ripple
      const ripple = Math.sin(theta * 3) * 0.03 + Math.cos(theta * 5) * 0.018;
      const r = radius * (0.72 + ripple) + gaussian(rng) * radius * 0.065;
      x = Math.cos(theta) * r;
      y = Math.sin(theta) * r;
      z = gaussian(rng) * radius * 0.06 + Math.sin(theta * 2) * radius * 0.08;
      t = Math.min(Math.max(Math.abs(r) / radius, 0.25), 1);
    } else {
      // Secondary faint halo & delicate equatorial filaments
      const theta = rng() * Math.PI * 2;
      const r = radius * (0.45 + rng() * 0.68);
      x = Math.cos(theta) * r;
      y = Math.sin(theta) * r;
      z = gaussian(rng) * radius * 0.14;
      t = Math.min(r / (radius * 1.15), 1);
    }

    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;
    radial[i] = t;
  }

  return { positions, radial };
}

/**
 * Tidal Double Helix: two intertwined galactic star streams spiraling in 3D
 * orbital resonance, bridged by harmonic cross-filaments.
 */
export function helixFormation(
  count: number,
  radius: number = DEFAULT_SPIRAL.radius,
  rng: () => number = seededRandom(31)
): Formation {
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);
  const strandCount = Math.floor(count * 0.84);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    let x: number;
    let y: number;
    let z: number;
    let t: number;

    if (i < strandCount) {
      const u = rng(); // 0..1 along the helix axis
      const s = u * 2 - 1; // -1..1
      const strand = i % 2 === 0 ? 0 : Math.PI;
      const turns = 2.15;
      const angle = s * turns * Math.PI + strand;
      // Taper radius softly toward both ends like a galactic tidal bridge
      const envelope = 0.28 + 0.52 * (1 - s * s * 0.75);
      const helixR = radius * envelope;
      const scatter = radius * (0.045 + Math.abs(s) * 0.05);

      x = s * radius * 0.92 + gaussian(rng) * scatter * 0.7;
      y = Math.cos(angle) * helixR + gaussian(rng) * scatter;
      z = Math.sin(angle) * helixR * 0.78 + gaussian(rng) * scatter;
      t = Math.min(Math.abs(s) * 0.85 + 0.12, 1);
    } else {
      // Luminous harmonic bridges connecting the two strands
      const u = rng();
      const s = u * 2 - 1;
      const turns = 2.15;
      const angle = s * turns * Math.PI;
      const envelope = 0.28 + 0.52 * (1 - s * s * 0.75);
      const helixR = radius * envelope;
      const lerpFactor = rng() * 2 - 1;

      x = s * radius * 0.92 + gaussian(rng) * radius * 0.03;
      y = Math.cos(angle) * helixR * lerpFactor + gaussian(rng) * radius * 0.035;
      z = Math.sin(angle) * helixR * 0.78 * lerpFactor + gaussian(rng) * radius * 0.035;
      t = Math.min(Math.abs(lerpFactor) * 0.65, 1);
    }

    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;
    radial[i] = t;
  }

  return { positions, radial };
}

/**
 * Pulsar Accretion Vortex: a tightly wound relativistic equatorial disc
 * pierced by twin collimated polar plasma jets streaming into deep space.
 */
export function pulsarFormation(
  count: number,
  radius: number = DEFAULT_SPIRAL.radius,
  rng: () => number = seededRandom(43)
): Formation {
  const positions = new Float32Array(count * 3);
  const radial = new Float32Array(count);
  const coreCount = Math.floor(count * 0.14);
  const jetCount = Math.floor(count * 0.28);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    let x: number;
    let y: number;
    let z: number;
    let t: number;

    if (i < coreCount) {
      // Blazing neutron core
      const r = Math.abs(gaussian(rng)) * radius * 0.08;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      x = r * Math.sin(phi) * Math.cos(theta);
      y = r * Math.sin(phi) * Math.sin(theta);
      z = r * Math.cos(phi);
      t = Math.min(r / (radius * 0.4), 0.25);
    } else if (i < coreCount + jetCount) {
      // Twin polar jets tilted slightly on a diagonal axis
      const dir = i % 2 === 0 ? 1 : -1;
      const dist = Math.pow(rng(), 0.72) * radius * 1.12;
      const coneSpread = (0.018 + (dist / radius) * 0.09) * radius;
      const theta = rng() * Math.PI * 2;
      const radialOffset = Math.abs(gaussian(rng)) * coneSpread;

      // Local jet along Y, tilted 22 deg in XY for dramatic silhouette
      const lx = Math.cos(theta) * radialOffset;
      const ly = dir * dist;
      const lz = Math.sin(theta) * radialOffset;
      const tilt = 0.38;
      x = lx * Math.cos(tilt) - ly * Math.sin(tilt);
      y = lx * Math.sin(tilt) + ly * Math.cos(tilt);
      z = lz;
      t = Math.min(dist / (radius * 1.15), 1);
    } else {
      // Relativistic accretion disc perpendicular to the tilted jet axis
      const dist = Math.pow(rng(), 0.78) * radius * 0.88 + radius * 0.1;
      const angle = rng() * Math.PI * 2 + dist * 0.012;
      const lx = Math.cos(angle) * dist;
      const ly = gaussian(rng) * radius * 0.032;
      const lz = Math.sin(angle) * dist;
      const tilt = 0.38;
      x = lx * Math.cos(tilt) - ly * Math.sin(tilt);
      y = lx * Math.sin(tilt) + ly * Math.cos(tilt);
      z = lz;
      t = Math.min(dist / radius, 1);
    }

    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;
    radial[i] = t;
  }

  return { positions, radial };
}
