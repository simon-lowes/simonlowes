/**
 * How the sky moves. Everything here is plain arithmetic on the sky's own time, so
 * it can be tested without a GPU.
 *
 * All motion is a sum of slow cycles with unrelated periods: it never repeats in a
 * way anyone could notice, never drifts off the picture, and because each phase is
 * wrapped here in double precision it is as smooth after ten hours as at the start.
 */

import { seededRandom } from "./random";

const TAU = Math.PI * 2;

/** Everyday speed: sky seconds per real second. Simon chose 3 over the first clip's 1. */
export const SKY_SPEED = 3;

/** Where the sky's cycles have got to, in seconds of sky time. */
export interface SkyTime {
  /** Camera and the large folds of gas */
  drift: number;
  /** Small eddies and the streaming. Equal to drift until a surge pulls them apart. */
  flow: number;
}

// ---- Warp eddies ---------------------------------------------------------------

/** Wavelength and displacement in picture heights, period in seconds. */
const EDDIES = [
  [1.45, 0.019, 89.7],
  [1.05, 0.014, 77.3],
  [0.62, 0.01, 61.9],
  [0.47, 0.0074, 47.3],
  [0.27, 0.0033, 31.1],
  [0.205, 0.0024, 26.7],
  [0.118, 0.0012, 19.1],
  [0.083, 0.0008, 16.3],
] as const;

/** The first few eddies are the large folds; they follow the camera's clock. */
const LARGE_EDDIES = 4;

export const EDDY_COUNT = EDDIES.length;

interface Eddy {
  waveX: number;
  waveY: number;
  amplitude: number;
  rate: number;
  phase: number;
}

const eddies: readonly Eddy[] = (() => {
  const random = seededRandom(77);
  return EDDIES.map(([wavelength, amplitude, period], i) => {
    const angle = i * 2.39996 + random() * 0.6; // golden angle: directions never line up
    const wave = TAU / wavelength;
    return {
      waveX: Math.cos(angle) * wave,
      waveY: Math.sin(angle) * wave,
      amplitude,
      rate: ((i % 2 ? -1 : 1) * TAU) / period,
      phase: random() * TAU,
    };
  });
})();

/** One warp eddy for the shader: wave vector, amplitude, phase within ±2π. */
export function eddyAt(index: number, time: SkyTime): [number, number, number, number] {
  const eddy = eddies[index]!;
  const t = index < LARGE_EDDIES ? time.drift : time.flow;
  return [eddy.waveX, eddy.waveY, eddy.amplitude, (eddy.phase + eddy.rate * t) % TAU];
}

// ---- Camera --------------------------------------------------------------------

function sway(t: number, period: number, phase: number): number {
  return Math.sin(TAU * ((t / period + phase) % 1));
}

/** Furthest the camera's own drift takes it from home: x, y, z, roll. */
export const CAMERA_DRIFT_LIMIT = [0.15, 0.072, 0.1, 0.01] as const;

/** Slow camera drift: x, y, z, roll. */
export function cameraAt(t: number): [number, number, number, number] {
  return [
    0.105 * sway(t, 173.3, 0.02) + 0.045 * sway(t, 97.1, 0.31),
    0.05 * sway(t, 141.7, 0.13) + 0.022 * sway(t, 83.3, 0.47),
    0.1 * sway(t, 211.9, 0.05),
    0.01 * sway(t, 263.1, 0.4),
  ];
}

// ---- Streaming -----------------------------------------------------------------

/** Seconds of sky time in one cycle of the two-phase flow. */
const FLOW_CYCLE_SECONDS = 10;

/**
 * The flow clock starts again after this many cycles (an hour and a half of sky time). The
 * turns per cycle below are chosen so every angle the shader derives from the clock
 * has then gone round a whole number of times, and the restart cannot be seen.
 */
export const FLOW_WRAP_CYCLES = 539;

