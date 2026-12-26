import { describe, it, expect } from "vitest";
import {
  QualityTier,
  QualityManager,
  MOBILE_MAX_TIER,
  classifyGPU,
  detectMobile,
  getAvailableTiers,
  getQualityPreset,
} from "../src/scripts/quality";

describe("Quality presets", () => {
  it("map the tiers to the sky's low, mid, high and high", () => {
    const of = (tier) => getQualityPreset(tier);
    expect(of(QualityTier._LOW)).toMatchObject({ gasScale: 0.5, warpModes: 4, starCount: 2200 });
    expect(of(QualityTier._LOW).flowEnabled).toBe(false);
    expect(of(QualityTier._MEDIUM)).toMatchObject({ gasScale: 0.7, warpModes: 6, starCount: 5000 });
    expect(of(QualityTier._HIGH)).toMatchObject({ gasScale: 1, warpModes: 8, starCount: 10000 });
    // ULTRA is the same picture with a larger allowance for big displays
    const { maxGasPixels: highCap, ...high } = of(QualityTier._HIGH);
    const { maxGasPixels: ultraCap, ...ultra } = of(QualityTier._ULTRA);
    expect(ultra).toEqual(high);
    expect(ultraCap).toBeGreaterThan(highCap);
  });

  it("never cost more on a lower tier", () => {
    const presets = getAvailableTiers().map(getQualityPreset);
    for (let i = 1; i < presets.length; i++) {
      for (const [key, value] of Object.entries(presets[i])) {
        expect(Number(value), key).toBeGreaterThanOrEqual(Number(presets[i - 1][key]));
      }
    }
  });

  it("keep the large pictures off phones", () => {
    expect(getQualityPreset(MOBILE_MAX_TIER).largeTextures).toBe(false);
  });
});

describe("GPU classification", () => {
  it("recognises recent desktop GPUs as ULTRA", () => {
    expect(classifyGPU("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)")).toBe(
      QualityTier._ULTRA
    );
    expect(classifyGPU("AMD Radeon RX 7800 XT")).toBe(QualityTier._ULTRA);
  });

  it("recognises Apple Silicon as HIGH", () => {
    expect(classifyGPU("Apple M2")).toBe(QualityTier._HIGH);
  });

  it("does not treat the ANGLE translation layer itself as a weak GPU", () => {
    // ANGLE wraps every GPU on Windows Chrome; only the GPU name should count
    expect(classifyGPU("ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)")).toBe(
      QualityTier._MEDIUM
    );
    expect(classifyGPU("ANGLE (Unknown Vendor, Unknown GPU)")).toBeNull();
  });

  it("returns null for unknown or missing strings", () => {
    expect(classifyGPU(null)).toBeNull();
    expect(classifyGPU("Mystery Graphics 9000")).toBeNull();
  });
});

describe("Phone detection", () => {
  it("flags phones and tablets", () => {
    expect(
      detectMobile("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15")
    ).toBe(true);
    expect(detectMobile("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36")).toBe(
      true
    );
  });

  it("leaves desktops alone", () => {
    expect(detectMobile("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15")).toBe(
      false
    );
    expect(detectMobile("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0")).toBe(false);
  });
});

