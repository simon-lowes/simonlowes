/**
 * Hero galaxy: the centrepiece generative particle sculpture.
 *
 * Thousands of glowing particles morph unpredictably between five astronomical
 * formations — three-arm spiral, Einstein ring nebula, tidal double-helix,
 * pulsar accretion vortex, and loose star cloud — entirely in the vertex shader.
 * Particles arc along curved orbital trajectories during each morph, swirl
 * gravitationally under the pointer, and ripple outward when a click, tap, or
 * page transition sends a luminous shockwave across the field.
 *
 * Palette: site cyan, magenta highlights, violet depth, and white-hot starlight core.
 */

import * as THREE from "three";
import {
  DEFAULT_SPIRAL,
  FORMATION_LABELS,
  cloudFormation,
  helixFormation,
  pulsarFormation,
  ringFormation,
  seededRandom,
  spiralFormation,
  type Formation,
  type GalaxyFormationId,
} from "./galaxy-shapes";

export interface HeroGalaxySettings {
  /** Particle count for this tier. */
  count: number;
  /** Fraction of particles shown at rest (a surge shows them all). */
  restingReveal: number;
}

/** Seconds spent in each state before the next morph begins. */
export const GALAXY_TIMELINE = {
  cloudHold: 5,
  spiralHold: 13,
  morphSeconds: 3.4,
  surgeSeconds: 10,
};

/** Curated accent hues per formation (stays strictly within the cosmic palette). */
const FORMATION_TINTS: Record<
  GalaxyFormationId,
  { primary: number; secondary: number; core: number; spin: number; tilt: [number, number, number] }
> = {
  spiral: {
    primary: 0x00d4ff,
    secondary: 0xff3fb4,
    core: 0xfff4e0,
    spin: 0.09,
    tilt: [0.42, -0.18, 0.0],
  },
  ring: {
    primary: 0x00e5ff,
    secondary: 0x7c5cff,
    core: 0xffe4b8,
    spin: 0.065,
    tilt: [0.58, 0.24, -0.12],
  },
  helix: {
    primary: 0x00d4ff,
    secondary: 0xff3fb4,
    core: 0xf4f8ff,
    spin: 0.075,
    tilt: [0.22, -0.32, 0.34],
  },
  pulsar: {
    primary: 0x3be8ff,
    secondary: 0xd946ef,
    core: 0xfff8eb,
    spin: 0.14,
    tilt: [0.28, -0.14, -0.08],
  },
  cloud: {
    primary: 0x00d4ff,
    secondary: 0xff3fb4,
    core: 0xfff4e0,
    spin: 0.035,
    tilt: [0.32, -0.1, 0.0],
  },
};

const STRUCTURED_FORMATIONS: readonly GalaxyFormationId[] = ["spiral", "ring", "helix", "pulsar"];

