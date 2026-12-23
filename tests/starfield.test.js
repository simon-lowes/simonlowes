import { describe, it, expect, vi } from "vitest";
import * as THREE from "three";
import { AnimationClock, disposeMaterial, disposeThreeObject } from "../src/scripts/starfield";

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

describe("Three.js GPU texture & object disposal", () => {
  it("disposes Mesh material textures (planet surface + gas giant cloud maps) inside a Group", () => {
    const planetGroup = new THREE.Group();

    const surfaceTex = new THREE.Texture();
    const surfaceTexDispose = vi.spyOn(surfaceTex, "dispose");
    const surfaceGeo = new THREE.SphereGeometry(10, 8, 8);
    const surfaceGeoDispose = vi.spyOn(surfaceGeo, "dispose");
    const surfaceMat = new THREE.MeshBasicMaterial({ map: surfaceTex });
    const surfaceMatDispose = vi.spyOn(surfaceMat, "dispose");
    planetGroup.add(new THREE.Mesh(surfaceGeo, surfaceMat));

    const cloudTex = new THREE.Texture();
    const cloudTexDispose = vi.spyOn(cloudTex, "dispose");
    const cloudGeo = new THREE.SphereGeometry(10.2, 8, 8);
    const cloudGeoDispose = vi.spyOn(cloudGeo, "dispose");
    const cloudMat = new THREE.MeshBasicMaterial({ map: cloudTex, transparent: true });
    const cloudMatDispose = vi.spyOn(cloudMat, "dispose");
    planetGroup.add(new THREE.Mesh(cloudGeo, cloudMat));

    disposeThreeObject(planetGroup);

    expect(surfaceTexDispose).toHaveBeenCalledTimes(1);
    expect(surfaceMatDispose).toHaveBeenCalledTimes(1);
    expect(surfaceGeoDispose).toHaveBeenCalledTimes(1);
    expect(cloudTexDispose).toHaveBeenCalledTimes(1);
    expect(cloudMatDispose).toHaveBeenCalledTimes(1);
    expect(cloudGeoDispose).toHaveBeenCalledTimes(1);
  });

  it("disposes textures on material arrays, Sprites, and ShaderMaterial uniforms", () => {
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();
    const spriteTex = new THREE.Texture();
    const uniformTex = new THREE.Texture();

    const spyA = vi.spyOn(texA, "dispose");
    const spyB = vi.spyOn(texB, "dispose");
    const spySprite = vi.spyOn(spriteTex, "dispose");
    const spyUniform = vi.spyOn(uniformTex, "dispose");

    const multiMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [
      new THREE.MeshBasicMaterial({ map: texA }),
      new THREE.MeshBasicMaterial({ alphaMap: texB }),
    ]);
    disposeThreeObject(multiMesh);

    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: spriteTex }));
    disposeThreeObject(sprite);

    const shaderMat = new THREE.ShaderMaterial({
      uniforms: { uNoise: { value: uniformTex }, uTime: { value: 1.5 } },
    });
    const shaderDispose = vi.spyOn(shaderMat, "dispose");
    disposeMaterial(shaderMat);

    expect(spyA).toHaveBeenCalledTimes(1);
    expect(spyB).toHaveBeenCalledTimes(1);
    expect(spySprite).toHaveBeenCalledTimes(1);
    expect(spyUniform).toHaveBeenCalledTimes(1);
    expect(shaderDispose).toHaveBeenCalledTimes(1);
  });
});
