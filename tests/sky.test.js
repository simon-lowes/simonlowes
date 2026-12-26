import { describe, it, expect } from "vitest";
import { AnimationClock } from "../src/scripts/sky/clock";
import {
  CAMERA_DRIFT_LIMIT,
  EDDY_COUNT,
  FLOW_TURN,
  FLOW_WRAP_CYCLES,
  PARALLAX_LIMIT,
  SKY_SPEED,
  SURGE_PEAK,
  SURGE_SECONDS,
  SkySurge,
  advanceSkyTime,
  cameraAt,
  ease,
  eddyAt,
  flowCycleAt,
  grainSeedAt,
  parallaxTarget,
  withinReach,
} from "../src/scripts/sky/motion";
import {
  gasSize,
  pixelRatioFor,
  skyLayout,
  textOverreach,
  textureSetFor,
} from "../src/scripts/sky/layout";
import { buildStarField, visibleStars } from "../src/scripts/sky/stars";
import { QualityTier, getAvailableTiers, getQualityPreset } from "../src/scripts/quality";

const TAU = Math.PI * 2;
const TEN_HOURS = 36000;
const both = (t) => ({ drift: t, flow: t });

describe("AnimationClock", () => {
  it("advances monotonically without resetting across pause and resume", () => {
    const clock = new AnimationClock();
    clock.start(1000);

    const frame1 = clock.tick(2000);
    expect(frame1.elapsedSeconds).toBeCloseTo(1.0, 5);
    expect(frame1.frameDeltaSeconds).toBeCloseTo(1.0, 5);

    // Pause for 20 seconds
    clock.pause(2000);
    clock.start(22000);

    // First frame after resume (16ms later) continues from 1.0s, never resets to 0 or jumps +20s
    const frame2 = clock.tick(22016);
    expect(frame2.elapsedSeconds).toBeCloseTo(1.016, 5);
    expect(frame2.frameDeltaSeconds).toBeCloseTo(0.016, 5);
    expect(frame2.frameDeltaSeconds).toBeGreaterThanOrEqual(0);
  });

  it("excludes background tab hidden intervals from elapsed time", () => {
    const clock = new AnimationClock();
    clock.start(0);
    clock.tick(5000);
    expect(clock.getElapsedSeconds()).toBeCloseTo(5.0, 5);

    // Tab hidden for 60 seconds, then resumes via tick
    clock.pause(5000);
    const afterReturn = clock.tick(65050);
    expect(afterReturn.elapsedSeconds).toBeCloseTo(5.0, 5);
    expect(afterReturn.frameDeltaSeconds).toBe(0);

    const next = clock.tick(65100);
    expect(next.elapsedSeconds).toBeCloseTo(5.05, 5);
    expect(next.frameDeltaSeconds).toBeCloseTo(0.05, 5);
  });
});

describe("Sky motion over a long visit", () => {
  const frame = 1 / 60;
  const angleStep = (a, b) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

  it("hands the shader small, wrapped numbers after ten hours", () => {
    for (const t of [0, 1, 3600, TEN_HOURS, TEN_HOURS * 10]) {
      for (let i = 0; i < EDDY_COUNT; i++) {
        expect(Math.abs(eddyAt(i, both(t))[3])).toBeLessThanOrEqual(TAU);
      }
      expect(flowCycleAt(t)).toBeGreaterThanOrEqual(0);
      expect(flowCycleAt(t)).toBeLessThan(FLOW_WRAP_CYCLES);
      expect(grainSeedAt(t)).toBeLessThan(977);
      cameraAt(t).forEach((v, i) =>
        expect(Math.abs(v)).toBeLessThanOrEqual(CAMERA_DRIFT_LIMIT[i] + 1e-9)
      );
    }
  });

  it("moves as smoothly at ten hours as in the first second", () => {
    for (const start of [0, TEN_HOURS]) {
      for (let k = 0; k < 600; k++) {
        const a = start + k * frame;
        const b = a + frame;
        const from = cameraAt(a);
        cameraAt(b).forEach((v, i) => expect(Math.abs(v - from[i])).toBeLessThan(1e-4));
        for (let i = 0; i < EDDY_COUNT; i++) {
          // Fastest eddy: one turn in 16.3 s
          expect(angleStep(eddyAt(i, both(a))[3], eddyAt(i, both(b))[3])).toBeLessThan(0.0066);
        }
      }
    }
  });

  it("restarts the flow clock where every angle made from it has gone full circle", () => {
    const wholeTurns = (radians) => Math.abs(radians / TAU - Math.round(radians / TAU));
    for (const turn of FLOW_TURN) {
      expect(wholeTurns(turn * FLOW_WRAP_CYCLES)).toBeLessThan(1e-9);
      expect(wholeTurns(turn * FLOW_WRAP_CYCLES * 0.7)).toBeLessThan(1e-9); // stream() uses angle * 0.7
    }
    expect(FLOW_TURN[0]).toBeCloseTo(0.7, 2); // the approved clip's rates
    expect(FLOW_TURN[1]).toBeCloseTo(0.35, 2);
  });
});

