/**
 * The star field: a seeded catalogue built once per window shape. Brightness follows
 * real star counts (many faint, few bright), colours follow black-body temperatures,
 * and density is uneven as in a real field. None of these stars are photographic.
 */

import { seededRandom } from "./random";

const TAU = Math.PI * 2;

/** One telescope, one roll angle: every diffraction spike is parallel. */
const SPIKE_ANGLE = 0.66;
const STAR = 0;
const GALAXY = 1;
const CLUSTER_STARS = 70;

export interface StarField {
  /** x, y, z */
  positions: Float32Array;
  /** linear rgb, opacity */
  colors: Float32Array;
  /** brightness, spike brightness, kind, angle */
  params: Float32Array;
  /** Number of points in the arrays */
  count: number;
  /** The first points, always shown: the young cluster by the bright cavity */
  always: number;
}

/** Black-body colour (Kelvin to linear rgb, max 1), pulled a little to white as a sensor sees it. */
function blackbody(kelvin: number): [number, number, number] {
  const x = kelvin / 100;
  const r = x <= 66 ? 255 : 329.7 * Math.pow(x - 60, -0.1332);
  const g = x <= 66 ? 99.47 * Math.log(x) - 161.12 : 288.12 * Math.pow(x - 60, -0.0755);
  const b = x >= 66 ? 255 : x <= 19 ? 0 : 138.52 * Math.log(x - 10) - 305.04;
  const channel = (v: number): number =>
    Math.pow(Math.min(1, Math.max(0, v / 255)), 2.2) * 0.78 + 0.22;
  return [channel(r), channel(g), channel(b)];
}

/** Uneven density: 0 in the voids, 1 in the clumps. */
function clump(x: number, y: number): number {
  const v =
    Math.sin(x * 4.1 + 1.7 * Math.sin(y * 3.3 + 1)) *
      Math.sin(y * 5.2 + 1.4 * Math.sin(x * 4.7)) *
      0.5 +
    0.5;
  return v * v * (3 - 2 * v);
}

/**
 * @param budget Stars in a full-width field; narrow windows get proportionally fewer.
 * @param core Where the bright cavity sits, in screen heights from the centre.
 */
export function buildStarField(
  aspect: number,
  budget: number,
  core: readonly [number, number]
): StarField {
  const random = seededRandom(20251);
  const gauss = (): number => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());
  const spanX = (aspect * 0.5 + 0.05) * 1.12;
  const spanY = 0.5 * 1.18;
  const starCount = Math.round(budget * Math.min(1, Math.max(0.4, aspect / 1.6)));

  type Point = [number[], number[], number[]];
  const point = (
    x: number,
    y: number,
    z: number,
    kelvin: number,
    brightness: number,
    spikes: number,
    kind: number,
    angle: number
  ): Point => [
    [x * z, y * z, z],
    [...blackbody(kelvin), 1],
    [brightness, spikes, kind, angle],
  ];

  const field: Point[] = [];
  for (let i = 0; i < starCount; i++) {
    const u = (i + 0.5) / starCount;
    const brightness = Math.min(60, 0.021 * Math.pow(1 - u * 0.99992, -1 / 1.08));
    const hot = random() < 0.16 + 0.25 * Math.min(1, brightness / 8);
    const kelvin = hot ? 7500 + random() * random() * 13000 : 3300 + random() * 2900;
    let x: number;
    let y: number;
    let tries = 0;
    do {
      x = (random() * 2 - 1) * spanX;
      y = (random() * 2 - 1) * spanY;
    } while (tries++ < 4 && random() > 0.14 + 0.86 * clump(x, y));
    // A few stand in front of the gas, some inside it, most far behind
    const where = random();
    const z =
      where < 0.012 && brightness < 1.5
        ? 1.2 + random() * 0.25
        : where < 0.22
          ? 2.5 + random() * 1.0
          : 4.6 + random() * 9;
    const spikes =
      brightness > 9 ? Math.min(1, Math.pow((brightness - 9) / 51, 0.7) * 0.9 + 0.1) : 0;
    field.push(point(x, y, z, kelvin, brightness, spikes, STAR, SPIKE_ANGLE));
  }

  const cluster: Point[] = [];
  for (let i = 0; i < CLUSTER_STARS; i++) {
    const x = core[0] - 0.05 + gauss() * 0.075;
    const y = core[1] - 0.02 + gauss() * 0.075 * 0.8;
    const z = 3.6 + random() * 0.8;
    const kelvin = 9000 + random() * 14000;
    const brightness = 0.12 * Math.pow(1 - random() * 0.985, -1);
    cluster.push(point(x, y, z, kelvin, brightness, 0, STAR, SPIKE_ANGLE));
  }

  for (let i = 0; i < Math.round(starCount / 110); i++) {
    const x = (random() * 2 - 1) * spanX;
    const y = (random() * 2 - 1) * spanY;
    const kelvin = 3600 + random() * 2600;
    const brightness = 0.03 + 0.09 * random() * random();
    field.push(point(x, y, 14, kelvin, brightness, 0, GALAXY, random() * Math.PI));
  }

  // Shuffled, so any leading part is a fair sample: a lower tier shows fewer stars of
  // every brightness, and changing tier only adds or removes some, never moves them.
  const order = seededRandom(4099);
  for (let i = field.length - 1; i > 0; i--) {
    const j = Math.floor(order() * (i + 1));
    [field[i], field[j]] = [field[j]!, field[i]!];
  }

  const all = [...cluster, ...field];
  return {
    positions: new Float32Array(all.flatMap((p) => p[0])),
    colors: new Float32Array(all.flatMap((p) => p[1])),
    params: new Float32Array(all.flatMap((p) => p[2])),
    count: all.length,
    always: cluster.length,
  };
}

/** How many of the field's points a tier shows. */
export function visibleStars(field: StarField, tierStars: number, budget: number): number {
  const share = Math.min(1, tierStars / budget);
  return field.always + Math.round((field.count - field.always) * share);
}