const VERTEX = /* glsl */ `
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute float aFromRadial;
  attribute float aToRadial;
  attribute float aSeed;
  attribute float aSize;

  uniform float uTime;
  uniform float uMorph;      // 0 = aFrom, 1 = aTo
  uniform float uReveal;     // fraction of particles visible
  uniform float uPixelRatio;
  uniform float uRadius;
  uniform float uSpinRate;
  uniform vec2 uPointer;     // pointer in normalised device coords
  uniform float uPointerStrength;
  uniform float uAspect;

  // Expanding shockwave ripple triggered on click / navigation / cosmic shift
  uniform vec2 uShockCenter;
  uniform float uShockRadius;
  uniform float uShockStrength;

  uniform vec3 uCyan;
  uniform vec3 uMagenta;
  uniform vec3 uCore;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vBright;

  void main() {
    // Staggered ripple onset per particle so transitions sweep organically
    float m = clamp((uMorph - aSeed * 0.35) / 0.65, 0.0, 1.0);
    m = m * m * (3.0 - 2.0 * m);
    vec3 p = mix(aFrom, aTo, m);
    float radial = mix(aFromRadial, aToRadial, m);

    // Orbital arc twist mid-morph so particles sweep in graceful curves instead of straight lines
    float arc = sin(m * 3.14159265);
    float morphTwist = arc * (0.55 + (1.0 - radial) * 0.75) * (aSeed > 0.5 ? 1.0 : -1.0);
    float tc = cos(morphTwist);
    float ts = sin(morphTwist);
    p.xy = mat2(tc, -ts, ts, tc) * p.xy;

    // Differential rotation about the axis: inner stars turn faster
    float r = length(p.xy) / uRadius;
    float spin = uTime * uSpinRate * (1.0 + 0.85 * (1.0 - clamp(r, 0.0, 1.0)));
    float c = cos(spin);
    float s = sin(spin);
    p.xy = mat2(c, -s, s, c) * p.xy;

    // Gentle living breath
    float drift = mix(2.2, 4.8, arc);
    p += drift * vec3(
      sin(uTime * 0.7 + aSeed * 31.0),
      cos(uTime * 0.6 + aSeed * 47.0),
      sin(uTime * 0.5 + aSeed * 13.0)
    );

    // Reveal: particles with a seed above the threshold fade out
    float visible = 1.0 - smoothstep(uReveal - 0.14, uReveal, aSeed);

    // Twinkle
    float twinkle = 0.78 + 0.22 * sin(uTime * 3.1 + aSeed * 90.0);

    // Colour: white-hot core, cyan primary, magenta highlights
    float coreMix = 1.0 - smoothstep(0.0, 0.22, radial);
    float magentaMix = smoothstep(0.32, 0.68, fract(aSeed * 7.31)) * 0.58;
    vec3 tint = mix(uCyan, uMagenta, magentaMix);
    vColor = mix(tint, uCore, coreMix * 0.78);
    vBright = aSize;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);

    // Pointer gravitational swirl: particles near the cursor brighten, lift,
    // and curve tangentially around the cursor
    vec4 clip = projectionMatrix * mv;
    vec2 ndc = clip.xy / max(clip.w, 0.001);
    vec2 away = (ndc - uPointer) * vec2(uAspect, 1.0);
    float pointerDist = length(away);
    float influence = uPointerStrength * (1.0 - smoothstep(0.0, 0.34, pointerDist));
    vec2 radialDir = normalize(away + vec2(1e-4, 0.0));
    vec2 swirlDir = vec2(-radialDir.y, radialDir.x);
    mv.xy += (radialDir * 12.0 + swirlDir * 14.0) * influence * (0.4 + aSeed * 0.6);

    // Supernova shockwave ring expanding across the sky
    vec2 fromShock = (ndc - uShockCenter) * vec2(uAspect, 1.0);
    float shockDist = length(fromShock);
    float ringBand = exp(-pow((shockDist - uShockRadius) * 6.5, 2.0));
    float shock = uShockStrength * ringBand;
    vec2 shockDir = normalize(fromShock + vec2(1e-4, 0.0));
    mv.xy += shockDir * shock * 22.0 * (0.5 + aSeed * 0.5);
    vColor = mix(vColor, mix(uCyan, uCore, 0.55), shock * 0.75);

    float size =
      aSize *
      (1.12 + coreMix * 0.72) *
      visible *
      twinkle *
      (1.0 + influence * 0.95 + shock * 1.15 + arc * 0.25);
    gl_PointSize = size * uPixelRatio * (760.0 / max(-mv.z, 1.0));
    vAlpha = visible * (0.62 + 0.45 * coreMix) * (1.0 + influence * 0.55 + shock * 0.85);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vBright;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    float core = exp(-d2 * 72.0);
    float glow = exp(-d2 * 11.5) * 0.38;

    // Four-point diffraction sparkle on the brighter stars
    float star = smoothstep(4.8, 8.0, vBright);
    float cross = exp(-abs(uv.x) * 32.0) * exp(-abs(uv.y) * 5.0)
                + exp(-abs(uv.y) * 32.0) * exp(-abs(uv.x) * 5.0);
    float sparkle = cross * star * 0.55 * (1.0 - smoothstep(0.0, 0.5, sqrt(d2)));

    float intensity = core + glow + sparkle;
    vec3 color = mix(vColor, vec3(1.0), core * 0.32 + sparkle * 0.45);
    gl_FragColor = vec4(color * intensity, intensity * vAlpha);
  }
`;

export class HeroGalaxy {
  readonly points: THREE.Points;

  private readonly material: THREE.ShaderMaterial;
  private geometry: THREE.BufferGeometry;
  private settings: HeroGalaxySettings;
  private formations: Record<GalaxyFormationId, Formation>;

  // Morph & unpredictable sequence state
  private fromId: GalaxyFormationId = "cloud";
  private toId: GalaxyFormationId;
  private morph = 0;
  private stateTime = 0;
  private reveal: number;
  private revealTarget: number;
  private surgeRemaining = 0;