it("changes the film grain 24 times a real second, whatever the everyday speed", () => {
  const seeds = new Set();
  for (let ms = 1; ms < 1000; ms++) seeds.add(grainSeedAt((ms / 1000) * SKY_SPEED));
  expect(seeds.size).toBe(24);
});

describe("Shift sky surge", () => {
  const run = (surge, seconds, dt, onFrame = () => {}) => {
    let time = both(0);
    for (let t = 0; t < seconds - 1e-9; t += dt) {
      const next = advanceSkyTime(time, dt, surge);
      onFrame((next.drift - time.drift) / dt, t);
      time = next;
    }
    return time;
  };

  it("runs at the everyday speed when nothing was pressed", () => {
    expect(run(new SkySurge(), 5, 1 / 60).drift).toBeCloseTo(5 * SKY_SPEED, 6);
  });

  it("eases up and back down in three seconds with no jump at either end", () => {
    const surge = new SkySurge();
    surge.press();
    const speeds = [];
    run(surge, SURGE_SECONDS + 1, 1 / 60, (speed) => speeds.push(speed));
    expect(speeds[0]).toBeLessThan(SKY_SPEED * 1.1);
    expect(speeds.at(-1)).toBeCloseTo(SKY_SPEED, 6);
    expect(Math.max(...speeds)).toBeCloseTo(SKY_SPEED + SURGE_PEAK.drift, 1);
    speeds.forEach((speed, i) => {
      if (i) expect(Math.abs(speed - speeds[i - 1])).toBeLessThan(SURGE_PEAK.drift * 0.02);
      expect(speed).toBeGreaterThanOrEqual(SKY_SPEED - 1e-9);
    });
    expect(surge.level).toBe(0);
  });

  it("is over at once when cancelled, so a pause does not keep it for later", () => {
    const surge = new SkySurge();
    surge.press();
    surge.advance(1.4);
    expect(surge.level).toBeGreaterThan(0.9);
    surge.cancel();
    expect(surge.level).toBe(0);
    expect(run(surge, 1, 1 / 60).drift).toBeCloseTo(SKY_SPEED, 6);
    surge.press();
    expect(run(surge, 4, 1 / 60).drift).toBeGreaterThan(50); // and can be pressed again
  });

  it("carries the sky equally far at any frame rate", () => {
    const at = (fps) => {
      const surge = new SkySurge();
      surge.press();
      return run(surge, 4, 1 / fps).drift;
    };
    expect(at(10)).toBeCloseTo(at(120), 6);
    expect(at(60)).toBeCloseTo(4 * SKY_SPEED + (SURGE_PEAK.drift * SURGE_SECONDS) / 2, 6);
  });

  it("never passes its peak or jumps however often it is pressed", () => {
    const surge = new SkySurge();
    let last = surge.level;
    for (let i = 0; i < 60 * 20; i++) {
      if (i % 7 === 0) surge.press();
      expect(Math.abs(surge.level - last)).toBeLessThan(1e-9 + 0.02); // a press changes no speed
      last = surge.level;
      surge.advance(1 / 60);
      expect(surge.level).toBeLessThanOrEqual(1);
      expect(Math.abs(surge.level - last)).toBeLessThan(0.02);
      last = surge.level;
    }
    for (let i = 0; i < 60 * SURGE_SECONDS + 1; i++) surge.advance(1 / 60);
    expect(surge.level).toBe(0);
  });
});