describe("QualityManager probe", () => {
  // Without a WebGL context there is no GPU string, so the manager falls back
  // to heuristics: jsdom reports no deviceMemory and a desktop user agent.
  it("starts unknown desktops at HIGH and lets them reach ULTRA", () => {
    const manager = new QualityManager(null);
    expect(manager.getDetectedTier()).toBe(QualityTier._HIGH);
    expect(manager.getMaxTier()).toBe(QualityTier._ULTRA);
  });

  it("drops a tier when frames run slow and never bounces back to it", () => {
    const manager = new QualityManager(null);
    const changes = [];
    manager.onConfigChange((config) => changes.push(config.targetFps));

    // Two 60-frame windows at 20 fps (HIGH targets 60), after the settling frames
    let t = 0;
    for (let i = 0; i < 132; i++) {
      manager.recordFrame(t);
      t += 50;
    }
    expect(manager.getTier()).toBe(QualityTier._MEDIUM);
    expect(changes).toHaveLength(1);

    // Now hold MEDIUM's 30 fps target comfortably for a long time
    for (let i = 0; i < 60 * 12; i++) {
      manager.recordFrame(t);
      t += 1000 / 30;
    }
    // The ceiling was lowered to MEDIUM, so no upgrade back to HIGH
    expect(manager.getTier()).toBe(QualityTier._MEDIUM);
    expect(changes).toHaveLength(1);
  });

  it("climbs a tier after sustained headroom", () => {
    const manager = new QualityManager(null);
    manager.setTier(QualityTier._MEDIUM);
    manager.resetToAuto(); // clears the override but keeps probing enabled
    expect(manager.getTier()).toBe(QualityTier._HIGH);

    // HIGH holding its 60 fps target for a few windows -> ULTRA
    let t = 0;
    for (let i = 0; i < 60 * 5; i++) {
      manager.recordFrame(t);
      t += 1000 / 60;
    }
    expect(manager.getTier()).toBe(QualityTier._ULTRA);

    // And stays there: nothing above ULTRA
    for (let i = 0; i < 60 * 5; i++) {
      manager.recordFrame(t);
      t += 1000 / 60;
    }
    expect(manager.getTier()).toBe(QualityTier._ULTRA);
  });

  const play = (manager, from, frames, ms) => {
    let t = from;
    for (let i = 0; i < frames; i++) manager.recordFrame((t += ms));
    return t;
  };

  it("is not fooled by slow first frames, a hidden tab or a pause", () => {
    const manager = new QualityManager(null);
    let t = play(manager, 0, 8, 300); // uploads and compiles
    t = play(manager, t, 50, 1000 / 60);
    t += 90_000; // tab hidden, no restart reported
    t = play(manager, t, 50, 1000 / 60);
    manager.restartProbe(); // resumed from pause
    t = play(manager, t + 600, 9, 250);
    play(manager, t, 100, 1000 / 60);
    expect(manager.getTier()).toBe(QualityTier._HIGH);
  });

  // A drop lasts for the rest of the visit, so what a page does now and then must not cause one
  it.each([
    ["a 300 ms gap", [300]],
    ["a 500 ms gap", [500]],
    ["a 900 ms gap", [900]],
    ["two hitches in one second", [150, ...Array(20).fill(1000 / 60), 150]],
    ["the frames after an in-site navigation", [183, 133, 100, 50, 50]],
    ["a second of a busy page", Array(20).fill(50)],
  ])("keeps the tier through %s", (_, gaps) => {
    // Wherever in the probe's window it falls
    for (let before = 12; before < 80; before += 7) {
      const manager = new QualityManager(null);
      let t = play(manager, 0, before, 1000 / 60);
      for (const gap of gaps) manager.recordFrame((t += gap));
      play(manager, t, 600, 1000 / 60);
      expect(manager.getTier()).toBe(QualityTier._ULTRA); // and it still climbs
    }
  });

  it("drops a tier that misses every other frame, steady though the rest are", () => {
    const manager = new QualityManager(null);
    let t = 0;
    for (let i = 0; i < 160; i++) manager.recordFrame((t += i % 2 ? 1000 / 60 : 2000 / 60));
    expect(manager.getTier()).toBe(QualityTier._MEDIUM);
  });

  it("does not wait for sixty frames when a device is very slow", () => {
    const manager = new QualityManager(null);
    play(manager, 0, 30, 400); // 2.5 fps
    expect(manager.getTier()).not.toBe(QualityTier._HIGH);
  });

  it("still notices a device slower than one frame a second", () => {
    const manager = new QualityManager(null);
    play(manager, 0, 25, 1500);
    expect(manager.getTier()).not.toBe(QualityTier._HIGH);
  });

  it("leaves a tier the visitor pinned alone", () => {
    const manager = new QualityManager(null);
    manager.setTier(QualityTier._ULTRA);
    play(manager, 0, 300, 200);
    expect(manager.getTier()).toBe(QualityTier._ULTRA);
  });

  it("caps phones at MEDIUM", () => {
    expect(MOBILE_MAX_TIER).toBe(QualityTier._MEDIUM);
  });
});