/** Radians the flow pattern turns each cycle, for the gas and for the ridge. */
export const FLOW_TURN = [(TAU * 60) / FLOW_WRAP_CYCLES, (TAU * 30) / FLOW_WRAP_CYCLES] as const;

export function flowCycleAt(t: number): number {
  return (t / FLOW_CYCLE_SECONDS) % FLOW_WRAP_CYCLES;
}

/** Changes 24 times a real second at the everyday speed, like fresh grain on each film frame. */
export function grainSeedAt(t: number): number {
  return Math.floor((t / SKY_SPEED) * 24) % 977;
}

// ---- Shift sky: the surge ------------------------------------------------------

export const SURGE_SECONDS = 3;

/** Extra sky time per second at the height of a surge. */
export const SURGE_PEAK = { drift: 56, flow: 9 } as const;

/**
 * "Shift sky" speeds the sky's clock up and back down along a smooth hump over three
 * seconds, so the gas streams and the view glides on to a new place without a jump at
 * either end. Pressing again on the way down turns the hump round at the speed it has
 * reached; on the way up it changes nothing. So presses extend the surge but can never
 * push it past its peak.
 */
export class SkySurge {
  /** Seconds into the hump, or null when the sky runs at its everyday speed. */
  private at: number | null = null;

  press(): void {
    if (this.at === null) this.at = 0;
    else this.at = Math.min(this.at, SURGE_SECONDS - this.at);
  }

  /** Back to the everyday speed at once. For a sky that is standing still anyway. */
  cancel(): void {
    this.at = null;
  }

  /** Height of the hump now, 0 to 1. */
  get level(): number {
    return this.at === null ? 0 : Math.sin((Math.PI * this.at) / SURGE_SECONDS) ** 2;
  }

  /** Moves on by dt real seconds and returns the area under the hump covered meanwhile. */
  advance(dt: number): number {
    if (this.at === null) return 0;
    const from = this.at;
    const to = Math.min(SURGE_SECONDS, from + dt);
    this.at = to >= SURGE_SECONDS ? null : to;
    return humpArea(to) - humpArea(from);
  }
}

/** Integral of sin²(π s / SURGE_SECONDS) from 0 to s: exact, so frame rate does not matter. */
function humpArea(s: number): number {
  return s / 2 - (SURGE_SECONDS / (4 * Math.PI)) * Math.sin((TAU * s) / SURGE_SECONDS);
}

/** Sky time after dt more real seconds. */
export function advanceSkyTime(time: SkyTime, dt: number, surge: SkySurge): SkyTime {
  const extra = surge.advance(dt);
  return {
    drift: time.drift + dt * SKY_SPEED + extra * SURGE_PEAK.drift,
    flow: time.flow + dt * SKY_SPEED + extra * SURGE_PEAK.flow,
  };
}

// ---- Pointer and tilt parallax ---------------------------------------------------

/** What a full pointer or tilt movement asks of the camera. */
export const PARALLAX_LIMIT = { x: 0.1, y: 0.05 } as const;

/** Camera offset for a pointer or tilt position; anything outside ±1 counts as ±1. */
export function parallaxTarget(x: number, y: number): { x: number; y: number } {
  const clamp = (v: number): number => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
  return { x: clamp(x) * PARALLAX_LIMIT.x, y: -clamp(y) * PARALLAX_LIMIT.y };
}

/**
 * Where the camera goes when it has drifted to `drift` and input asks for `offset`
 * more. The pictures only reach as far as the drift itself goes (`limit`), so the
 * offset eases off in the direction where little room is left and never passes it.
 */
export function withinReach(drift: number, offset: number, limit: number): number {
  const room = Math.max(0, offset >= 0 ? limit - drift : limit + drift);
  const size = Math.abs(offset);
  return size === 0 ? drift : drift + (offset * room) / (room + size);
}

/** Moves a value towards its target by the same amount per second at any frame rate. */
export function ease(current: number, target: number, dt: number, perSecond: number): number {
  return current + (target - current) * (1 - Math.exp(-dt * perSecond));
}