describe("Pointer and tilt parallax", () => {
  it("bounds any input, including nonsense", () => {
    for (const v of [-50, -1, 0, 0.3, 1, 50, NaN, Infinity]) {
      const { x, y } = parallaxTarget(v, v);
      expect(Math.abs(x)).toBeLessThanOrEqual(PARALLAX_LIMIT.x);
      expect(Math.abs(y)).toBeLessThanOrEqual(PARALLAX_LIMIT.y);
    }
  });

  it("never takes the camera past where its own drift goes", () => {
    const [limit] = CAMERA_DRIFT_LIMIT;
    for (let drift = -limit; drift <= limit; drift += 0.01) {
      expect(withinReach(drift, 0, limit)).toBe(drift);
      for (const offset of [-0.1, -0.02, 0.02, 0.1]) {
        const x = withinReach(drift, offset, limit);
        expect(Math.abs(x)).toBeLessThanOrEqual(limit + 1e-9);
        expect(Math.sign(x - drift) * Math.sign(offset)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("keeps every sheet's edge out of sight from a small phone to an ultrawide", () => {
    const sheetUv = (box, z, corner, camera) => {
      const hit = corner.map((p, i) => p + (camera[i] - p * camera[2]) / z);
      return hit.map((v, i) => ((v - box[i]) / box[i + 2]) * 0.5 + 0.5);
    };
    const signs = [-1, 1];
    for (const [w, h] of [
      [320, 568],
      [390, 844],
      [568, 320],
      [667, 375],
      [844, 390],
      [768, 1024],
      [1024, 768],
      [1440, 900],
      [1920, 1080],
      [2560, 1080],
      [3440, 1440],
    ]) {
      const aspect = w / h;
      const layout = skyLayout(aspect, w);
      for (const sx of signs)
        for (const sy of signs)
          for (const cx of signs)
            for (const cy of signs)
              for (const cz of signs) {
                // The furthest the camera can be, drift and parallax together
                const camera = [
                  withinReach(cx * 0.15, cx * PARALLAX_LIMIT.x, CAMERA_DRIFT_LIMIT[0]),
                  withinReach(cy * 0.072, cy * PARALLAX_LIMIT.y, CAMERA_DRIFT_LIMIT[1]),
                  cz * CAMERA_DRIFT_LIMIT[2],
                ];
                const corner = [(sx * aspect) / 2, sy / 2];
                const at = `${w}x${h}`;
                // The haze fills the window with room to spare
                sheetUv(layout.veil, 7, corner, camera).forEach((v) => {
                  expect(v, `veil ${at}`).toBeGreaterThan(0.05);
                  expect(v, `veil ${at}`).toBeLessThan(0.95);
                });
                // The gas ends inside the window only on the left (landscape), where it
                // thins into open sky, and in the last sliver at the foot of a phone
                const [gx, gy] = sheetUv(layout.gas, 3, corner, camera);
                expect(gx, `gas ${at}`).toBeLessThan(0.9);
                expect(gy, `gas ${at}`).toBeLessThan(0.9);
                expect(gy, `gas ${at}`).toBeGreaterThan(aspect < 1 ? -0.03 : 0.08);
                if (aspect < 1) expect(gx, `gas ${at}`).toBeGreaterThan(0.05);
                // The ridge's right-hand end stays beyond the window
                const [rx, ry] = sheetUv(layout.ridge, 1.55, corner, camera);
                expect(rx, `ridge ${at}`).toBeLessThan(1.01);
                expect(ry, `ridge ${at}`).toBeGreaterThan(0);
              }
    }
  });

  it("eases by the same amount per second at any frame rate", () => {
    const after = (fps) => {
      let v = 0;
      for (let i = 0; i < fps; i++) v = ease(v, 1, 1 / fps, 3);
      return v;
    };
    expect(after(30)).toBeCloseTo(after(120), 6);
  });
});

describe("Room for the text", () => {
  /** How strongly the headline's limit holds at a point of the window, as in the shaders */
  const heldAt = ({ textArea: [cx, cy, sx, sy], textHold: [hx, hy] }, x, y) => {
    const tx = Math.max(Math.abs(x - cx) - hx, 0) / sx;
    const ty = Math.max(Math.abs(y - cy) - hy, 0) / sy;
    return Math.exp(-tx * tx - ty * ty);
  };

  it("is the approved composition on a desktop", () => {
    for (const [w, h] of [
      [1280, 720],
      [1440, 900],
      [2560, 1080],
    ]) {
      const layout = skyLayout(w / h, w);
      expect(layout.textArea).toEqual([0.33, 0.5, 0.24, 0.37]);
      expect(layout.textHold).toEqual([0, 0]);
      expect(layout.core).toEqual([0.22, 0.09]);
    }
  });

  it("covers the text on a phone held sideways, and moves the bright cavity past it", () => {
    // Left and right end of the homepage text, measured in the page
    for (const [w, h, left, right] of [
      [568, 320, 45, 457],
      [667, 375, 49, 461],
      [844, 390, 102, 514],
      [1024, 768, 137, 546],
    ]) {
      const layout = skyLayout(w / h, w);
      for (const y of [0.25, 0.5, 0.75]) {
        expect(heldAt(layout, left / w, y), `${w}x${h} left`).toBeGreaterThan(0.5);
        expect(heldAt(layout, right / w, y), `${w}x${h} right`).toBeGreaterThan(0.5);
      }
      expect(0.5 + layout.core[0] / (w / h)).toBeGreaterThan(right / w);
    }
  });

  it("changes without a jump as the window is resized", () => {
    for (let w = 400; w < 1600; w++) {
      expect(Math.abs(textOverreach(w) - textOverreach(w + 1))).toBeLessThan(0.002);
    }
    expect(textOverreach(3440)).toBe(0);
  });
});

describe("Drawing size", () => {
  const screens = [
    [390, 844, 3],
    [1440, 900, 1],
    [1440, 900, 2],
    [2560, 1440, 1],
    [3440, 1440, 1],
    [3840, 2160, 1],
    [3840, 2160, 2],
  ];

  it("never draws more than a tier's pixel caps, on any screen", () => {
    for (const tier of getAvailableTiers()) {
      const preset = getQualityPreset(tier);
      for (const [w, h, dpr] of screens) {
        const ratio = pixelRatioFor(w, h, dpr, preset);
        const buffer = [Math.floor(w * ratio), Math.floor(h * ratio)];
        const gas = gasSize(...buffer, preset);
        expect(ratio).toBeLessThanOrEqual(Math.min(dpr, preset.pixelRatioLimit));
        expect(buffer[0] * buffer[1]).toBeLessThanOrEqual(preset.maxScreenPixels);
        expect(gas.width * gas.height).toBeLessThanOrEqual(preset.maxGasPixels);
        expect(gas.width).toBeLessThanOrEqual(buffer[0]);
        expect(gas.width / gas.height).toBeCloseTo(buffer[0] / buffer[1], 1);
      }
    }
  });

  it("draws the gas at full size on an ordinary desktop at HIGH", () => {
    const high = getQualityPreset(QualityTier._HIGH);
    expect(gasSize(1440, 900, high)).toEqual({ width: 1440, height: 900 });
    expect(gasSize(1920, 1080, high)).toEqual({ width: 1920, height: 1080 });
    expect(gasSize(3840, 2160, high).width).toBeLessThan(3840);
  });

  it("asks for the large pictures only when they would show", () => {
    expect(textureSetFor({ width: 1440, height: 900 }, true)).toBe("large");
    expect(textureSetFor({ width: 1280, height: 720 }, true)).toBe("small");
    expect(textureSetFor({ width: 3840, height: 2160 }, false)).toBe("small");
    expect(textureSetFor({ width: 780, height: 1688 }, false)).toBe("small");
  });
});

describe("Star field", () => {
  const core = [0.22, 0.09];

  it("is the same for every visitor", () => {
    expect(buildStarField(1.6, 500, core)).toEqual(buildStarField(1.6, 500, core));
  });

  it("covers the window with finite, mostly faint stars", () => {
    const field = buildStarField(1.6, 2000, core);
    expect(field.positions).toHaveLength(field.count * 3);
    expect(field.colors).toHaveLength(field.count * 4);
    expect(field.params).toHaveLength(field.count * 4);
    for (const array of [field.positions, field.colors, field.params]) {
      expect(array.every(Number.isFinite)).toBe(true);
    }
    const brightness = Array.from({ length: field.count }, (_, i) => field.params[i * 4]);
    expect(brightness.filter((b) => b < 0.2).length / field.count).toBeGreaterThan(0.8);
    expect(Math.max(...brightness)).toBeLessThanOrEqual(60);
  });

  it("shows a lower tier a part of the same stars, always with the young cluster", () => {
    const field = buildStarField(1.6, 10000, core);
    expect(visibleStars(field, 10000, 10000)).toBe(field.count);
    const low = visibleStars(field, 2200, 10000);
    expect(low).toBeGreaterThan(field.always);
    expect(low).toBeLessThan(field.count * 0.25);
  });
});