  // Smoothed chromatic & tilt interpolation
  private readonly targetCyan = new THREE.Color(0x00d4ff);
  private readonly targetMagenta = new THREE.Color(0xff3fb4);
  private readonly targetCore = new THREE.Color(0xfff4e0);
  private targetSpin = 0.09;
  private readonly targetTilt = new THREE.Euler(0.42, -0.18, 0);

  // Shockwave state
  private readonly shockCenter = new THREE.Vector2(0.35, 0.15);
  private shockRadius = 2.0;
  private shockStrength = 0;

  // Pointer state (normalised device coords) and how recently it moved
  private readonly pointer = new THREE.Vector2(0, 0);
  private readonly pointerTarget = new THREE.Vector2(0, 0);
  private pointerStrength = 0;
  private pointerIdleSeconds = 999;

  private formationListeners: Array<(_id: GalaxyFormationId, _label: string) => void> = [];

  constructor(settings: HeroGalaxySettings, pixelRatio: number) {
    this.settings = { ...settings };
    this.reveal = Math.max(settings.restingReveal, 0.78);
    this.revealTarget = settings.restingReveal;

    // Pick a surprise opening structured formation each visit
    this.toId = STRUCTURED_FORMATIONS[Math.floor(Math.random() * STRUCTURED_FORMATIONS.length)]!;
    this.formations = HeroGalaxy.buildFormations(settings.count);

    const openingTint = FORMATION_TINTS[this.toId];
    this.targetCyan.setHex(openingTint.primary);
    this.targetMagenta.setHex(openingTint.secondary);
    this.targetCore.setHex(openingTint.core);
    this.targetSpin = openingTint.spin;
    this.targetTilt.set(...openingTint.tilt);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uMorph: { value: 0.25 },
        uReveal: { value: this.reveal },
        uPixelRatio: { value: pixelRatio },
        uRadius: { value: DEFAULT_SPIRAL.radius },
        uSpinRate: { value: openingTint.spin },
        uCyan: { value: new THREE.Color(openingTint.primary) },
        uMagenta: { value: new THREE.Color(openingTint.secondary) },
        uCore: { value: new THREE.Color(openingTint.core) },
        uPointer: { value: new THREE.Vector2(0, 0) },
        uPointerStrength: { value: 0 },
        uAspect: { value: 1 },
        uShockCenter: { value: this.shockCenter.clone() },
        uShockRadius: { value: this.shockRadius },
        uShockStrength: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
    });

    this.morph = 0.25;
    this.geometry = HeroGalaxy.buildGeometry(
      settings.count,
      this.formations,
      this.fromId,
      this.toId
    );
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.points.rotation.copy(this.targetTilt);
    this.setAspect(1.6);
  }

  private static buildFormations(count: number): Record<GalaxyFormationId, Formation> {
    return {
      spiral: spiralFormation(count),
      ring: ringFormation(count),
      helix: helixFormation(count),
      pulsar: pulsarFormation(count),
      cloud: cloudFormation(count),
    };
  }

  private static buildGeometry(
    count: number,
    formations: Record<GalaxyFormationId, Formation>,
    fromId: GalaxyFormationId,
    toId: GalaxyFormationId
  ): THREE.BufferGeometry {
    const from = formations[fromId];
    const to = formations[toId];
    const rng = seededRandom(23);
    const seeds = new Float32Array(count);
    const sizes = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      seeds[i] = rng();
      // Mostly cosmic dust, a curated scatter of bright diffraction stars
      const roll = rng();
      sizes[i] =
        roll > 0.985 ? 7.2 + rng() * 4.2 : roll > 0.9 ? 3.5 + rng() * 1.7 : 1.5 + rng() * 1.35;
    }

    const geometry = new THREE.BufferGeometry();
    // "position" is required by Three even though the shader reads aFrom/aTo
    geometry.setAttribute("position", new THREE.BufferAttribute(to.positions, 3));
    geometry.setAttribute("aFrom", new THREE.BufferAttribute(new Float32Array(from.positions), 3));
    geometry.setAttribute("aTo", new THREE.BufferAttribute(new Float32Array(to.positions), 3));
    geometry.setAttribute(
      "aFromRadial",
      new THREE.BufferAttribute(new Float32Array(from.radial), 1)
    );
    geometry.setAttribute("aToRadial", new THREE.BufferAttribute(new Float32Array(to.radial), 1));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    return geometry;
  }

  private pickNextFormation(allowCloud: boolean): GalaxyFormationId {
    // Mostly transition between dramatic structures; occasionally drift into star cloud
    if (allowCloud && this.toId !== "cloud" && Math.random() < 0.22) {
      return "cloud";
    }
    const candidates = STRUCTURED_FORMATIONS.filter((id) => id !== this.toId);
    return candidates[Math.floor(Math.random() * candidates.length)] ?? "spiral";
  }

  private transitionTo(nextId: GalaxyFormationId): void {
    const fromAttr = this.geometry.getAttribute("aFrom") as THREE.BufferAttribute;
    const toAttr = this.geometry.getAttribute("aTo") as THREE.BufferAttribute;
    const fromRadAttr = this.geometry.getAttribute("aFromRadial") as THREE.BufferAttribute;
    const toRadAttr = this.geometry.getAttribute("aToRadial") as THREE.BufferAttribute;

    // Bake current interpolated positions into aFrom so mid-morph shifts never snap!
    const fromArr = fromAttr.array as Float32Array;
    const toArr = toAttr.array as Float32Array;
    const fromRad = fromRadAttr.array as Float32Array;
    const toRad = toRadAttr.array as Float32Array;
    const m = this.morph;
    const smoothM = m * m * (3 - 2 * m);

    for (let i = 0; i < fromArr.length; i++) {
      fromArr[i] = fromArr[i]! + (toArr[i]! - fromArr[i]!) * smoothM;
    }
    for (let i = 0; i < fromRad.length; i++) {
      fromRad[i] = fromRad[i]! + (toRad[i]! - fromRad[i]!) * smoothM;
    }

    const next = this.formations[nextId];
    toArr.set(next.positions);
    toRad.set(next.radial);

    fromAttr.needsUpdate = true;
    toAttr.needsUpdate = true;
    fromRadAttr.needsUpdate = true;
    toRadAttr.needsUpdate = true;

    this.fromId = this.toId;
    this.toId = nextId;
    this.morph = 0;
    this.stateTime = 0;

    const tint = FORMATION_TINTS[nextId];
    this.targetCyan.setHex(tint.primary);
    this.targetMagenta.setHex(tint.secondary);
    this.targetCore.setHex(tint.core);
    this.targetSpin = tint.spin;
    this.targetTilt.set(...tint.tilt);

    this.notifyFormationChange();
  }

  private notifyFormationChange(): void {
    const label = FORMATION_LABELS[this.toId];
    this.formationListeners.forEach((cb) => cb(this.toId, label));
  }

  onFormationChange(cb: (_id: GalaxyFormationId, _label: string) => void): void {
    this.formationListeners.push(cb);
  }

  getFormationId(): GalaxyFormationId {
    return this.toId;
  }

  getFormationLabel(): string {
    return FORMATION_LABELS[this.toId];
  }

  /** Rebuild for a new particle count or resting reveal (tier change). */
  applySettings(settings: HeroGalaxySettings): void {
    const rebuild = settings.count !== this.settings.count;
    this.settings = { ...settings };
    if (rebuild) {
      this.geometry.dispose();
      this.formations = HeroGalaxy.buildFormations(settings.count);
      this.geometry = HeroGalaxy.buildGeometry(
        settings.count,
        this.formations,
        this.fromId,
        this.toId
      );
      this.points.geometry = this.geometry;
    }
  }

  setPixelRatio(ratio: number): void {
    this.material.uniforms.uPixelRatio!.value = ratio;
  }

  setAspect(aspect: number): void {
    this.material.uniforms.uAspect!.value = aspect;
    // Wide screens: poised in the upper-right open sky beside the editorial hero
    // Portrait phones: centred in the upper canopy so the whole sculpture breathes
    const wide = aspect >= 1;
    this.points.position.set(wide ? 235 : 0, wide ? 68 : 125, -550);
    const scale = wide ? 1.04 : Math.max(0.55, aspect * 0.95);
    this.points.scale.setScalar(scale);
  }

  /** Pointer position in normalised device coords (-1..1, y up). */
  setPointer(x: number, y: number): void {
    this.pointerTarget.set(x, y);
    this.pointerIdleSeconds = 0;
  }

  /** Trigger a radial supernova shockwave from normalized device coords. */
  triggerShockwave(ndcX?: number, ndcY?: number): void {
    if (typeof ndcX === "number" && typeof ndcY === "number") {
      this.shockCenter.set(ndcX, ndcY);
    } else {
      this.shockCenter.set(0.32, 0.14);
    }
    this.shockRadius = 0.02;
    this.shockStrength = 1.0;
  }

  /** Show every particle, fire a shockwave, and gather into a structure if drifting. */
  surge(ndcX?: number, ndcY?: number): void {
    this.revealTarget = 1;
    this.surgeRemaining = GALAXY_TIMELINE.surgeSeconds;
    this.triggerShockwave(ndcX, ndcY);
    if (this.toId === "cloud") {
      this.transitionTo(this.pickNextFormation(false));
    }
  }

  /** Explicitly morph into an unpredictable new astronomical formation right now. */
  shiftFormation(ndcX?: number, ndcY?: number): GalaxyFormationId {
    const next = this.pickNextFormation(false);
    this.transitionTo(next);
    this.revealTarget = 1;
    this.surgeRemaining = GALAXY_TIMELINE.surgeSeconds;
    this.triggerShockwave(ndcX, ndcY);
    return next;
  }

  update(timeSeconds: number, deltaSeconds: number): void {
    const dt = Math.min(Math.max(deltaSeconds, 0), 0.1);

    // Autonomous unpredictable formation cycle
    this.stateTime += dt;
    const hold = this.toId === "cloud" ? GALAXY_TIMELINE.cloudHold : GALAXY_TIMELINE.spiralHold;
    if (this.stateTime >= hold + GALAXY_TIMELINE.morphSeconds) {
      this.transitionTo(this.pickNextFormation(true));
    }

    const morphRate = dt / GALAXY_TIMELINE.morphSeconds;
    this.morph = Math.min(1, this.morph + morphRate);

    // Smoothly interpolate chromatic accents, spin rate, and 3D tilt per formation
    const colorLerp = Math.min(1, dt * 1.4);
    (this.material.uniforms.uCyan!.value as THREE.Color).lerp(this.targetCyan, colorLerp);
    (this.material.uniforms.uMagenta!.value as THREE.Color).lerp(this.targetMagenta, colorLerp);
    (this.material.uniforms.uCore!.value as THREE.Color).lerp(this.targetCore, colorLerp);
    const currentSpin = this.material.uniforms.uSpinRate!.value as number;
    this.material.uniforms.uSpinRate!.value =
      currentSpin + (this.targetSpin - currentSpin) * colorLerp;

    const tiltLerp = Math.min(1, dt * 0.9);
    this.points.rotation.x += (this.targetTilt.x - this.points.rotation.x) * tiltLerp;
    this.points.rotation.y += (this.targetTilt.y - this.points.rotation.y) * tiltLerp;
    this.points.rotation.z += (this.targetTilt.z - this.points.rotation.z) * tiltLerp;

    // Shockwave expansion & decay
    if (this.shockStrength > 0.002) {
      this.shockRadius += dt * 1.25;
      this.shockStrength *= Math.exp(-dt * 2.1);
      if (this.shockStrength < 0.002) this.shockStrength = 0;
    }

    // Surge decay
    if (this.surgeRemaining > 0) this.surgeRemaining -= dt;
    // Pointer: follow smoothly, strength fades once it rests
    this.pointerIdleSeconds += dt;
    const strengthTarget = this.pointerIdleSeconds < 1.5 ? 1 : 0;
    this.pointerStrength += (strengthTarget - this.pointerStrength) * Math.min(1, dt * 3);
    this.pointer.lerp(this.pointerTarget, Math.min(1, dt * 8));

    // Hovering brings out more stars; a surge brings out all of them
    if (this.surgeRemaining <= 0) {
      const resting = this.settings.restingReveal;
      this.revealTarget = resting + (1 - resting) * 0.72 * this.pointerStrength;
    }

    // Reveal rises fast, ebbs slowly
    const revealRate = this.revealTarget > this.reveal ? dt * 1.25 : dt * 0.12;
    this.reveal += Math.max(-revealRate, Math.min(revealRate, this.revealTarget - this.reveal));

    this.material.uniforms.uTime!.value = timeSeconds;
    this.material.uniforms.uMorph!.value = this.morph;
    this.material.uniforms.uReveal!.value = this.reveal;
    (this.material.uniforms.uPointer!.value as THREE.Vector2).copy(this.pointer);
    this.material.uniforms.uPointerStrength!.value = this.pointerStrength;
    (this.material.uniforms.uShockCenter!.value as THREE.Vector2).copy(this.shockCenter);
    this.material.uniforms.uShockRadius!.value = this.shockRadius;
    this.material.uniforms.uShockStrength!.value = this.shockStrength;
  }

  dispose(): void {
    this.formationListeners = [];
    this.geometry.dispose();
    this.material.dispose();
  }
}
