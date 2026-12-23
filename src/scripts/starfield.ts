/**
 * Starfield - Three.js procedural deep space background
 * Dense immersive starfield with realistic colors, galaxies, and twinkling
 * Inspired by Andromeda galaxy imagery
 */

import * as THREE from "three";
import { ParallaxController } from "./parallax";
import { QualityManager, type QualityConfig } from "./quality";
import { DeepSkyBackdrop, type DeepSkySettings } from "./deepsky";
import { ENCOUNTER_CONFIG, journeyPhase } from "./encounters";
import { HeroGalaxy, type HeroGalaxySettings } from "./galaxy";
import {
  EffectComposer,
  BloomEffect,
  EffectPass,
  RenderPass,
  VignetteEffect,
  ChromaticAberrationEffect,
  NoiseEffect,
  ToneMappingEffect,
  ToneMappingMode,
  BlendFunction,
  KernelSize,
} from "postprocessing";

// ===========================================================
// REALISTIC STELLAR CLASSIFICATION - Based on astronomy research
// Distribution weighted by APPARENT BRIGHTNESS (visible from Earth)
// not by actual frequency (M-dwarfs are 75% of stars but too dim to see)
// ===========================================================

interface StellarClass {
  colors: number[]; // Hex colors for this spectral type
  tempRange: [number, number]; // Temperature in Kelvin
  baseBrightness: number; // Relative brightness multiplier
  frequency: number; // Probability in visible star distribution
}

type StellarClassKey = "O" | "B" | "A" | "F" | "G" | "K" | "M";

const STELLAR_CLASSIFICATION: Record<StellarClassKey, StellarClass> = {
  // Class O - Extremely hot blue giants (>30,000K)
  // Only ~1 in 3 million stars, but so luminous they're visible across galaxies
  O: {
    colors: [0x9bb0ff, 0xaabbff, 0x99aaff],
    tempRange: [30000, 50000],
    baseBrightness: 2.5,
    frequency: 0.01, // 1% of visible stars
  },
  // Class B - Hot blue-white stars (10,000-30,000K)
  // Rigel, Spica - young, luminous stars in spiral arms
  B: {
    colors: [0xaabfff, 0xbbd0ff, 0xccdaff],
    tempRange: [10000, 30000],
    baseBrightness: 1.8,
    frequency: 0.07, // 7% of visible stars
  },
  // Class A - White stars (7,500-10,000K)
  // Sirius, Vega - hydrogen-burning main sequence
  A: {
    colors: [0xf8f7ff, 0xffffff, 0xfef9ff],
    tempRange: [7500, 10000],
    baseBrightness: 1.4,
    frequency: 0.12, // 12% of visible stars
  },
  // Class F - Yellow-white stars (6,000-7,500K)
  // Procyon, Canopus - slightly hotter than our Sun
  F: {
    colors: [0xfff4ea, 0xfff8f0, 0xfff5e8],
    tempRange: [6000, 7500],
    baseBrightness: 1.2,
    frequency: 0.2, // 20% of visible stars
  },
  // Class G - Yellow stars like our Sun (5,000-6,000K)
  // Alpha Centauri A, Tau Ceti
  G: {
    colors: [0xfff2d1, 0xffedba, 0xffeab3],
    tempRange: [5000, 6000],
    baseBrightness: 1.0,
    frequency: 0.2, // 20% of visible stars
  },
  // Class K - Orange stars (3,500-5,000K)
  // Arcturus, Aldebaran (orange giants visible despite lower temp)
  K: {
    colors: [0xffd8a8, 0xffcc8f, 0xffc080],
    tempRange: [3500, 5000],
    baseBrightness: 0.9,
    frequency: 0.25, // 25% of visible stars
  },
  // Class M - Red dwarfs and red giants (<3,500K)
  // Betelgeuse (giant), Proxima Centauri (dwarf)
  // Most common stars but usually too dim - visible ones are giants
  M: {
    colors: [0xffb870, 0xffa060, 0xff8c50, 0xff7040],
    tempRange: [2500, 3500],
    baseBrightness: 0.7,
    frequency: 0.15, // 15% of visible stars
  },
};

// Rare stellar phenomena probabilities
const RARE_PHENOMENA = {
  blueSupergiants: 0.001, // 0.1% of stars - Rigel-like massive blue stars
  redGiants: 0.02, // 2% of stars - Betelgeuse-like evolved giants
  binarySystems: 0.05, // 5% - visually close double stars
  variableStars: 0.01, // 1% - stars with pronounced brightness variation
};

// Legacy color arrays for backwards compatibility
const _STAR_COLORS = {
  blueWhite: STELLAR_CLASSIFICATION.O.colors.concat(STELLAR_CLASSIFICATION.B.colors),
  white: STELLAR_CLASSIFICATION.A.colors.concat(STELLAR_CLASSIFICATION.F.colors),
  orange: STELLAR_CLASSIFICATION.G.colors.concat(STELLAR_CLASSIFICATION.K.colors),
  red: STELLAR_CLASSIFICATION.M.colors,
};

// Nebula colours keyed by the emission lines JWST imagery maps them from, but
// pushed towards the site's cinematic cyan / magenta palette rather than the
// telescope's red / orange (see deepsky.ts for the backdrop palette)
const NEBULA_COLORS = {
  // Hydrogen-alpha (H-alpha) - the most common nebula emission
  hydrogenAlpha: 0xff3f9f, // Magenta-red
  // Oxygen III (O-III) - doubly ionized oxygen, gives the glow
  oxygenIII: 0x00d4ff, // Site cyan
  // Sulfur II (S-II) - star-forming regions
  sulfurII: 0xff7a9c, // Warm pink
  // Nitrogen II (N-II) - ionized nitrogen
  nitrogenII: 0xd946ef, // Magenta-violet
  // Reflection nebulae - scattered starlight
  reflection: 0x5c7cff, // Blue-violet
  // Combination colors seen in famous nebulae
  pillarsOfCreation: 0x886644, // Brownish dust pillars
  carinaCliffs: 0x664422, // Dark cosmic cliffs
};

// Nebula types for variety
type NebulaType = "emission" | "reflection" | "planetary" | "starForming" | "pillars";

// Probabilities for each nebula type
const NEBULA_TYPE_DISTRIBUTION: Record<NebulaType, number> = {
  emission: 0.35, // Most common - glowing ionized gas
  starForming: 0.25, // Active star formation with mixed colors
  reflection: 0.2, // Blue scattered light nebulae
  planetary: 0.1, // Ring-shaped dying star remnants
  pillars: 0.1, // Pillar structures like Pillars of Creation
};

interface StarLayer {
  group: THREE.Group;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  zMin: number;
  zMax: number;
  parallaxFactor: number;
}

interface CelestialBody {
  mesh: THREE.Mesh | THREE.Sprite | THREE.Group;
  type: "planet" | "galaxy" | "nebula" | "volumetricNebula" | "backgroundGalaxy";
  speed: number;
  rotationSpeed?: number;
  atmosphere?: THREE.Mesh;
  clouds?: THREE.Mesh;
}

// ===========================================================
// SIMPLEX NOISE - Procedural texture generation
// ===========================================================
class SimplexNoise {
  private perm: number[] = [];

  constructor(seed = Math.random()) {
    const p: number[] = [];
    for (let i = 0; i < 256; i++) p[i] = i;

    // Shuffle based on seed
    let s = seed * 10000;
    for (let i = 255; i > 0; i--) {
      s = (s * 16807) % 2147483647;
      const j = Math.floor((s / 2147483647) * (i + 1));
      const pi = p[i] ?? 0;
      const pj = p[j] ?? 0;
      p[i] = pj;
      p[j] = pi;
    }

    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255] ?? 0;
  }

  noise2D(x: number, y: number): number {
    const F2 = 0.5 * (Math.sqrt(3) - 1);
    const G2 = (3 - Math.sqrt(3)) / 6;

    const s = (x + y) * F2;
    const i = Math.floor(x + s);
    const j = Math.floor(y + s);

    const t = (i + j) * G2;
    const X0 = i - t;
    const Y0 = j - t;
    const x0 = x - X0;
    const y0 = y - Y0;

    let i1, j1;
    if (x0 > y0) {
      i1 = 1;
      j1 = 0;
    } else {
      i1 = 0;
      j1 = 1;
    }

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    const ii = i & 255;
    const jj = j & 255;

    const grad = (hash: number, gx: number, gy: number) => {
      const h = hash & 7;
      const u = h < 4 ? gx : gy;
      const v = h < 4 ? gy : gx;
      return (h & 1 ? -u : u) + (h & 2 ? -2 * v : 2 * v);
    };

    let n0, n1, n2;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 < 0) n0 = 0;
    else {
      t0 *= t0;
      const perm0 = this.perm[jj] ?? 0;
      n0 = t0 * t0 * grad(this.perm[ii + perm0] ?? 0, x0, y0);
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 < 0) n1 = 0;
    else {
      t1 *= t1;
      const perm1 = this.perm[jj + j1] ?? 0;
      n1 = t1 * t1 * grad(this.perm[ii + i1 + perm1] ?? 0, x1, y1);
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 < 0) n2 = 0;
    else {
      t2 *= t2;
      const perm2 = this.perm[jj + 1] ?? 0;
      n2 = t2 * t2 * grad(this.perm[ii + 1 + perm2] ?? 0, x2, y2);
    }

    return 70 * (n0 + n1 + n2);
  }

  // Fractal Brownian Motion for more natural textures
  fbm(x: number, y: number, octaves = 6): number {
    let value = 0;
    let amplitude = 0.5;
    let frequency = 1;
    let maxValue = 0;

    for (let i = 0; i < octaves; i++) {
      value += amplitude * this.noise2D(x * frequency, y * frequency);
      maxValue += amplitude;
      amplitude *= 0.5;
      frequency *= 2;
    }

    return value / maxValue;
  }
}

// Planet colors
const _PLANET_COLORS = [
  0x4a6741, 0x6b4423, 0x3d5a80, 0x8b4513, 0x2f4f4f, 0x704214, 0x1e3a5f, 0x5d4e6d,
];

// Camera position - set back from origin to see stars in front
const CAMERA_Z = 100;

// Forward motion constants
const FORWARD_SPEED = 0.5;
const STAR_RECYCLE_Z = CAMERA_Z + 50;
const CELESTIAL_SPAWN_Z = -2000;
const CELESTIAL_RECYCLE_Z = CAMERA_Z + 100;

// ===========================================================
// ENCOUNTER SYSTEM - pacing lives in ./encounters.ts
// ===========================================================

// Volumetric nebula palettes: cinematic cyan / magenta / violet, matching
// the deep-sky backdrop and the site accent
const VOLUMETRIC_PALETTES = [
  {
    primary: new THREE.Color(0x00d4ff), // Site cyan
    secondary: new THREE.Color(0xff3fb4), // Magenta
    tertiary: new THREE.Color(0x7c5cff), // Violet bridge
  },
  {
    primary: new THREE.Color(0xd946ef), // Magenta-violet
    secondary: new THREE.Color(0x22d3ee), // Aqua
    tertiary: new THREE.Color(0xe0e0ff), // Pale highlights
  },
  {
    primary: new THREE.Color(0x3b82f6), // Deep blue
    secondary: new THREE.Color(0xff4fd8), // Hot pink
    tertiary: new THREE.Color(0x00ffe0), // Electric aqua
  },
];

// Interface for tracking bright stars that get diffraction spikes
interface BrightStar {
  index: number;
  x: number;
  y: number;
  z: number;
  brightness: number;
  color: THREE.Color;
}

const MATERIAL_TEXTURE_KEYS = [
  "map",
  "alphaMap",
  "aoMap",
  "bumpMap",
  "displacementMap",
  "emissiveMap",
  "envMap",
  "lightMap",
  "metalnessMap",
  "normalMap",
  "roughnessMap",
  "specularMap",
] as const;

/**
 * Dispose a Three.js material together with any owned texture maps or
 * ShaderMaterial texture uniforms so GPU VRAM is freed.
 */
export function disposeMaterial(material: THREE.Material): void {
  const matRecord = material as unknown as Record<string, unknown>;
  for (const key of MATERIAL_TEXTURE_KEYS) {
    const value = matRecord[key];
    if (value && typeof (value as { dispose?: unknown }).dispose === "function") {
      (value as { dispose: () => void }).dispose();
    }
  }

  if ("uniforms" in material && material.uniforms && typeof material.uniforms === "object") {
    for (const uniform of Object.values(
      material.uniforms as Record<string, { value?: unknown } | undefined>
    )) {
      const val = uniform?.value;
      if (val instanceof THREE.Texture) {
        val.dispose();
      }
    }
  }

  material.dispose();
}

/**
 * Recursively dispose a Three.js object's geometries, materials, and texture maps.
 */
export function disposeThreeObject(obj: THREE.Object3D): void {
  if (obj instanceof THREE.Group) {
    obj.children.forEach((child) => disposeThreeObject(child));
  } else if (obj instanceof THREE.Mesh) {
    obj.geometry.dispose();
    if (Array.isArray(obj.material)) {
      obj.material.forEach((m) => disposeMaterial(m));
    } else {
      disposeMaterial(obj.material);
    }
  } else if (obj instanceof THREE.Points) {
    obj.geometry.dispose();
    if (Array.isArray(obj.material)) {
      obj.material.forEach((m) => disposeMaterial(m));
    } else {
      disposeMaterial(obj.material);
    }
  } else if (obj instanceof THREE.Sprite) {
    disposeMaterial(obj.material);
  }
}

/**
 * Monotonic animation clock that tracks cumulative paused/hidden time so
 * pause/resume and background tab switches never reset or jump animation time.
 */
export class AnimationClock {
  private originMs: number | null = null;
  private pausedAtMs: number | null = null;
  private accumulatedPausedMs = 0;
  private elapsedSeconds = 0;
  private lastTickSeconds = 0;

  public start(nowMs: number): void {
    if (this.originMs === null) {
      this.originMs = nowMs;
      this.pausedAtMs = null;
      return;
    }
    if (this.pausedAtMs !== null) {
      this.accumulatedPausedMs += Math.max(0, nowMs - this.pausedAtMs);
      this.pausedAtMs = null;
    }
  }

  public pause(nowMs: number): void {
    if (this.originMs !== null && this.pausedAtMs === null) {
      this.pausedAtMs = nowMs;
    }
  }

  public tick(nowMs: number): { elapsedSeconds: number; frameDeltaSeconds: number } {
    if (this.originMs === null) {
      this.originMs = nowMs;
    }
    if (this.pausedAtMs !== null) {
      this.accumulatedPausedMs += Math.max(0, nowMs - this.pausedAtMs);
      this.pausedAtMs = null;
    }
    const rawElapsed = Math.max(0, (nowMs - this.originMs - this.accumulatedPausedMs) * 0.001);
    const elapsedSeconds = Math.max(this.elapsedSeconds, rawElapsed);
    const frameDeltaSeconds = Math.max(0, elapsedSeconds - this.lastTickSeconds);
    this.elapsedSeconds = elapsedSeconds;
    this.lastTickSeconds = elapsedSeconds;
    return { elapsedSeconds, frameDeltaSeconds };
  }

  public getElapsedSeconds(): number {
    return this.elapsedSeconds;
  }
}

export class Starfield {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private canvas: HTMLCanvasElement;
  private animationId: number | null = null;
  private layers: StarLayer[] = [];
  private celestialBodies: CelestialBody[] = [];
  private parallax: ParallaxController;
  private lastTime = 0;
  private clock = new AnimationClock();
  private targetFps = 60;
  private frameInterval = 1000 / 60;
  private reducedMotionQuery: MediaQueryList | null = null;
  private reducedMotion = false;

  // Camera rotation targets for smooth steering
  private targetRotationX = 0;
  private targetRotationY = 0;

  // Brightest stars for JWST-style diffraction spikes
  private brightStarsForSpikes: BrightStar[] = [];
  private diffractionSprites: THREE.Sprite[] = [];

  // Shooting star system
  private shootingStars: THREE.Group[] = [];
  private lastShootingStarTime = 0;
  private nextShootingStarInterval = Starfield.randomShootingStarInterval();

  // Post-processing
  private composer: EffectComposer;
  private bloomEffect: BloomEffect | null = null;
  private chromaticEffect: ChromaticAberrationEffect | null = null;
  private noiseEffect: NoiseEffect | null = null;
  private effectPass: EffectPass | null = null;
  private toneMappingEffect: ToneMappingEffect | null = null;

  // Quality management
  private qualityManager: QualityManager;
  private qualityConfig: QualityConfig;

  // Always-on deep-sky backdrop (Milky Way band + nebula clouds)
  private backdrop: DeepSkyBackdrop;

  // Hero galaxy particle system (unpredictable astronomical formations + shockwaves)
  private galaxy: HeroGalaxy;
  private warpBoost = 0;
  private paused = false;

  // Journey state for realistic encounter system
  private journeyTime = 0; // Seconds since start
  private activeEncounters = {
    planets: 0,
    spiralGalaxies: 0,
    spriteNebulae: 0,
    volumetricNebulae: 0,
    backgroundGalaxies: 0,
  };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    this.reducedMotionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    this.reducedMotion = this.reducedMotionQuery?.matches ?? false;
    if (this.reducedMotion) {
      this.paused = true;
    }

    // Initialize Three.js scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x050510); // Deeper space black

    // Camera setup
    this.camera = new THREE.PerspectiveCamera(
      75,
      window.innerWidth / window.innerHeight,
      0.1,
      4000 // Extended for distant galaxies
    );
    this.camera.position.z = CAMERA_Z;

    // Renderer setup
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });

    // Initialize quality management with GPU detection
    const gl = this.renderer.getContext();
    this.qualityManager = new QualityManager(gl);
    this.qualityConfig = this.qualityManager.getConfig();

    // Apply quality-based settings
    this.targetFps = this.qualityConfig.targetFps;
    this.frameInterval = 1000 / this.targetFps;
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, this.qualityConfig.pixelRatioLimit)
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    // Log quality tier in dev mode
    if (import.meta.env.DEV) {
      const debug = this.qualityManager.getDebugInfo();
      // eslint-disable-next-line no-console
      console.log(`[Starfield] Quality: ${debug.currentTier.toUpperCase()}`, debug);
    }

    // Initialize post-processing pipeline
    this.composer = new EffectComposer(this.renderer);

    // Render pass - renders the scene (always enabled)
    const renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(renderPass);

    // Build effects array based on quality config
    this.setupPostProcessing();

    // Register callback for dynamic quality changes
    this.qualityManager.onConfigChange((newConfig) => {
      this.handleQualityChange(newConfig);
    });

    // Initialize parallax controller respecting prefers-reduced-motion
    this.parallax = new ParallaxController(this.reducedMotion);

    // Deep-sky backdrop behind everything (always present, scaled by tier)
    this.backdrop = new DeepSkyBackdrop(this.backdropSettings(), this.camera.aspect);
    this.scene.add(this.backdrop.mesh);

    // Create star layers (the base experience - always present)
    this.createLayers();

    // Hero galaxy in front of the far stars
    this.galaxy = new HeroGalaxy(
      this.galaxySettings(),
      Math.min(window.devicePixelRatio, this.qualityConfig.pixelRatioLimit)
    );
    this.galaxy.setAspect(this.camera.aspect);
    this.galaxy.onFormationChange(() => this.emitCosmosState());
    this.scene.add(this.galaxy.points);
    this.createDiffractionSpikes(); // JWST-style spikes on brightest stars

    // Place the first encounters before the first frame, then let
    // checkEncounters() keep the journey populated
    this.seedOpeningScene();

    // Bind event handlers
    this.handleResize = this.handleResize.bind(this);
    this.animate = this.animate.bind(this);
    this.handleSurge = this.handleSurge.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
    this.handleReducedMotionChange = this.handleReducedMotionChange.bind(this);

    window.addEventListener("resize", this.handleResize);
    // A click or tap anywhere, and each navigation, triggers a supernova shockwave
    document.addEventListener("pointerdown", this.handleSurge, { passive: true });
    document.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    document.addEventListener("astro:page-load", this.handleSurge);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.reducedMotionQuery?.addEventListener?.("change", this.handleReducedMotionChange);

    this.emitCosmosState();
  }

  /**
   * Setup post-processing effects based on quality config
   */
  private setupPostProcessing(): void {
    const effects: (
      BloomEffect | VignetteEffect | ChromaticAberrationEffect | NoiseEffect | ToneMappingEffect
    )[] = [];

    // Bloom effect (HIGH+ quality)
    if (this.qualityConfig.bloomEnabled) {
      this.bloomEffect = new BloomEffect({
        intensity: this.qualityConfig.bloomIntensity,
        luminanceThreshold: 0.4,
        luminanceSmoothing: 0.3,
        mipmapBlur: true,
        kernelSize: KernelSize.LARGE,
      });
      effects.push(this.bloomEffect);
    }

    // Vignette effect (always enabled - very cheap)
    if (this.qualityConfig.vignetteEnabled) {
      const vignetteEffect = new VignetteEffect({
        darkness: 0.4,
        offset: 0.35,
      });
      effects.push(vignetteEffect);
    }

    // Chromatic aberration (HIGH+ quality)
    if (this.qualityConfig.chromaticEnabled) {
      this.chromaticEffect = new ChromaticAberrationEffect({
        offset: new THREE.Vector2(0.0008, 0.0008),
        radialModulation: true,
        modulationOffset: 0.3,
      });
      effects.push(this.chromaticEffect);
    }

    // Film grain (HIGH+ quality)
    if (this.qualityConfig.grainEnabled) {
      this.noiseEffect = new NoiseEffect({
        blendFunction: BlendFunction.MULTIPLY,
        premultiply: true,
      });
      this.noiseEffect.blendMode.opacity.value = 0.08;
      effects.push(this.noiseEffect);
    }

    // Adaptive exposure / tone mapping (MEDIUM+ quality)
    // Dynamically adjusts brightness based on scene luminance
    // Creates cinematic eye-adaptation effect when panning
    if (this.qualityConfig.adaptiveExposureEnabled) {
      this.toneMappingEffect = new ToneMappingEffect({
        mode: ToneMappingMode.REINHARD2_ADAPTIVE,
        resolution: 256, // Luminance texture resolution
        adaptationRate: 0.5, // How fast exposure adapts (lower = smoother)
        middleGrey: 0.5, // Target middle grey (affects overall brightness)
        whitePoint: 5.0, // Maximum luminance before clipping
        minLuminance: 0.01, // Minimum luminance to prevent over-brightening in dark areas
        averageLuminance: 1.0, // Initial average luminance
      });
      effects.push(this.toneMappingEffect);
    }

    // Only create effect pass if we have effects
    if (effects.length > 0) {
      this.effectPass = new EffectPass(this.camera, ...effects);
      this.composer.addPass(this.effectPass);
    }
  }

  /**
   * Handle dynamic quality change (from adaptive FPS monitoring)
   */
  private handleQualityChange(newConfig: QualityConfig): void {
    this.qualityConfig = newConfig;
    this.targetFps = newConfig.targetFps;
    this.frameInterval = 1000 / this.targetFps;

    // Update bloom intensity if it exists
    if (this.bloomEffect && newConfig.bloomEnabled) {
      this.bloomEffect.intensity = newConfig.bloomIntensity;
    }

    // Pixel ratio is the biggest lever on fragment cost
    this.applyPixelRatio();

    // Backdrop resolution, detail and cadence follow the tier
    this.backdrop.applySettings(this.backdropSettings());
    this.galaxy.applySettings(this.galaxySettings());

    // Drop live volumetric nebulae if the tier no longer allows them
    if (!newConfig.volumetricNebulaEnabled) {
      this.removeEncounters("volumetricNebula");
    }

    // Note: star counts and the PSF shader are fixed at construction;
    // rebuilding them would need a new composer
    if (import.meta.env.DEV) {
      // eslint-disable-next-line no-console
      console.log(`[Starfield] Quality changed to: ${this.qualityManager.getTier()}`);
    }
  }

  private galaxySettings(): HeroGalaxySettings {
    return {
      count: this.qualityConfig.heroGalaxyCount,
      restingReveal: this.qualityConfig.heroGalaxyRestingReveal,
    };
  }

  private handleSurge(event?: Event): void {
    if (this.paused) return;
    if (event && "clientX" in event && "clientY" in event) {
      const pe = event as PointerEvent;
      // Ignore clicks directly on the sky-shift button (which triggers its own full shift)
      const target = pe.target as HTMLElement | null;
      if (target?.closest?.("[data-cosmos-shift], [data-cosmos-toggle]")) return;
      const ndcX = (pe.clientX / window.innerWidth) * 2 - 1;
      const ndcY = -((pe.clientY / window.innerHeight) * 2 - 1);
      this.galaxy.surge(ndcX, ndcY);
      this.warpBoost = Math.min(this.warpBoost + 0.9, 2.2);
      return;
    }
    this.galaxy.surge();
    this.warpBoost = Math.min(this.warpBoost + 1.6, 2.8);
    this.emitCosmosState();
  }

  public shiftFormation(): void {
    this.galaxy.shiftFormation();
    this.warpBoost = 3.2;
    this.createShootingStar();
    if (this.paused) {
      // Advance a beat so the shift is visible even when paused, then resume gently
      this.paused = false;
      this.start();
    }
    this.emitCosmosState();
  }

  public togglePause(): boolean {
    this.paused = !this.paused;
    if (this.paused) {
      this.stop();
    } else {
      this.start();
    }
    this.emitCosmosState();
    return this.paused;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getFormationLabel(): string {
    return this.galaxy.getFormationLabel();
  }

  private emitCosmosState(): void {
    window.dispatchEvent(
      new CustomEvent("cosmos:state", {
        detail: {
          formation: this.galaxy.getFormationLabel(),
          formationId: this.galaxy.getFormationId(),
          paused: this.paused,
        },
      })
    );
  }

  private handlePointerMove(event: PointerEvent): void {
    if (this.paused) return;
    this.galaxy.setPointer(
      (event.clientX / window.innerWidth) * 2 - 1,
      -((event.clientY / window.innerHeight) * 2 - 1)
    );
  }

  private handleVisibilityChange(): void {
    if (document.hidden) {
      this.clock.pause(performance.now());
    } else if (!this.paused) {
      const now = performance.now();
      this.lastTime = now;
      this.clock.start(now);
    }
  }

  private handleReducedMotionChange(event: MediaQueryListEvent): void {
    this.reducedMotion = event.matches;
    if (this.reducedMotion && !this.paused) {
      this.paused = true;
      this.stop();
      this.renderStaticFrame();
      this.emitCosmosState();
    }
  }

  private backdropSettings(): DeepSkySettings {
    return {
      textureWidth: this.qualityConfig.backdropTextureWidth,
      octaves: this.qualityConfig.backdropOctaves,
      updateInterval: this.qualityConfig.backdropUpdateInterval,
      intensity: this.qualityConfig.backdropIntensity,
    };
  }

  private applyPixelRatio(): void {
    const ratio = Math.min(window.devicePixelRatio, this.qualityConfig.pixelRatioLimit);
    this.renderer.setPixelRatio(ratio);
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.layers.forEach((layer) => {
      layer.material.uniforms.uPixelRatio!.value = ratio;
    });
    this.galaxy?.setPixelRatio(ratio);
  }

  /**
   * Remove every live encounter of one type (used when a tier downgrade
   * turns an effect off)
   */
  private removeEncounters(type: CelestialBody["type"]): void {
    for (let i = this.celestialBodies.length - 1; i >= 0; i--) {
      const body = this.celestialBodies[i];
      if (!body || body.type !== type) continue;
      this.disposeObject(body.mesh);
      this.scene.remove(body.mesh);
      this.celestialBodies.splice(i, 1);
    }
    if (type === "volumetricNebula") this.activeEncounters.volumetricNebulae = 0;
  }

  private static randomShootingStarInterval(): number {
    const { min, max } = ENCOUNTER_CONFIG.shootingStarIntervalMs;
    return min + Math.random() * (max - min);
  }

  /**
   * Populate the distance before the first frame so the opening view has
   * galaxies and nebulae in it rather than dots alone
   */
  private seedOpeningScene(): void {
    const { opening } = ENCOUNTER_CONFIG;
    for (let i = 0; i < opening.backgroundGalaxies; i++) this.spawnBackgroundGalaxy();
    for (let i = 0; i < opening.spriteNebulae; i++) this.spawnSpriteNebula();
    if (this.qualityConfig.volumetricNebulaEnabled) {
      for (let i = 0; i < opening.volumetricNebulae; i++) this.spawnVolumetricNebula();
    }
  }

  /**
   * Get a random stellar class based on realistic frequency distribution
   * Returns the spectral class key (O, B, A, F, G, K, M)
   */
  private getRandomStellarClass(): StellarClassKey {
    const roll = Math.random();
    let cumulative = 0;

    for (const [classKey, classData] of Object.entries(STELLAR_CLASSIFICATION) as [
      StellarClassKey,
      StellarClass,
    ][]) {
      cumulative += classData.frequency;
      if (roll < cumulative) {
        return classKey;
      }
    }
    return "G"; // Default to Sun-like if rounding errors
  }

  /**
   * Get star color and brightness based on realistic stellar classification
   * Returns { color, brightness, isRare } for special rendering
   */
  private getRealisticStarProperties(): {
    color: THREE.Color;
    brightness: number;
    stellarClass: StellarClassKey;
    isSupergiant: boolean;
    isRedGiant: boolean;
  } {
    const stellarClass = this.getRandomStellarClass();
    const classData = STELLAR_CLASSIFICATION[stellarClass];
    const colors = classData.colors;
    const baseColor = new THREE.Color(colors[Math.floor(Math.random() * colors.length)]);

    // Check for rare phenomena
    const isSupergiant =
      stellarClass === "O" || stellarClass === "B"
        ? Math.random() < RARE_PHENOMENA.blueSupergiants * 10 // Higher chance for O/B
        : false;

    const isRedGiant =
      stellarClass === "M" || stellarClass === "K"
        ? Math.random() < RARE_PHENOMENA.redGiants
        : false;

    // Calculate brightness with rare phenomenon bonuses
    let brightness = classData.baseBrightness;

    if (isSupergiant) {
      // Blue supergiants are MUCH brighter than typical stars
      brightness *= 3.0 + Math.random() * 2.0;
    }

    if (isRedGiant) {
      // Red giants are larger and brighter than typical red dwarfs
      brightness *= 2.0 + Math.random() * 1.5;
    }

    // Add natural variation (stars of same class vary in brightness)
    brightness *= 0.7 + Math.random() * 0.6;

    return {
      color: baseColor,
      brightness,
      stellarClass,
      isSupergiant,
      isRedGiant,
    };
  }

  /**
   * Legacy method: Get a random star color based on realistic stellar distribution
   */
  private getRandomStarColor(): THREE.Color {
    return this.getRealisticStarProperties().color;
  }

  private createLayers(): void {
    // Particle counts are now driven by quality tier
    const spreadX = 2500;
    const spreadY = 2500;

    // ===========================================================
    // FAR LAYER - Dense backdrop of distant stars (2% parallax)
    // ===========================================================
    const farCount = this.qualityConfig.farStarCount;
    const farZMin = -1500;
    const farZMax = -600;

    const farGeometry = new THREE.BufferGeometry();
    const farPositions = new Float32Array(farCount * 3);
    const farSizes = new Float32Array(farCount);
    const farColorArray = new Float32Array(farCount * 3);
    const farTwinklePhase = new Float32Array(farCount);

    for (let i = 0; i < farCount; i++) {
      const i3 = i * 3;
      farPositions[i3] = (Math.random() - 0.5) * spreadX;
      farPositions[i3 + 1] = (Math.random() - 0.5) * spreadY;
      farPositions[i3 + 2] = farZMin + Math.random() * (farZMax - farZMin);

      // Use realistic stellar classification for color and brightness
      const starProps = this.getRealisticStarProperties();

      // Size is now driven by stellar classification brightness
      // Far layer base sizes are small, but scale with stellar brightness
      const baseSize = 0.2 + Math.random() * 0.3;
      let size = baseSize * starProps.brightness;

      // Rare supergiants get extra size boost
      if (starProps.isSupergiant || starProps.isRedGiant) {
        size *= 1.5;
      }
      farSizes[i] = size;

      farColorArray[i3] = starProps.color.r;
      farColorArray[i3 + 1] = starProps.color.g;
      farColorArray[i3 + 2] = starProps.color.b;

      farTwinklePhase[i] = Math.random() * Math.PI * 2;
    }

    farGeometry.setAttribute("position", new THREE.BufferAttribute(farPositions, 3));
    farGeometry.setAttribute("size", new THREE.BufferAttribute(farSizes, 1));
    farGeometry.setAttribute("color", new THREE.BufferAttribute(farColorArray, 3));
    farGeometry.setAttribute("twinklePhase", new THREE.BufferAttribute(farTwinklePhase, 1));

    const farMaterial = this.createStarMaterial();
    const farPoints = new THREE.Points(farGeometry, farMaterial);
    const farGroup = new THREE.Group();
    farGroup.add(farPoints);
    this.scene.add(farGroup);

    this.layers.push({
      group: farGroup,
      geometry: farGeometry,
      material: farMaterial,
      zMin: farZMin,
      zMax: farZMax,
      parallaxFactor: 0.02,
    });

    // ===========================================================
    // MID LAYER - Medium density stars (5% parallax)
    // ===========================================================
    const midCount = this.qualityConfig.midStarCount;
    const midZMin = -600;
    const midZMax = -150;

    const midGeometry = new THREE.BufferGeometry();
    const midPositions = new Float32Array(midCount * 3);
    const midSizes = new Float32Array(midCount);
    const midColorArray = new Float32Array(midCount * 3);
    const midTwinklePhase = new Float32Array(midCount);

    for (let i = 0; i < midCount; i++) {
      const i3 = i * 3;
      midPositions[i3] = (Math.random() - 0.5) * spreadX;
      midPositions[i3 + 1] = (Math.random() - 0.5) * spreadY;
      midPositions[i3 + 2] = midZMin + Math.random() * (midZMax - midZMin);

      // Use realistic stellar classification for color and brightness
      const starProps = this.getRealisticStarProperties();

      // Mid layer stars are medium sized, scaled by stellar brightness
      const baseSize = 0.5 + Math.random() * 0.5;
      let size = baseSize * starProps.brightness;

      // Supergiants and red giants are significantly larger
      if (starProps.isSupergiant) {
        size *= 2.0;
      } else if (starProps.isRedGiant) {
        size *= 1.8;
      }
      midSizes[i] = size;

      midColorArray[i3] = starProps.color.r;
      midColorArray[i3 + 1] = starProps.color.g;
      midColorArray[i3 + 2] = starProps.color.b;

      midTwinklePhase[i] = Math.random() * Math.PI * 2;
    }

    midGeometry.setAttribute("position", new THREE.BufferAttribute(midPositions, 3));
    midGeometry.setAttribute("size", new THREE.BufferAttribute(midSizes, 1));
    midGeometry.setAttribute("color", new THREE.BufferAttribute(midColorArray, 3));
    midGeometry.setAttribute("twinklePhase", new THREE.BufferAttribute(midTwinklePhase, 1));

    const midMaterial = this.createStarMaterial();
    const midPoints = new THREE.Points(midGeometry, midMaterial);
    const midGroup = new THREE.Group();
    midGroup.add(midPoints);
    this.scene.add(midGroup);

    this.layers.push({
      group: midGroup,
      geometry: midGeometry,
      material: midMaterial,
      zMin: midZMin,
      zMax: midZMax,
      parallaxFactor: 0.05,
    });

    // ===========================================================
    // NEAR LAYER - Bright foreground stars (10% parallax)
    // ===========================================================
    const nearCount = this.qualityConfig.nearStarCount;
    const nearZMin = -150;
    const nearZMax = 20;

    const nearGeometry = new THREE.BufferGeometry();
    const nearPositions = new Float32Array(nearCount * 3);
    const nearSizes = new Float32Array(nearCount);
    const nearColorArray = new Float32Array(nearCount * 3);
    const nearTwinklePhase = new Float32Array(nearCount);

    // Track brightest stars for diffraction spikes
    const brightStars: Array<{
      index: number;
      x: number;
      y: number;
      z: number;
      brightness: number;
      color: THREE.Color;
    }> = [];

    for (let i = 0; i < nearCount; i++) {
      const i3 = i * 3;
      const x = (Math.random() - 0.5) * spreadX;
      const y = (Math.random() - 0.5) * spreadY;
      const z = nearZMin + Math.random() * (nearZMax - nearZMin);
      nearPositions[i3] = x;
      nearPositions[i3 + 1] = y;
      nearPositions[i3 + 2] = z;

      // Use realistic stellar classification for color and brightness
      const starProps = this.getRealisticStarProperties();

      // Near layer stars are larger and more prominent
      const baseSize = 1.0 + Math.random() * 1.0;
      let size = baseSize * starProps.brightness;

      // Supergiants are the most visually striking
      if (starProps.isSupergiant) {
        size *= 2.5;
        // Track for potential diffraction spikes
        brightStars.push({
          index: i,
          x,
          y,
          z,
          brightness: size,
          color: starProps.color,
        });
      } else if (starProps.isRedGiant) {
        size *= 2.0;
        brightStars.push({
          index: i,
          x,
          y,
          z,
          brightness: size,
          color: starProps.color,
        });
      }
      nearSizes[i] = size;

      nearColorArray[i3] = starProps.color.r;
      nearColorArray[i3 + 1] = starProps.color.g;
      nearColorArray[i3 + 2] = starProps.color.b;

      nearTwinklePhase[i] = Math.random() * Math.PI * 2;
    }

    // Store brightest stars for diffraction spike rendering
    this.brightStarsForSpikes = brightStars
      .sort((a, b) => b.brightness - a.brightness)
      .slice(0, 20);

    nearGeometry.setAttribute("position", new THREE.BufferAttribute(nearPositions, 3));
    nearGeometry.setAttribute("size", new THREE.BufferAttribute(nearSizes, 1));
    nearGeometry.setAttribute("color", new THREE.BufferAttribute(nearColorArray, 3));
    nearGeometry.setAttribute("twinklePhase", new THREE.BufferAttribute(nearTwinklePhase, 1));

    const nearMaterial = this.createStarMaterial();
    const nearPoints = new THREE.Points(nearGeometry, nearMaterial);
    const nearGroup = new THREE.Group();
    nearGroup.add(nearPoints);
    this.scene.add(nearGroup);

    this.layers.push({
      group: nearGroup,
      geometry: nearGeometry,
      material: nearMaterial,
      zMin: nearZMin,
      zMax: nearZMax,
      parallaxFactor: 0.1,
    });
  }

  /**
   * Get a random nebula type based on realistic distribution
   */
  private getRandomNebulaType(): NebulaType {
    const roll = Math.random();
    let cumulative = 0;

    for (const [type, probability] of Object.entries(NEBULA_TYPE_DISTRIBUTION)) {
      cumulative += probability;
      if (roll < cumulative) {
        return type as NebulaType;
      }
    }
    return "emission";
  }

  /**
   * Create JWST-inspired nebula patches with realistic structures
   */
  private createNebulae(): void {
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const nebulaCount = isMobile ? 4 : 8;

    for (let i = 0; i < nebulaCount; i++) {
      const nebulaType = this.getRandomNebulaType();
      const nebula = this.createJWSTNebulaSprite(nebulaType);
      nebula.position.set(
        (Math.random() - 0.5) * 1800,
        (Math.random() - 0.5) * 1000,
        CELESTIAL_SPAWN_Z + Math.random() * 1500
      );
      this.scene.add(nebula);
      this.celestialBodies.push({
        mesh: nebula,
        type: "nebula",
        speed: 0.3 + Math.random() * 0.2,
      });
    }
  }

  /**
   * Create volumetric raymarched nebulae (HIGH and ULTRA tiers)
   * Uses sphere meshes with raymarching shaders to render 3D gas clouds
   */
  private createVolumetricNebulae(): void {
    const nebulaCount = 3; // Fewer but more impressive volumetric clouds

    for (let i = 0; i < nebulaCount; i++) {
      const palette = VOLUMETRIC_PALETTES[i % VOLUMETRIC_PALETTES.length];
      if (!palette) continue;
      const nebula = this.createVolumetricNebulaMesh(palette, i);

      // Position in the far background
      nebula.position.set(
        (Math.random() - 0.5) * 1600,
        (Math.random() - 0.5) * 800,
        CELESTIAL_SPAWN_Z + 800 + Math.random() * 1000
      );

      // Random rotation for variety
      nebula.rotation.set(
        Math.random() * Math.PI,
        Math.random() * Math.PI,
        Math.random() * Math.PI
      );

      this.scene.add(nebula);
      this.celestialBodies.push({
        mesh: nebula,
        type: "nebula",
        speed: 0.15 + Math.random() * 0.1, // Slow, majestic movement
      });
    }
  }

  /**
   * Create a single volumetric nebula mesh with raymarching shader
   */
  private createVolumetricNebulaMesh(
    palette: { primary: THREE.Color; secondary: THREE.Color; tertiary: THREE.Color },
    seed: number
  ): THREE.Mesh {
    // Large sphere geometry for the nebula bounds
    const geometry = new THREE.SphereGeometry(400, 32, 32);

    // Volumetric raymarching shader
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPrimaryColor: { value: palette.primary },
        uSecondaryColor: { value: palette.secondary },
        uTertiaryColor: { value: palette.tertiary },
        uSeed: { value: seed * 123.456 },
        uDensity: { value: 0.4 + Math.random() * 0.3 },
        uCameraPos: { value: new THREE.Vector3() },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        varying vec3 vLocalPos;

        void main() {
          vLocalPos = position;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uPrimaryColor;
        uniform vec3 uSecondaryColor;
        uniform vec3 uTertiaryColor;
        uniform float uSeed;
        uniform float uDensity;
        uniform vec3 uCameraPos;

        varying vec3 vWorldPos;
        varying vec3 vLocalPos;

        // === 3D NOISE FUNCTIONS ===
        // Hash function for pseudo-random values
        vec3 hash33(vec3 p) {
          p = vec3(
            dot(p, vec3(127.1, 311.7, 74.7)),
            dot(p, vec3(269.5, 183.3, 246.1)),
            dot(p, vec3(113.5, 271.9, 124.6))
          );
          return -1.0 + 2.0 * fract(sin(p + uSeed) * 43758.5453123);
        }

        // Gradient noise (smoother than value noise)
        float gnoise(vec3 p) {
          vec3 i = floor(p);
          vec3 f = fract(p);
          vec3 u = f * f * (3.0 - 2.0 * f);

          return mix(
            mix(
              mix(dot(hash33(i + vec3(0,0,0)), f - vec3(0,0,0)),
                  dot(hash33(i + vec3(1,0,0)), f - vec3(1,0,0)), u.x),
              mix(dot(hash33(i + vec3(0,1,0)), f - vec3(0,1,0)),
                  dot(hash33(i + vec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
            mix(
              mix(dot(hash33(i + vec3(0,0,1)), f - vec3(0,0,1)),
                  dot(hash33(i + vec3(1,0,1)), f - vec3(1,0,1)), u.x),
              mix(dot(hash33(i + vec3(0,1,1)), f - vec3(0,1,1)),
                  dot(hash33(i + vec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
        }

        // Fractal Brownian Motion for cloud-like structures
        float fbm(vec3 p) {
          float value = 0.0;
          float amplitude = 0.5;
          float frequency = 1.0;
          // 4 octaves for detail without killing performance
          for (int i = 0; i < 4; i++) {
            value += amplitude * gnoise(p * frequency);
            amplitude *= 0.5;
            frequency *= 2.0;
          }
          return value;
        }

        // === NEBULA DENSITY FUNCTION ===
        float nebulaDensity(vec3 p) {
          // Normalize position to unit sphere
          vec3 np = p / 400.0;

          // Base spherical falloff
          float sphereFalloff = 1.0 - length(np);
          if (sphereFalloff < 0.0) return 0.0;

          // Large-scale structure (wisps and filaments)
          float largeNoise = fbm(np * 2.0 + uTime * 0.02);

          // Medium detail
          float medNoise = fbm(np * 4.0 - uTime * 0.03) * 0.5;

          // Fine turbulence
          float fineNoise = gnoise(np * 8.0 + uTime * 0.05) * 0.25;

          // Combine noise layers
          float totalNoise = largeNoise + medNoise + fineNoise;

          // Create wispy, non-uniform structure
          float density = sphereFalloff * (0.5 + totalNoise * 0.8);
          density = pow(max(density, 0.0), 1.5); // Sharpen edges

          return density * uDensity;
        }

        // === MAIN RAYMARCHING ===
        void main() {
          // Ray direction from camera through fragment
          vec3 rayDir = normalize(vWorldPos - uCameraPos);
          vec3 rayOrigin = vLocalPos;

          // Raymarch parameters
          const int MAX_STEPS = 32;
          const float STEP_SIZE = 25.0;

          vec3 accumulatedColor = vec3(0.0);
          float accumulatedAlpha = 0.0;

          // Interleaved hash jitter removes raymarching slice banding cleanly
          float rayJitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          vec3 currentPos = rayOrigin + rayDir * (STEP_SIZE * rayJitter);

          for (int i = 0; i < MAX_STEPS; i++) {
            float density = nebulaDensity(currentPos);

            if (density > 0.01) {
              // Sample position for color variation
              vec3 sampleP = currentPos / 400.0;
              float colorNoise = gnoise(sampleP * 3.0 + uSeed);

              // Blend between three colors based on noise and position
              vec3 nebulaColor;
              if (colorNoise < -0.2) {
                nebulaColor = uPrimaryColor;
              } else if (colorNoise < 0.2) {
                nebulaColor = mix(uPrimaryColor, uSecondaryColor, (colorNoise + 0.2) / 0.4);
              } else {
                nebulaColor = mix(uSecondaryColor, uTertiaryColor, (colorNoise - 0.2) / 0.8);
              }

              // Add subtle emission glow at high density
              float emission = smoothstep(0.3, 0.6, density) * 0.3;
              nebulaColor += emission;

              // Front-to-back compositing
              float stepAlpha = density * 0.15;
              accumulatedColor += nebulaColor * stepAlpha * (1.0 - accumulatedAlpha);
              accumulatedAlpha += stepAlpha * (1.0 - accumulatedAlpha);

              // Early exit if opaque enough
              if (accumulatedAlpha > 0.95) break;
            }

            currentPos += rayDir * STEP_SIZE;

            // Exit if we've left the sphere bounds
            if (length(currentPos) > 420.0) break;
          }

          // Edge fade for smooth blending with scene
          float edgeFade = smoothstep(0.0, 0.15, accumulatedAlpha);

          gl_FragColor = vec4(accumulatedColor, accumulatedAlpha * edgeFade * 0.7);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.BackSide, // Render inside of sphere
    });

    // Store material reference for animation updates
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.volumetricMaterial = material;

    return mesh;
  }

  /**
   * Create JWST-style nebula with type-specific appearance
   * Based on actual telescope imagery of different nebula types
   */
  private createJWSTNebulaSprite(nebulaType: NebulaType): THREE.Group {
    const nebulaGroup = new THREE.Group();
    const noise = new SimplexNoise(Math.random());
    const baseSize = 350 + Math.random() * 250;

    // Get colors based on nebula type
    const { primaryColor, secondaryColor, tertiaryColor } = this.getNebulaColors(nebulaType);

    // Layer count varies by type
    const layerCount = nebulaType === "planetary" ? 2 : 4;

    for (let layer = 0; layer < layerCount; layer++) {
      const canvas = document.createElement("canvas");
      const resolution = 256;
      canvas.width = resolution;
      canvas.height = resolution;
      const ctx = canvas.getContext("2d")!;

      const imageData = ctx.createImageData(resolution, resolution);
      const data = imageData.data;

      const centerX = resolution / 2;
      const centerY = resolution / 2;

      for (let y = 0; y < resolution; y++) {
        for (let x = 0; x < resolution; x++) {
          const dx = x - centerX;
          const dy = y - centerY;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const angle = Math.atan2(dy, dx);
          const normalizedDist = dist / (resolution / 2);

          let r = 0,
            g = 0,
            b = 0,
            alpha = 0;

          switch (nebulaType) {
            case "emission":
              // H-alpha dominated emission nebula with ionization fronts
              [r, g, b, alpha] = this.renderEmissionNebula(
                noise,
                x,
                y,
                normalizedDist,
                layer,
                primaryColor,
                secondaryColor
              );
              break;

            case "starForming":
              // Carina-style star forming region with bright edges and dark dust
              [r, g, b, alpha] = this.renderStarFormingNebula(
                noise,
                x,
                y,
                normalizedDist,
                angle,
                layer,
                primaryColor,
                secondaryColor,
                tertiaryColor
              );
              break;

            case "reflection":
              // Blue reflection nebula from scattered starlight
              [r, g, b, alpha] = this.renderReflectionNebula(
                noise,
                x,
                y,
                normalizedDist,
                layer,
                primaryColor
              );
              break;

            case "planetary":
              // Ring-shaped planetary nebula (dying star remnant)
              [r, g, b, alpha] = this.renderPlanetaryNebula(
                noise,
                x,
                y,
                normalizedDist,
                angle,
                layer,
                primaryColor,
                secondaryColor
              );
              break;

            case "pillars":
              // Pillars of Creation style dust columns
              [r, g, b, alpha] = this.renderPillarNebula(
                noise,
                x,
                y,
                normalizedDist,
                angle,
                layer,
                primaryColor,
                secondaryColor
              );
              break;
          }

          const idx = (y * resolution + x) * 4;
          data[idx] = Math.min(255, r);
          data[idx + 1] = Math.min(255, g);
          data[idx + 2] = Math.min(255, b);
          data[idx + 3] = Math.min(255, alpha);
        }
      }

      ctx.putImageData(imageData, 0, 0);

      const texture = new THREE.CanvasTexture(canvas);
      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const sprite = new THREE.Sprite(material);
      const layerScale = baseSize * (1 + layer * 0.25);
      const aspectRatio = nebulaType === "pillars" ? 1.5 : 0.8 + Math.random() * 0.4;
      sprite.scale.set(layerScale, layerScale * aspectRatio, 1);

      sprite.position.z = (layer - layerCount / 2) * 15;
      sprite.position.x = (Math.random() - 0.5) * 30;
      sprite.position.y = (Math.random() - 0.5) * 20;

      nebulaGroup.add(sprite);
    }

    return nebulaGroup;
  }

  /**
   * Get appropriate colors for each nebula type
   */
  private getNebulaColors(nebulaType: NebulaType): {
    primaryColor: THREE.Color;
    secondaryColor: THREE.Color;
    tertiaryColor: THREE.Color;
  } {
    switch (nebulaType) {
      case "emission":
        return {
          primaryColor: new THREE.Color(NEBULA_COLORS.hydrogenAlpha),
          secondaryColor: new THREE.Color(NEBULA_COLORS.nitrogenII),
          tertiaryColor: new THREE.Color(NEBULA_COLORS.oxygenIII),
        };
      case "starForming":
        return {
          primaryColor: new THREE.Color(NEBULA_COLORS.sulfurII),
          secondaryColor: new THREE.Color(NEBULA_COLORS.oxygenIII),
          tertiaryColor: new THREE.Color(NEBULA_COLORS.hydrogenAlpha),
        };
      case "reflection":
        return {
          primaryColor: new THREE.Color(NEBULA_COLORS.reflection),
          secondaryColor: new THREE.Color(0x6699dd),
          tertiaryColor: new THREE.Color(0x88aaee),
        };
      case "planetary":
        return {
          primaryColor: new THREE.Color(NEBULA_COLORS.oxygenIII),
          secondaryColor: new THREE.Color(NEBULA_COLORS.hydrogenAlpha),
          tertiaryColor: new THREE.Color(0xffffff),
        };
      case "pillars":
        return {
          primaryColor: new THREE.Color(NEBULA_COLORS.pillarsOfCreation),
          secondaryColor: new THREE.Color(NEBULA_COLORS.sulfurII),
          tertiaryColor: new THREE.Color(NEBULA_COLORS.oxygenIII),
        };
    }
  }

  /**
   * Render emission nebula - H-alpha dominated with ionization fronts
   */
  private renderEmissionNebula(
    noise: SimplexNoise,
    x: number,
    y: number,
    normalizedDist: number,
    layer: number,
    primary: THREE.Color,
    secondary: THREE.Color
  ): [number, number, number, number] {
    const noiseScale = 0.015 + layer * 0.005;
    const noiseVal = noise.fbm(x * noiseScale, y * noiseScale, 5);

    // Radial falloff with noise modulation
    let alpha = Math.max(0, 1 - normalizedDist * 1.2);
    alpha *= Math.pow((noiseVal + 1) / 2, 1.2);

    // Create filamentary structure
    const filament = noise.noise2D(x * 0.04, y * 0.04);
    alpha *= 0.7 + Math.abs(filament) * 0.6;

    // Blend colors based on position
    const colorMix = (noiseVal + 1) / 2;
    const r = (primary.r * colorMix + secondary.r * (1 - colorMix)) * 255;
    const g = (primary.g * colorMix + secondary.g * (1 - colorMix)) * 255;
    const b = (primary.b * colorMix + secondary.b * (1 - colorMix)) * 255;

    return [r, g, b, alpha * 50 * (1 - layer * 0.15)];
  }

  /**
   * Render star-forming nebula - Carina-style with bright ionization edges
   */
  private renderStarFormingNebula(
    noise: SimplexNoise,
    x: number,
    y: number,
    normalizedDist: number,
    angle: number,
    layer: number,
    primary: THREE.Color,
    secondary: THREE.Color,
    tertiary: THREE.Color
  ): [number, number, number, number] {
    const noiseScale = 0.012;

    // Create "cosmic cliffs" - sharp edges where ionization fronts meet dust
    const cliffNoise = noise.fbm(x * noiseScale * 2, y * noiseScale, 4);
    const edgeFactor = Math.abs(cliffNoise);

    // Base structure
    let alpha = Math.max(0, 1 - normalizedDist * 1.3);
    alpha *= Math.pow((noise.fbm(x * noiseScale, y * noiseScale, 5) + 1) / 2, 1.0);

    // Bright edges (ionization fronts)
    const edgeBrightness = edgeFactor > 0.3 ? (edgeFactor - 0.3) * 2 : 0;

    // Color varies: orange dust, teal ionization, red hydrogen
    let color: THREE.Color;
    if (edgeFactor > 0.4) {
      color = secondary; // Teal ionization edge
    } else if (cliffNoise > 0) {
      color = primary; // Orange/sulfur
    } else {
      color = tertiary; // Red hydrogen
    }

    const r = color.r * 255 * (1 + edgeBrightness * 0.5);
    const g = color.g * 255 * (1 + edgeBrightness * 0.3);
    const b = color.b * 255 * (1 + edgeBrightness * 0.3);

    return [r, g, b, alpha * 55 * (1 - layer * 0.12)];
  }

  /**
   * Render reflection nebula - blue scattered starlight
   */
  private renderReflectionNebula(
    noise: SimplexNoise,
    x: number,
    y: number,
    normalizedDist: number,
    layer: number,
    primary: THREE.Color
  ): [number, number, number, number] {
    const noiseScale = 0.018 + layer * 0.008;
    const noiseVal = noise.fbm(x * noiseScale, y * noiseScale, 4);

    // Softer, more diffuse structure than emission nebulae
    let alpha = Math.max(0, 1 - normalizedDist * 1.1);
    alpha *= Math.pow((noiseVal + 1) / 2, 0.8);

    // Subtle brightness variations
    const brightness = 0.8 + noiseVal * 0.3;

    const r = primary.r * 255 * brightness;
    const g = primary.g * 255 * brightness;
    const b = primary.b * 255 * brightness;

    return [r, g, b, alpha * 40 * (1 - layer * 0.2)];
  }

  /**
   * Render planetary nebula - ring-shaped dying star remnant
   */
  private renderPlanetaryNebula(
    noise: SimplexNoise,
    _x: number,
    _y: number,
    normalizedDist: number,
    angle: number,
    layer: number,
    primary: THREE.Color,
    secondary: THREE.Color
  ): [number, number, number, number] {
    // Smooth Gaussian shell without seam discontinuity (sample noise on unit circle)
    const ringRadius = 0.38 + layer * 0.14;
    const ringWidth = 0.13;
    const ringDelta = (normalizedDist - ringRadius) / ringWidth;
    let alpha = Math.exp(-ringDelta * ringDelta * 1.4);

    // Seamless angular turbulence
    const nx = Math.cos(angle) * 1.8;
    const ny = Math.sin(angle) * 1.8;
    const noiseVal = noise.fbm(nx + layer * 2.1, ny + normalizedDist * 2.2, 3);
    alpha *= 0.65 + noiseVal * 0.35;

    // Soft outer radial falloff so sprite edges vanish cleanly
    alpha *= Math.max(0, 1 - Math.pow(normalizedDist, 2.2));

    // Delicate central white-dwarf glow
    const coreGlow = Math.exp(-normalizedDist * normalizedDist * 140) * 1.1;
    alpha += coreGlow;

    const colorMix = Math.min(1, Math.max(0, normalizedDist));
    const r = (primary.r * (1 - colorMix) + secondary.r * colorMix) * 255;
    const g = (primary.g * (1 - colorMix) + secondary.g * colorMix) * 255;
    const b = (primary.b * (1 - colorMix) + secondary.b * colorMix) * 255;

    return [r, g, b, Math.max(0, alpha * 55)];
  }

  /**
   * Render pillar nebula - soft organic cosmic dust plumes with ionized rims
   */
  private renderPillarNebula(
    noise: SimplexNoise,
    x: number,
    y: number,
    normalizedDist: number,
    _angle: number,
    layer: number,
    primary: THREE.Color,
    secondary: THREE.Color
  ): [number, number, number, number] {
    const resolution = 256;
    const normalizedY = y / resolution;
    const normalizedX = x / resolution;

    // Domain-warped organic plumes instead of hard periodic vertical ribs
    const warpX = noise.fbm(normalizedX * 3.0 + layer, normalizedY * 2.5, 3) * 0.25;
    const warpY = noise.fbm(normalizedX * 2.5, normalizedY * 3.0 - layer, 3) * 0.25;
    const plume = noise.fbm((normalizedX + warpX) * 4.2, (normalizedY + warpY) * 2.4, 4);

    // Gentle radial envelope so plumes dissolve softly on all sides
    const radialFade = Math.exp(-normalizedDist * normalizedDist * 2.6);
    const verticalBias = 0.45 + 0.55 * (1 - normalizedY * 0.5);
    const density = Math.max(0, (plume + 0.35) / 1.35) * radialFade * verticalBias;
    const rim = Math.max(0, 1 - Math.abs(plume - 0.15) * 4.0) * radialFade;

    const colorMix = Math.min(1, rim * 0.85);
    const r = (primary.r * (1 - colorMix) + secondary.r * colorMix) * 255 * (1 + rim * 0.35);
    const g = (primary.g * (1 - colorMix) + secondary.g * colorMix) * 255 * (1 + rim * 0.35);
    const b = (primary.b * (1 - colorMix) + secondary.b * colorMix) * 255 * (1 + rim * 0.35);

    return [r, g, b, Math.max(0, (density * 0.85 + rim * 0.3) * 62 * (1 - layer * 0.14))];
  }

  /**
   * Galaxy type distribution based on observations
   * Hubble classification: E (elliptical), S (spiral), SB (barred spiral), Irr (irregular)
   */
  private getRandomGalaxyType(): "spiral" | "elliptical" | "edgeOn" | "irregular" {
    const roll = Math.random();
    if (roll < 0.45) return "spiral"; // 45% - Most visible galaxies
    if (roll < 0.7) return "elliptical"; // 25% - Smooth featureless
    if (roll < 0.9) return "edgeOn"; // 20% - Dramatic edge-on view
    return "irregular"; // 10% - Chaotic/merged
  }

  /**
   * Create planets and varied galaxy types
   */
  private createCelestialBodies(): void {
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const planetCount = isMobile ? 4 : 8;
    const galaxyCount = isMobile ? 3 : 6;

    // Create planets
    for (let i = 0; i < planetCount; i++) {
      const planet = this.createPlanet();
      planet.position.set(
        (Math.random() - 0.5) * 1200,
        (Math.random() - 0.5) * 600,
        CELESTIAL_SPAWN_Z + Math.random() * 1800
      );
      this.scene.add(planet);
      this.celestialBodies.push({
        mesh: planet,
        type: "planet",
        speed: 0.5 + Math.random() * 0.3,
      });
    }

    // Create varied galaxy types
    for (let i = 0; i < galaxyCount; i++) {
      const galaxyType = this.getRandomGalaxyType();
      let galaxy: THREE.Group;

      switch (galaxyType) {
        case "spiral":
          galaxy = this.createSpiralGalaxy();
          break;
        case "elliptical":
          galaxy = this.createEllipticalGalaxy();
          break;
        case "edgeOn":
          galaxy = this.createEdgeOnGalaxy();
          break;
        case "irregular":
          galaxy = this.createIrregularGalaxy();
          break;
      }

      galaxy.position.set(
        (Math.random() - 0.5) * 1500,
        (Math.random() - 0.5) * 800,
        CELESTIAL_SPAWN_Z - 500 + Math.random() * 1200
      );
      this.scene.add(galaxy);
      this.celestialBodies.push({
        mesh: galaxy,
        type: "galaxy",
        speed: 0.25 + Math.random() * 0.15,
        rotationSpeed: galaxyType === "elliptical" ? 0.0001 : 0.0005 + Math.random() * 0.0005,
      });
    }
  }

  /**
   * Create an enhanced procedural planet with texture and atmosphere
   */
  private createPlanet(): THREE.Group {
    const planetGroup = new THREE.Group();
    const size = 5 + Math.random() * 15;
    const noise = new SimplexNoise(Math.random());

    // Planet type determines appearance
    const planetType = Math.random();
    let baseColor: THREE.Color;
    let secondaryColor: THREE.Color;
    let atmosphereColor: THREE.Color;
    let isGasGiant = false;

    if (planetType < 0.3) {
      // Rocky/terrestrial planet
      baseColor = new THREE.Color(0x8b6914);
      secondaryColor = new THREE.Color(0x5a4a2a);
      atmosphereColor = new THREE.Color(0x8899aa);
    } else if (planetType < 0.5) {
      // Icy/oceanic planet
      baseColor = new THREE.Color(0x4a7a9a);
      secondaryColor = new THREE.Color(0x2a4a6a);
      atmosphereColor = new THREE.Color(0x6699cc);
    } else if (planetType < 0.7) {
      // Volcanic planet
      baseColor = new THREE.Color(0x6a3a1a);
      secondaryColor = new THREE.Color(0x1a0a0a);
      atmosphereColor = new THREE.Color(0xff6633);
    } else {
      // Gas giant
      isGasGiant = true;
      baseColor = new THREE.Color(0xd4a574);
      secondaryColor = new THREE.Color(0x8b6914);
      atmosphereColor = new THREE.Color(0xffcc88);
    }

    // Generate procedural planet texture
    const textureSize = 512;
    const canvas = document.createElement("canvas");
    canvas.width = textureSize;
    canvas.height = textureSize / 2; // Equirectangular mapping
    const ctx = canvas.getContext("2d")!;

    const imageData = ctx.createImageData(canvas.width, canvas.height);
    const data = imageData.data;

    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const u = x / canvas.width;
        const v = y / canvas.height;

        // Convert to spherical coordinates for seamless wrapping
        const theta = u * Math.PI * 2;
        const phi = v * Math.PI;

        // Sample 3D coordinates on sphere
        const nx = Math.sin(phi) * Math.cos(theta);
        const ny = Math.sin(phi) * Math.sin(theta);
        const nz = Math.cos(phi);

        // Multi-octave noise for terrain
        let noiseValue = 0;
        if (isGasGiant) {
          // Horizontal bands for gas giants
          noiseValue = noise.fbm(nx * 2 + nz * 2, ny * 8, 4);
          noiseValue += Math.sin(v * Math.PI * 12) * 0.3;
        } else {
          // Continent-like features
          noiseValue = noise.fbm(nx * 3, ny * 3 + nz * 3, 6);
        }

        noiseValue = (noiseValue + 1) / 2; // Normalize to 0-1

        // Blend colors based on noise
        const r = Math.floor(
          baseColor.r * 255 * noiseValue + secondaryColor.r * 255 * (1 - noiseValue)
        );
        const g = Math.floor(
          baseColor.g * 255 * noiseValue + secondaryColor.g * 255 * (1 - noiseValue)
        );
        const b = Math.floor(
          baseColor.b * 255 * noiseValue + secondaryColor.b * 255 * (1 - noiseValue)
        );

        const idx = (y * canvas.width + x) * 4;
        data[idx] = Math.min(255, r);
        data[idx + 1] = Math.min(255, g);
        data[idx + 2] = Math.min(255, b);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;

    // Planet mesh with procedural texture
    const geometry = new THREE.SphereGeometry(size, 48, 48);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
    });
    const planet = new THREE.Mesh(geometry, material);
    planetGroup.add(planet);

    // Atmosphere with Fresnel glow effect
    const atmosphereGeometry = new THREE.SphereGeometry(size * 1.08, 32, 32);
    const atmosphereMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: atmosphereColor },
        uIntensity: { value: 0.6 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vPosition;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vPosition = (modelViewMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uIntensity;
        varying vec3 vNormal;
        varying vec3 vPosition;
        void main() {
          // Fresnel effect - glow at edges
          vec3 viewDir = normalize(-vPosition);
          float fresnel = pow(1.0 - abs(dot(viewDir, vNormal)), 3.0);
          gl_FragColor = vec4(uColor, fresnel * uIntensity);
        }
      `,
      transparent: true,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const atmosphere = new THREE.Mesh(atmosphereGeometry, atmosphereMaterial);
    planetGroup.add(atmosphere);

    // Cloud layer for gas giants
    if (isGasGiant && Math.random() > 0.3) {
      const cloudCanvas = document.createElement("canvas");
      cloudCanvas.width = 256;
      cloudCanvas.height = 128;
      const cloudCtx = cloudCanvas.getContext("2d")!;
      const cloudNoise = new SimplexNoise(Math.random());

      const cloudData = cloudCtx.createImageData(256, 128);
      for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 256; x++) {
          const u = x / 256;
          const v = y / 128;
          const cloudVal = cloudNoise.fbm(u * 6, v * 3, 4);
          const alpha = Math.max(0, cloudVal * 150);
          const idx = (y * 256 + x) * 4;
          cloudData.data[idx] = 255;
          cloudData.data[idx + 1] = 255;
          cloudData.data[idx + 2] = 255;
          cloudData.data[idx + 3] = alpha;
        }
      }
      cloudCtx.putImageData(cloudData, 0, 0);

      const cloudTexture = new THREE.CanvasTexture(cloudCanvas);
      cloudTexture.wrapS = THREE.RepeatWrapping;
      const cloudGeometry = new THREE.SphereGeometry(size * 1.02, 32, 32);
      const cloudMaterial = new THREE.MeshBasicMaterial({
        map: cloudTexture,
        transparent: true,
        opacity: 0.4,
        depthWrite: false,
      });
      const clouds = new THREE.Mesh(cloudGeometry, cloudMaterial);
      planetGroup.add(clouds);
    }

    return planetGroup;
  }

  /**
   * Create a 3D volumetric spiral galaxy with particle system
   */
  private createSpiralGalaxy(): THREE.Group {
    const galaxyGroup = new THREE.Group();
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    // Galaxy parameters
    const particleCount = isMobile ? 2000 : 5000;
    const armCount = 2 + Math.floor(Math.random() * 2);
    const galaxyRadius = 60 + Math.random() * 40;
    const diskThickness = 3 + Math.random() * 2;

    // Create particle system for galaxy stars
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const sizes = new Float32Array(particleCount);

    // Galaxy color palette
    const coreColor = new THREE.Color(0xfffaf0); // Warm white core
    const armColorInner = new THREE.Color(0xffcc88); // Orange/yellow near core
    const armColorOuter = new THREE.Color(0x6688ff); // Blue at outer arms
    const dustColor = new THREE.Color(0xff8866); // Reddish dust lanes

    for (let i = 0; i < particleCount; i++) {
      // Determine which arm this star belongs to
      const arm = Math.floor(Math.random() * armCount);
      const armAngle = (arm * Math.PI * 2) / armCount;

      // Position along the arm (0 = center, 1 = edge)
      const t = Math.pow(Math.random(), 0.7); // Concentrate stars toward center
      const radius = t * galaxyRadius;

      // Logarithmic spiral with randomness
      const spiralTightness = 3 + Math.random() * 2;
      const angle = armAngle + t * Math.PI * spiralTightness;

      // Add scatter to arm
      const scatter = (1 - t * 0.5) * 8;

      positions[i * 3] = Math.cos(angle) * radius + (Math.random() - 0.5) * scatter;
      positions[i * 3 + 1] = (Math.random() - 0.5) * diskThickness * (1 - t * 0.7);
      positions[i * 3 + 2] = Math.sin(angle) * radius + (Math.random() - 0.5) * scatter;

      // Color varies from warm core to blue arms
      const colorMix = t;
      const starColor = new THREE.Color();

      if (t < 0.1) {
        // Core region - bright warm white
        starColor.copy(coreColor);
      } else if (Math.random() > 0.9) {
        // Occasional red/orange stars
        starColor.copy(dustColor);
      } else {
        // Gradient from inner to outer
        starColor.lerpColors(armColorInner, armColorOuter, colorMix);
      }

      colors[i * 3] = starColor.r;
      colors[i * 3 + 1] = starColor.g;
      colors[i * 3 + 2] = starColor.b;

      // Size varies - larger near core
      sizes[i] = (1 - t * 0.7) * (0.5 + Math.random() * 1.5);
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

    // Shader material for galaxy particles
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: `
        attribute float size;
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (150.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;

          float alpha = 1.0 - smoothstep(0.0, 0.5, dist);
          gl_FragColor = vec4(vColor, alpha * 0.8);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const particles = new THREE.Points(geometry, material);
    galaxyGroup.add(particles);

    // Add bright galactic core sprite
    const coreCanvas = document.createElement("canvas");
    coreCanvas.width = 128;
    coreCanvas.height = 128;
    const coreCtx = coreCanvas.getContext("2d")!;

    const coreGradient = coreCtx.createRadialGradient(64, 64, 0, 64, 64, 64);
    coreGradient.addColorStop(0, "rgba(255, 255, 255, 1)");
    coreGradient.addColorStop(0.1, "rgba(255, 250, 230, 0.9)");
    coreGradient.addColorStop(0.3, "rgba(255, 220, 180, 0.5)");
    coreGradient.addColorStop(0.6, "rgba(255, 180, 120, 0.2)");
    coreGradient.addColorStop(1, "rgba(255, 150, 100, 0)");

    coreCtx.fillStyle = coreGradient;
    coreCtx.fillRect(0, 0, 128, 128);

    const coreTexture = new THREE.CanvasTexture(coreCanvas);
    const coreMaterial = new THREE.SpriteMaterial({
      map: coreTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreSprite = new THREE.Sprite(coreMaterial);
    coreSprite.scale.set(galaxyRadius * 0.4, galaxyRadius * 0.4, 1);
    galaxyGroup.add(coreSprite);

    // Tilt galaxy for more interesting view
    galaxyGroup.rotation.x = Math.random() * 0.5 - 0.25;
    galaxyGroup.rotation.z = Math.random() * Math.PI * 2;

    return galaxyGroup;
  }

  /**
   * Create an elliptical galaxy - smooth, featureless collection of old stars
   * Hubble classification E0 (spherical) to E7 (elongated)
   */
  private createEllipticalGalaxy(): THREE.Group {
    const galaxyGroup = new THREE.Group();
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    const particleCount = isMobile ? 1500 : 3500;
    const galaxyRadius = 40 + Math.random() * 30;

    // Ellipticity: 0 = spherical (E0), 0.7 = very elongated (E7)
    const ellipticity = Math.random() * 0.7;
    const stretchFactor = 1 - ellipticity;

    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const sizes = new Float32Array(particleCount);

    // Elliptical galaxies are dominated by old, orange/red stars
    const coreColor = new THREE.Color(0xfff8e8);
    const outerColor = new THREE.Color(0xffaa66);

    for (let i = 0; i < particleCount; i++) {
      // De Vaucouleurs profile: density falls off as r^(1/4)
      const r = Math.pow(Math.random(), 0.25) * galaxyRadius;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      // Apply ellipticity (stretch along one axis)
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * stretchFactor;
      positions[i * 3 + 2] = r * Math.cos(phi);

      // Color gradient from bright core to dim outer
      const normalizedR = r / galaxyRadius;
      const starColor = new THREE.Color();
      starColor.lerpColors(coreColor, outerColor, normalizedR);

      colors[i * 3] = starColor.r;
      colors[i * 3 + 1] = starColor.g;
      colors[i * 3 + 2] = starColor.b;

      // Stars are brighter toward center
      sizes[i] = (1 - normalizedR * 0.6) * (0.4 + Math.random() * 1.0);
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: `
        attribute float size;
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (150.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;

          float alpha = 1.0 - smoothstep(0.0, 0.5, dist);
          gl_FragColor = vec4(vColor, alpha * 0.7);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const particles = new THREE.Points(geometry, material);
    galaxyGroup.add(particles);

    // Add diffuse core glow
    const coreCanvas = document.createElement("canvas");
    coreCanvas.width = 128;
    coreCanvas.height = 128;
    const coreCtx = coreCanvas.getContext("2d")!;

    const coreGradient = coreCtx.createRadialGradient(64, 64, 0, 64, 64, 64);
    coreGradient.addColorStop(0, "rgba(255, 248, 232, 0.9)");
    coreGradient.addColorStop(0.3, "rgba(255, 220, 180, 0.4)");
    coreGradient.addColorStop(0.7, "rgba(255, 180, 140, 0.1)");
    coreGradient.addColorStop(1, "rgba(255, 150, 100, 0)");

    coreCtx.fillStyle = coreGradient;
    coreCtx.fillRect(0, 0, 128, 128);

    const coreTexture = new THREE.CanvasTexture(coreCanvas);
    const coreMaterial = new THREE.SpriteMaterial({
      map: coreTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreSprite = new THREE.Sprite(coreMaterial);
    coreSprite.scale.set(galaxyRadius * 0.6, galaxyRadius * 0.6 * stretchFactor, 1);
    galaxyGroup.add(coreSprite);

    // Random rotation
    galaxyGroup.rotation.x = Math.random() * Math.PI;
    galaxyGroup.rotation.z = Math.random() * Math.PI * 2;

    return galaxyGroup;
  }

  /**
   * Create an edge-on spiral galaxy with visible dust lane
   * Iconic view showing the thin disk and dark equatorial band
   */
  private createEdgeOnGalaxy(): THREE.Group {
    const galaxyGroup = new THREE.Group();
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    const particleCount = isMobile ? 2000 : 4000;
    const galaxyRadius = 50 + Math.random() * 30;
    const diskThickness = 2 + Math.random() * 2;

    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const sizes = new Float32Array(particleCount);

    // Edge-on galaxies show warm core, blue disk edges
    const coreColor = new THREE.Color(0xfff0d0);
    const diskColor = new THREE.Color(0x8899cc);
    const dustColor = new THREE.Color(0x443322); // Dark dust lane

    for (let i = 0; i < particleCount; i++) {
      // Create thin disk structure
      const r = Math.pow(Math.random(), 0.5) * galaxyRadius;
      const angle = Math.random() * Math.PI * 2;

      // Thin disk - most stars close to plane
      const heightVariation = Math.pow(Math.random(), 3) * diskThickness;
      const height = (Math.random() > 0.5 ? 1 : -1) * heightVariation;

      positions[i * 3] = r * Math.cos(angle);
      positions[i * 3 + 1] = height;
      positions[i * 3 + 2] = 0; // Seen edge-on

      // Calculate position for coloring
      const normalizedR = r / galaxyRadius;
      const normalizedHeight = Math.abs(height) / diskThickness;

      // Dust lane obscures stars near the plane
      const inDustLane = normalizedHeight < 0.3 && normalizedR > 0.1;

      let starColor = new THREE.Color();
      if (inDustLane && Math.random() > 0.3) {
        // Some stars visible through dust, dimmed
        starColor.copy(dustColor);
        sizes[i] = 0.2 + Math.random() * 0.3;
      } else {
        // Normal star coloring - orange core to blue disk
        starColor.lerpColors(coreColor, diskColor, normalizedR);
        sizes[i] = (1 - normalizedR * 0.5) * (0.4 + Math.random() * 1.2);
      }

      colors[i * 3] = starColor.r;
      colors[i * 3 + 1] = starColor.g;
      colors[i * 3 + 2] = starColor.b;
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: `
        attribute float size;
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (150.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;

          float alpha = 1.0 - smoothstep(0.0, 0.5, dist);
          gl_FragColor = vec4(vColor, alpha * 0.8);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const particles = new THREE.Points(geometry, material);
    galaxyGroup.add(particles);

    // Add central bulge sprite
    const bulgeCanvas = document.createElement("canvas");
    bulgeCanvas.width = 128;
    bulgeCanvas.height = 128;
    const bulgeCtx = bulgeCanvas.getContext("2d")!;

    // Elongated ellipse for edge-on bulge
    const gradient = bulgeCtx.createRadialGradient(64, 64, 0, 64, 64, 50);
    gradient.addColorStop(0, "rgba(255, 240, 210, 0.9)");
    gradient.addColorStop(0.4, "rgba(255, 200, 150, 0.4)");
    gradient.addColorStop(1, "rgba(255, 180, 120, 0)");

    bulgeCtx.fillStyle = gradient;
    bulgeCtx.beginPath();
    bulgeCtx.ellipse(64, 64, 50, 25, 0, 0, Math.PI * 2);
    bulgeCtx.fill();

    const bulgeTexture = new THREE.CanvasTexture(bulgeCanvas);
    const bulgeMaterial = new THREE.SpriteMaterial({
      map: bulgeTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const bulgeSprite = new THREE.Sprite(bulgeMaterial);
    bulgeSprite.scale.set(galaxyRadius * 0.4, galaxyRadius * 0.2, 1);
    galaxyGroup.add(bulgeSprite);

    // Random rotation around the viewing axis
    galaxyGroup.rotation.z = Math.random() * Math.PI;

    return galaxyGroup;
  }

  /**
   * Create an irregular galaxy - chaotic structure from mergers/interactions
   * Often seen in Hubble Deep Field as distorted smudges
   */
  private createIrregularGalaxy(): THREE.Group {
    const galaxyGroup = new THREE.Group();
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

    const particleCount = isMobile ? 1200 : 2500;
    const galaxyRadius = 35 + Math.random() * 25;
    const noise = new SimplexNoise(Math.random());

    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const colors = new Float32Array(particleCount * 3);
    const sizes = new Float32Array(particleCount);

    // Irregular galaxies have mixed star populations - active star formation
    const youngStarColor = new THREE.Color(0x88aaff); // Blue young stars
    const oldStarColor = new THREE.Color(0xffcc88); // Orange old stars
    const starBurstColor = new THREE.Color(0xff8888); // Pink star-forming regions

    for (let i = 0; i < particleCount; i++) {
      // Asymmetric, chaotic distribution
      const r = Math.pow(Math.random(), 0.6) * galaxyRadius;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      // Add noise-based distortion for irregular shape
      const noiseX = noise.noise2D(theta, phi * 2) * galaxyRadius * 0.3;
      const noiseY = noise.noise2D(theta + 100, phi * 2 + 100) * galaxyRadius * 0.3;
      const noiseZ = noise.noise2D(theta + 200, phi * 2 + 200) * galaxyRadius * 0.3;

      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta) + noiseX;
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) + noiseY;
      positions[i * 3 + 2] = r * Math.cos(phi) + noiseZ;

      // Mixed star populations - irregular galaxies have both young and old stars
      const starType = Math.random();
      let starColor = new THREE.Color();

      if (starType < 0.3) {
        // Young blue stars (active star formation)
        starColor.copy(youngStarColor);
      } else if (starType < 0.5) {
        // Star-forming region pinkish stars
        starColor.copy(starBurstColor);
      } else {
        // Old population
        starColor.copy(oldStarColor);
      }

      // Add some variation
      starColor.offsetHSL(Math.random() * 0.1 - 0.05, 0, Math.random() * 0.2 - 0.1);

      colors[i * 3] = starColor.r;
      colors[i * 3 + 1] = starColor.g;
      colors[i * 3 + 2] = starColor.b;

      sizes[i] = 0.3 + Math.random() * 1.0;
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: `
        attribute float size;
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (150.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;

          float alpha = 1.0 - smoothstep(0.0, 0.5, dist);
          gl_FragColor = vec4(vColor, alpha * 0.75);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const particles = new THREE.Points(geometry, material);
    galaxyGroup.add(particles);

    // Random orientation
    galaxyGroup.rotation.x = Math.random() * Math.PI;
    galaxyGroup.rotation.y = Math.random() * Math.PI;
    galaxyGroup.rotation.z = Math.random() * Math.PI;

    return galaxyGroup;
  }

  /**
   * Create JWST-style 6-pointed diffraction spikes on the brightest stars
   * These spikes are caused by light diffracting around telescope support structures
   */
  private createDiffractionSpikes(): void {
    // Only create spikes for the brightest stars (tracked during layer creation)
    const maxSpikes = Math.min(this.brightStarsForSpikes.length, 15);

    for (let i = 0; i < maxSpikes; i++) {
      const star = this.brightStarsForSpikes[i];
      if (!star) continue;
      const spikeSprite = this.createDiffractionSpikeSprite(star.color, star.brightness);

      spikeSprite.position.set(star.x, star.y, star.z);
      this.scene.add(spikeSprite);
      this.diffractionSprites.push(spikeSprite);
    }
  }

  /**
   * Create a single diffraction spike sprite with 6 rays
   */
  private createDiffractionSpikeSprite(color: THREE.Color, brightness: number): THREE.Sprite {
    const canvas = document.createElement("canvas");
    const size = 256;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d")!;

    const centerX = size / 2;
    const centerY = size / 2;
    const rayLength = size * 0.45;

    // JWST has 6 major spikes (from hexagonal mirror segments)
    const spikeCount = 6;

    // Draw each spike ray
    for (let i = 0; i < spikeCount; i++) {
      const angle = (i * Math.PI * 2) / spikeCount - Math.PI / 2; // Start from top

      // Create gradient along the spike
      const gradient = ctx.createLinearGradient(
        centerX,
        centerY,
        centerX + Math.cos(angle) * rayLength,
        centerY + Math.sin(angle) * rayLength
      );

      const r = Math.floor(color.r * 255);
      const g = Math.floor(color.g * 255);
      const b = Math.floor(color.b * 255);

      gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.9)`);
      gradient.addColorStop(0.1, `rgba(${r}, ${g}, ${b}, 0.6)`);
      gradient.addColorStop(0.4, `rgba(${r}, ${g}, ${b}, 0.2)`);
      gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

      // Draw main spike
      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.lineTo(centerX + Math.cos(angle) * rayLength, centerY + Math.sin(angle) * rayLength);
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 3;
      ctx.stroke();

      // Draw thinner secondary lines for more detail
      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.lineTo(
        centerX + Math.cos(angle) * rayLength * 0.7,
        centerY + Math.sin(angle) * rayLength * 0.7
      );
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.4)`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Add central glow
    const coreGradient = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, 20);
    const r = Math.floor(color.r * 255);
    const g = Math.floor(color.g * 255);
    const b = Math.floor(color.b * 255);
    coreGradient.addColorStop(0, `rgba(255, 255, 255, 1)`);
    coreGradient.addColorStop(0.3, `rgba(${r}, ${g}, ${b}, 0.8)`);
    coreGradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

    ctx.beginPath();
    ctx.arc(centerX, centerY, 20, 0, Math.PI * 2);
    ctx.fillStyle = coreGradient;
    ctx.fill();

    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const sprite = new THREE.Sprite(material);
    // Scale based on star brightness
    const scale = 15 + brightness * 8;
    sprite.scale.set(scale, scale, 1);

    return sprite;
  }

  /**
   * Create Hubble Deep Field style background - thousands of tiny distant galaxies
   * These appear as tiny colored smudges, with the farthest appearing reddish (redshift)
   */
  private createBackgroundGalaxyField(): void {
    // Scale galaxy count based on quality tier (galaxyCount in config is scaled 1-60)
    // Multiply by factor to get hundreds of background galaxies
    const galaxyCount = this.qualityConfig.galaxyCount * 8;

    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(galaxyCount * 3);
    const colors = new Float32Array(galaxyCount * 3);
    const sizes = new Float32Array(galaxyCount);

    // Galaxy colors - distant ones are redder due to cosmological redshift
    const galaxyColors = [
      new THREE.Color(0xffeedd), // Nearby - warm white
      new THREE.Color(0xffddcc), // Slightly shifted
      new THREE.Color(0xffccaa), // More shifted
      new THREE.Color(0xffaa88), // Distant - orange tint
      new THREE.Color(0xff8866), // Very distant - red
      new THREE.Color(0xff6644), // Extremely distant - deep red
    ];

    for (let i = 0; i < galaxyCount; i++) {
      // Position in far background
      const z = -2500 - Math.random() * 1000; // Very far back
      positions[i * 3] = (Math.random() - 0.5) * 3000;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 2000;
      positions[i * 3 + 2] = z;

      // Distance determines color (redshift)
      const distance = Math.abs(z);
      const colorIndex = Math.max(
        0,
        Math.min(galaxyColors.length - 1, Math.floor((distance - 2500) / 200))
      );
      const color = galaxyColors[colorIndex];
      if (!color) continue;

      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;

      // Tiny sizes - these are whole galaxies seen from billions of light years
      sizes[i] = 0.3 + Math.random() * 0.5;
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

    // Simple shader for background galaxies
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
      },
      vertexShader: `
        attribute float size;
        attribute vec3 color;
        varying vec3 vColor;
        uniform float uPixelRatio;

        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uPixelRatio * (200.0 / -mvPosition.z);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;

          // Soft elliptical shape for galaxy-like appearance
          float alpha = 1.0 - smoothstep(0.0, 0.5, dist);
          alpha *= 0.4; // Subtle, not overpowering

          gl_FragColor = vec4(vColor, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const galaxyField = new THREE.Points(geometry, material);
    this.scene.add(galaxyField);
  }

  /**
   * Create a shooting star (meteor) effect
   * Called periodically based on random intervals
   */
  private createShootingStar(): void {
    const shootingStarGroup = new THREE.Group();

    // Random starting position at edge of view
    const startX = (Math.random() - 0.5) * 1000;
    const startY = 200 + Math.random() * 300; // Upper portion of sky
    const startZ = -100 - Math.random() * 200;

    // Direction - generally downward and to one side
    const dirX = (Math.random() - 0.5) * 2;
    const dirY = -0.8 - Math.random() * 0.4; // Downward
    const dirZ = Math.random() * 0.5;

    // Normalize direction
    const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);

    // Create trail using multiple sprites of decreasing opacity;
    // 1-in-3 spawns a rare cyan or magenta cosmic ion comet
    const cometRoll = Math.random();
    const isCyanComet = cometRoll < 0.22;
    const isMagentaComet = cometRoll >= 0.22 && cometRoll < 0.36;
    const trailLength = isCyanComet || isMagentaComet ? 11 : 8;
    const baseSize = (isCyanComet || isMagentaComet ? 3.2 : 2) + Math.random() * 2;
    const midTint = isCyanComet ? "0, 212, 255" : isMagentaComet ? "255, 63, 180" : "200, 220, 255";
    const outerTint = isCyanComet
      ? "0, 180, 255"
      : isMagentaComet
        ? "180, 60, 255"
        : "150, 180, 255";

    for (let i = 0; i < trailLength; i++) {
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext("2d")!;

      const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
      const alpha = 1 - i / trailLength;
      gradient.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
      gradient.addColorStop(0.35, `rgba(${midTint}, ${alpha * 0.72})`);
      gradient.addColorStop(1, `rgba(${outerTint}, 0)`);

      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 32, 32);

      const texture = new THREE.CanvasTexture(canvas);
      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const sprite = new THREE.Sprite(material);
      const spriteSize = baseSize * (1 - i * 0.065);
      sprite.scale.set(spriteSize, spriteSize, 1);

      // Position along trail
      const trailOffset = i * 5;
      sprite.position.set(
        startX + (dirX / len) * trailOffset,
        startY + (dirY / len) * trailOffset,
        startZ + (dirZ / len) * trailOffset
      );

      shootingStarGroup.add(sprite);
    }

    // Store velocity for animation
    (shootingStarGroup as unknown as { velocity: THREE.Vector3 }).velocity = new THREE.Vector3(
      (dirX / len) * 15, // Speed
      (dirY / len) * 15,
      (dirZ / len) * 15
    );
    (shootingStarGroup as unknown as { lifetime: number }).lifetime = 0;
    (shootingStarGroup as unknown as { maxLifetime: number }).maxLifetime = 60 + Math.random() * 40; // frames

    shootingStarGroup.position.set(startX, startY, startZ);
    this.scene.add(shootingStarGroup);
    this.shootingStars.push(shootingStarGroup);
  }

  /**
   * Update shooting stars animation
   */
  private updateShootingStars(currentTime: number): void {
    // Check if it's time to spawn a new shooting star
    if (currentTime - this.lastShootingStarTime > this.nextShootingStarInterval) {
      this.createShootingStar();
      this.lastShootingStarTime = currentTime;
      this.nextShootingStarInterval = Starfield.randomShootingStarInterval();
    }

    // Update existing shooting stars
    for (let i = this.shootingStars.length - 1; i >= 0; i--) {
      const star = this.shootingStars[i] as unknown as {
        velocity: THREE.Vector3;
        lifetime: number;
        maxLifetime: number;
      } & THREE.Group;

      star.lifetime++;

      // Move along velocity
      star.position.add(star.velocity);

      // Fade out over lifetime
      const fadeProgress = star.lifetime / star.maxLifetime;
      star.children.forEach((child, idx) => {
        if (child instanceof THREE.Sprite) {
          (child.material as THREE.SpriteMaterial).opacity = Math.max(
            0,
            1 - fadeProgress - idx * 0.1
          );
        }
      });

      // Remove if expired
      if (star.lifetime > star.maxLifetime) {
        this.scene.remove(star);
        star.children.forEach((child) => {
          if (child instanceof THREE.Sprite) {
            (child.material as THREE.SpriteMaterial).map?.dispose();
            child.material.dispose();
          }
        });
        this.shootingStars.splice(i, 1);
      }
    }
  }

  /**
   * Create star material with twinkling shader
   * Uses realistic PSF (Point Spread Function) on HIGH+ quality tiers
   */
  private createStarMaterial(): THREE.ShaderMaterial {
    const useRealisticPsf = this.qualityConfig.realisticPsfEnabled;

    // Simple shader for LOW/MEDIUM tiers - fast and efficient
    const simpleFragmentShader = `
      varying vec3 vColor;
      varying float vTwinkle;

      void main() {
        // Create soft circular point with glow
        float dist = length(gl_PointCoord - vec2(0.5));
        if (dist > 0.5) discard;

        // Core brightness with soft glow falloff
        float core = 1.0 - smoothstep(0.0, 0.15, dist);
        float glow = 1.0 - smoothstep(0.0, 0.5, dist);

        float alpha = mix(glow * 0.6, 1.0, core) * vTwinkle;
        vec3 finalColor = vColor * (0.8 + core * 0.4);

        gl_FragColor = vec4(finalColor, alpha);
      }
    `;

    // Realistic PSF shader for HIGH/ULTRA tiers
    // Simulates Airy disk pattern + 4-pointed diffraction spikes
    const realisticPsfFragmentShader = `
      varying vec3 vColor;
      varying float vTwinkle;
      varying float vBrightness;

      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float dist = length(uv);
        if (dist > 0.5) discard;

        // === AIRY DISK PATTERN ===
        // Central core - Gaussian approximation of Airy disk center
        float core = exp(-dist * dist * 80.0);

        // First diffraction ring (at ~22% of radius)
        float ring1Dist = abs(dist - 0.11);
        float ring1 = exp(-ring1Dist * ring1Dist * 800.0) * 0.12;

        // Second diffraction ring (at ~40% of radius, very faint)
        float ring2Dist = abs(dist - 0.22);
        float ring2 = exp(-ring2Dist * ring2Dist * 1200.0) * 0.04;

        // Soft outer glow
        float glow = exp(-dist * dist * 8.0) * 0.3;

        float airyPattern = core + ring1 + ring2 + glow;

        // === DIFFRACTION SPIKES ===
        // 4-pointed spikes at 45° angles (like reflecting telescope)
        float angle = atan(uv.y, uv.x);
        float spikes = 0.0;

        // Calculate spike contribution for each of 4 directions
        for (int i = 0; i < 4; i++) {
          // Spikes at 45°, 135°, 225°, 315° (diagonal)
          float targetAngle = float(i) * 1.5708 + 0.7854; // i * PI/2 + PI/4
          float angleDiff = abs(angle - targetAngle);
          // Wrap angle difference
          angleDiff = min(angleDiff, 6.2832 - angleDiff);

          // Spike shape: narrow angle, fades with distance from center
          float spikeWidth = 0.08 + dist * 0.15; // Wider at edges
          float angularFalloff = exp(-angleDiff * angleDiff / (spikeWidth * spikeWidth * 0.02));
          float radialFalloff = exp(-dist * 2.0) * (1.0 - smoothstep(0.0, 0.45, dist));

          spikes += angularFalloff * radialFalloff;
        }
        spikes *= 0.25 * vBrightness; // Scale by star brightness

        // === COMBINE ===
        float intensity = airyPattern + spikes;

        // Color: brighter core, subtle color in spikes
        vec3 coreColor = vColor * (0.9 + core * 0.3);
        vec3 spikeColor = mix(vColor, vec3(1.0), 0.3); // Slightly whiter spikes
        vec3 finalColor = mix(coreColor, spikeColor, spikes / (intensity + 0.001));

        float alpha = intensity * vTwinkle;

        gl_FragColor = vec4(finalColor * intensity, alpha);
      }
    `;

    // Vertex shader - slightly different for PSF (larger stars, brightness varying)
    const vertexShader = useRealisticPsf
      ? `
        attribute float size;
        attribute vec3 color;
        attribute float twinklePhase;
        varying vec3 vColor;
        varying float vTwinkle;
        varying float vBrightness;
        uniform float uPixelRatio;
        uniform float uTime;

        void main() {
          vColor = color;

          // Store normalized brightness for spike intensity
          vBrightness = size / 5.0; // Normalize assuming max size ~5

          // Twinkling effect - subtle brightness variation
          float twinkle = sin(uTime * 2.0 + twinklePhase) * 0.15 + 0.85;
          vTwinkle = twinkle;

          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          // Slightly larger points for PSF to show diffraction detail
          float finalSize = size * uPixelRatio * (350.0 / -mvPosition.z) * twinkle * 1.2;
          gl_PointSize = finalSize;
          gl_Position = projectionMatrix * mvPosition;
        }
      `
      : `
        attribute float size;
        attribute vec3 color;
        attribute float twinklePhase;
        varying vec3 vColor;
        varying float vTwinkle;
        uniform float uPixelRatio;
        uniform float uTime;

        void main() {
          vColor = color;

          // Twinkling effect - subtle brightness variation
          float twinkle = sin(uTime * 2.0 + twinklePhase) * 0.15 + 0.85;
          vTwinkle = twinkle;

          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          float finalSize = size * uPixelRatio * (300.0 / -mvPosition.z) * twinkle;
          gl_PointSize = finalSize;
          gl_Position = projectionMatrix * mvPosition;
        }
      `;

    return new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
        uTime: { value: 0 },
      },
      vertexShader,
      fragmentShader: useRealisticPsf ? realisticPsfFragmentShader : simpleFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
  }

  private handleResize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setSize(width, height);
    this.applyPixelRatio(); // also resizes the composer
    this.backdrop.setAspect(this.camera.aspect);
    this.galaxy.setAspect(this.camera.aspect);

    if (this.paused) {
      this.renderStaticFrame();
    }
  }

  /**
   * Render a single still frame without starting the continuous animation loop.
   * Used when prefers-reduced-motion: reduce is active or on resize while paused.
   */
  private renderStaticFrame(): void {
    const elapsedTime = this.clock.getElapsedSeconds();
    this.journeyTime = elapsedTime;
    this.layers.forEach((layer) => {
      const uTime = layer.material.uniforms.uTime;
      if (uTime) uTime.value = elapsedTime;
    });
    this.galaxy.update(elapsedTime, 0);
    this.backdrop.update(
      this.renderer,
      elapsedTime,
      this.camera.rotation.y,
      this.camera.rotation.x
    );
    this.composer.render();
  }

  private animate(currentTime: number): void {
    if (this.paused) {
      this.animationId = null;
      return;
    }

    this.animationId = requestAnimationFrame(this.animate);

    // Throttle to target FPS
    const deltaTime = currentTime - this.lastTime;
    if (deltaTime < this.frameInterval) return;
    this.lastTime = currentTime - (deltaTime % this.frameInterval);

    // Skip rendering when tab is hidden and pause timeline so returning never jumps
    if (document.hidden) {
      this.clock.pause(currentTime);
      return;
    }

    // Record frame time for adaptive quality (adjusts tier if FPS drops)
    this.qualityManager.recordFrame(currentTime);

    // Update monotonic animation clock (preserves timeline across pause/resume and tab switches)
    const { elapsedSeconds: elapsedTime, frameDeltaSeconds: frameDelta } =
      this.clock.tick(currentTime);
    this.journeyTime = elapsedTime; // Track journey time for encounter system
    this.layers.forEach((layer) => {
      const uTime = layer.material.uniforms.uTime;
      if (uTime) uTime.value = elapsedTime;
    });

    // Check for probabilistic celestial encounters based on journey phase
    this.checkEncounters();

    // Update volumetric nebula uniforms (HIGH and ULTRA tiers)
    if (this.qualityConfig.volumetricNebulaEnabled) {
      this.celestialBodies.forEach((body) => {
        if (body.mesh.userData.volumetricMaterial) {
          const mat = body.mesh.userData.volumetricMaterial as THREE.ShaderMaterial;
          const uTime = mat.uniforms.uTime;
          if (uTime) uTime.value = elapsedTime;
          const uCameraPos = mat.uniforms.uCameraPos;
          if (uCameraPos) (uCameraPos.value as THREE.Vector3).copy(this.camera.position);
        }
      });
    }

    // Update parallax input
    const parallaxOffset = this.parallax.update();

    const motionScale = this.reducedMotion ? 0 : 1.0;

    // INVERSE POV STEERING: Mouse right = look left, mouse up = look down
    this.targetRotationY = -parallaxOffset.x * 0.3 * motionScale;
    this.targetRotationX = parallaxOffset.y * 0.2 * motionScale;

    // Smooth camera rotation interpolation
    this.camera.rotation.y += (this.targetRotationY - this.camera.rotation.y) * 0.05;
    this.camera.rotation.x += (this.targetRotationX - this.camera.rotation.x) * 0.05;

    // Hero galaxy timeline (morph, spin, surge decay)
    const clampedDt = Math.min(Math.max(frameDelta, 0), 0.1);

    // Decay warp boost smoothly and give HIGH+ chromatic aberration a subtle lens flare
    if (this.warpBoost > 0.005) {
      this.warpBoost *= Math.exp(-clampedDt * 2.4);
      if (this.warpBoost < 0.005) this.warpBoost = 0;
    }
    if (this.chromaticEffect) {
      const ca = 0.0008 + this.warpBoost * 0.00055;
      this.chromaticEffect.offset.set(ca, ca);
    }

    // FORWARD MOTION: Move stars toward camera
    this.updateForwardMotion();

    // Update shooting stars (timer-based, driven by monotonic animation clock)
    this.updateShootingStars(elapsedTime * 1000);

    this.galaxy.update(elapsedTime, clampedDt);

    // Deep-sky backdrop: drift, parallax and (when due) a noise re-render
    this.backdrop.update(
      this.renderer,
      elapsedTime,
      this.camera.rotation.y,
      this.camera.rotation.x
    );

    // Render with post-processing (bloom + vignette)
    this.composer.render();
  }

  /**
   * Update star positions for forward motion and recycle when passed
   */
  private updateForwardMotion(): void {
    const spreadX = 2500;
    const spreadY = 2500;
    const speedMultiplier = 1 + this.warpBoost;

    // Update each star layer
    this.layers.forEach((layer) => {
      const positionAttr = layer.geometry.attributes.position;
      if (!positionAttr) return;
      const positions = positionAttr.array as Float32Array;
      const count = positions.length / 3;

      const layerSpeed = FORWARD_SPEED * speedMultiplier * layer.parallaxFactor * 10;

      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        const nextZ = (positions[i3 + 2] ?? 0) + layerSpeed;

        if (nextZ > STAR_RECYCLE_Z) {
          positions[i3 + 2] = layer.zMin + Math.random() * (layer.zMax - layer.zMin);
          positions[i3] = (Math.random() - 0.5) * spreadX;
          positions[i3 + 1] = (Math.random() - 0.5) * spreadY;
        } else {
          positions[i3 + 2] = nextZ;
        }
      }

      positionAttr.needsUpdate = true;
    });

    // Update celestial bodies - remove when passed rather than recycling
    // This allows the probabilistic encounter system to control spawn rates
    const bodiesToRemove: number[] = [];

    this.celestialBodies.forEach((body, index) => {
      body.mesh.position.z += FORWARD_SPEED * body.speed;

      // Rotate galaxies slowly
      if (body.type === "galaxy" && body.rotationSpeed) {
        body.mesh.rotation.z += body.rotationSpeed;
      }

      // Mark for removal if passed camera (don't recycle - let encounter system spawn new ones)
      if (body.mesh.position.z > CELESTIAL_RECYCLE_Z) {
        bodiesToRemove.push(index);
      }
    });

    // Remove passed objects in reverse order to maintain indices
    for (let i = bodiesToRemove.length - 1; i >= 0; i--) {
      const index = bodiesToRemove[i];
      if (index === undefined) continue;
      const body = this.celestialBodies[index];
      if (!body) continue;

      // Decrement encounter counter based on type
      switch (body.type) {
        case "planet":
          this.activeEncounters.planets = Math.max(0, this.activeEncounters.planets - 1);
          break;
        case "galaxy":
          this.activeEncounters.spiralGalaxies = Math.max(
            0,
            this.activeEncounters.spiralGalaxies - 1
          );
          break;
        case "nebula":
          this.activeEncounters.spriteNebulae = Math.max(
            0,
            this.activeEncounters.spriteNebulae - 1
          );
          break;
        case "volumetricNebula":
          this.activeEncounters.volumetricNebulae = Math.max(
            0,
            this.activeEncounters.volumetricNebulae - 1
          );
          break;
        case "backgroundGalaxy":
          this.activeEncounters.backgroundGalaxies = Math.max(
            0,
            this.activeEncounters.backgroundGalaxies - 1
          );
          break;
      }

      // Dispose and remove from scene
      this.disposeObject(body.mesh);
      this.scene.remove(body.mesh);

      // Remove from array
      this.celestialBodies.splice(index, 1);
    }
  }

  // ===========================================================
  // ENCOUNTER SYSTEM - Probabilistic celestial object spawning
  // ===========================================================

  /**
   * Get current journey phase based on elapsed time
   * Phase 1: Deep Space (stars only)
   * Phase 2: Distant Glow (background galaxies appear)
   * Phase 3: Stellar Density (planets and spiral galaxies)
   * Phase 4: Cosmic Wonder (nebulae become possible)
   */
  private getCurrentPhase(): number {
    return journeyPhase(this.journeyTime);
  }

  /**
   * Check for probabilistic celestial encounters each frame
   * Objects spawn based on journey phase and random chance
   */
  private checkEncounters(): void {
    const phase = this.getCurrentPhase();
    const rates = ENCOUNTER_CONFIG.spawnRates;
    const max = ENCOUNTER_CONFIG.maxActive;

    // Phase 2+: Background galaxies (builds the Hubble Deep Field look)
    if (phase >= 2 && this.activeEncounters.backgroundGalaxies < max.backgroundGalaxies) {
      if (Math.random() < rates.backgroundGalaxy) {
        this.spawnBackgroundGalaxy();
      }
    }

    // Phase 3+: Planets and spiral galaxies
    if (phase >= 3) {
      if (this.activeEncounters.planets < max.planets && Math.random() < rates.planet) {
        this.spawnPlanet();
      }
      if (
        this.activeEncounters.spiralGalaxies < max.spiralGalaxies &&
        Math.random() < rates.spiralGalaxy
      ) {
        this.spawnSpiralGalaxy();
      }
    }

    // Phase 4+: Nebulae (the rarest encounters - true cosmic wonder)
    if (phase >= 4) {
      if (
        this.activeEncounters.spriteNebulae < max.spriteNebulae &&
        Math.random() < rates.spriteNebula
      ) {
        this.spawnSpriteNebula();
      }
      if (this.qualityConfig.volumetricNebulaEnabled) {
        if (
          this.activeEncounters.volumetricNebulae < max.volumetricNebulae &&
          Math.random() < rates.volumetricNebula
        ) {
          this.spawnVolumetricNebula();
        }
      }
    }
  }

  /**
   * Spawn a single planet at a random far position
   */
  private spawnPlanet(): void {
    const planet = this.createPlanet();
    planet.position.set(
      (Math.random() - 0.5) * 1200,
      (Math.random() - 0.5) * 600,
      CELESTIAL_SPAWN_Z + Math.random() * 1800
    );
    this.scene.add(planet);
    this.celestialBodies.push({
      mesh: planet,
      type: "planet",
      speed: 0.5 + Math.random() * 0.3,
    });
    this.activeEncounters.planets++;
  }

  /**
   * Spawn a single spiral galaxy at a random far position
   */
  private spawnSpiralGalaxy(): void {
    const galaxyType = this.getRandomGalaxyType();
    let galaxy: THREE.Group;

    switch (galaxyType) {
      case "spiral":
        galaxy = this.createSpiralGalaxy();
        break;
      case "elliptical":
        galaxy = this.createEllipticalGalaxy();
        break;
      case "edgeOn":
        galaxy = this.createEdgeOnGalaxy();
        break;
      case "irregular":
        galaxy = this.createIrregularGalaxy();
        break;
    }

    galaxy.position.set(
      (Math.random() - 0.5) * 1500,
      (Math.random() - 0.5) * 800,
      CELESTIAL_SPAWN_Z - 500 + Math.random() * 1200
    );
    this.scene.add(galaxy);
    this.celestialBodies.push({
      mesh: galaxy,
      type: "galaxy",
      speed: 0.25 + Math.random() * 0.15,
      rotationSpeed: galaxyType === "elliptical" ? 0.0001 : 0.0005 + Math.random() * 0.0005,
    });
    this.activeEncounters.spiralGalaxies++;
  }

  /**
   * Spawn a single sprite nebula (JWST-style image) at a random far position
   */
  private spawnSpriteNebula(): void {
    const nebulaType = this.getRandomNebulaType();
    const nebula = this.createJWSTNebulaSprite(nebulaType);
    nebula.position.set(
      (Math.random() - 0.5) * 1800,
      (Math.random() - 0.5) * 1000,
      CELESTIAL_SPAWN_Z + Math.random() * 1500
    );
    this.scene.add(nebula);
    this.celestialBodies.push({
      mesh: nebula,
      type: "nebula",
      speed: 0.3 + Math.random() * 0.2,
    });
    this.activeEncounters.spriteNebulae++;
  }

  /**
   * Spawn a single volumetric nebula (raymarched 3D cloud) - HIGH and ULTRA tiers
   */
  private spawnVolumetricNebula(): void {
    const palette = VOLUMETRIC_PALETTES[Math.floor(Math.random() * VOLUMETRIC_PALETTES.length)];
    if (!palette) return;
    const nebula = this.createVolumetricNebulaMesh(palette, Math.random() * 1000);

    nebula.position.set(
      (Math.random() - 0.5) * 1600,
      (Math.random() - 0.5) * 800,
      CELESTIAL_SPAWN_Z + 800 + Math.random() * 1000
    );

    nebula.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);

    this.scene.add(nebula);
    this.celestialBodies.push({
      mesh: nebula,
      type: "volumetricNebula",
      speed: 0.15 + Math.random() * 0.1,
    });
    this.activeEncounters.volumetricNebulae++;
  }

  /**
   * Spawn a single background galaxy (tiny distant point)
   * These create the Hubble Deep Field effect of countless distant galaxies
   */
  private spawnBackgroundGalaxy(): void {
    // Create a single sprite for the distant galaxy
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d")!;

    // Galaxy colors with cosmological redshift
    const galaxyColors = [
      "#ffeedd", // Nearby - warm white
      "#ffddcc", // Slightly shifted
      "#ffccaa", // More shifted
      "#ffaa88", // Distant - orange tint
      "#ff8866", // Very distant - red
    ];

    const colorIndex = Math.floor(Math.random() * galaxyColors.length);
    const color = galaxyColors[colorIndex] ?? "#ffeedd";

    // Soft elliptical glow
    const gradient = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
    gradient.addColorStop(0, color);
    gradient.addColorStop(0.3, color + "88");
    gradient.addColorStop(1, "transparent");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 16, 16);

    const texture = new THREE.CanvasTexture(canvas);
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.4,
    });

    const sprite = new THREE.Sprite(material);
    sprite.scale.set(0.8 + Math.random() * 0.6, 0.8 + Math.random() * 0.6, 1);

    // Position in far background
    sprite.position.set(
      (Math.random() - 0.5) * 3000,
      (Math.random() - 0.5) * 2000,
      -2500 - Math.random() * 1000
    );

    this.scene.add(sprite);
    this.celestialBodies.push({
      mesh: sprite,
      type: "backgroundGalaxy",
      speed: 0.05 + Math.random() * 0.03, // Very slow - they're incredibly far
    });
    this.activeEncounters.backgroundGalaxies++;
  }

  public start(): void {
    if (this.paused) {
      this.renderStaticFrame();
      return;
    }
    if (this.animationId === null) {
      const now = performance.now();
      this.lastTime = now;
      this.clock.start(now);
      this.animationId = requestAnimationFrame(this.animate);
    }
  }

  public stop(): void {
    this.clock.pause(performance.now());
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
  }

  public destroy(): void {
    this.stop();
    window.removeEventListener("resize", this.handleResize);
    document.removeEventListener("pointerdown", this.handleSurge);
    document.removeEventListener("pointermove", this.handlePointerMove);
    document.removeEventListener("astro:page-load", this.handleSurge);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.reducedMotionQuery?.removeEventListener?.("change", this.handleReducedMotionChange);
    this.parallax.destroy();

    // Dispose of star layers
    this.layers.forEach((layer) => {
      layer.group.children.forEach((child) => {
        if (child instanceof THREE.Points) {
          child.geometry.dispose();
          disposeMaterial(child.material as THREE.Material);
        }
      });
      this.scene.remove(layer.group);
    });

    // Dispose of celestial bodies (now groups with multiple children)
    this.celestialBodies.forEach((body) => {
      this.disposeObject(body.mesh);
      this.scene.remove(body.mesh);
    });

    // Dispose of diffraction spike sprites
    this.diffractionSprites.forEach((sprite) => {
      disposeMaterial(sprite.material);
      this.scene.remove(sprite);
    });
    this.diffractionSprites = [];

    // Dispose of shooting stars
    this.shootingStars.forEach((starGroup) => {
      this.disposeObject(starGroup);
      this.scene.remove(starGroup);
    });
    this.shootingStars = [];

    this.scene.remove(this.backdrop.mesh);
    this.backdrop.dispose();
    this.scene.remove(this.galaxy.points);
    this.galaxy.dispose();

    this.disposeRenderer();
  }

  /**
   * Recursively dispose of Three.js objects, including material textures
   */
  private disposeObject(obj: THREE.Object3D): void {
    disposeThreeObject(obj);
  }

  /**
   * Clean up renderer and post-processing - called at end of destroy()
   */
  private disposeRenderer(): void {
    this.composer.dispose();
    this.renderer.dispose();
  }
}

// ============================================
// Function exports
// ============================================

let starfieldInstance: Starfield | null = null;
let cosmosEventsBound = false;

function onCosmosShift(): void {
  starfieldInstance?.shiftFormation();
}

function onCosmosTogglePause(): void {
  starfieldInstance?.togglePause();
}

function onCosmosRequestState(): void {
  if (!starfieldInstance) return;
  window.dispatchEvent(
    new CustomEvent("cosmos:state", {
      detail: {
        formation: starfieldInstance.getFormationLabel(),
        paused: starfieldInstance.isPaused(),
      },
    })
  );
}

export function initStarfield(canvas: HTMLCanvasElement): void {
  if (starfieldInstance) {
    starfieldInstance.destroy();
  }
  starfieldInstance = new Starfield(canvas);
  starfieldInstance.start();

  if (!cosmosEventsBound) {
    cosmosEventsBound = true;
    window.addEventListener("cosmos:shift", onCosmosShift);
    window.addEventListener("cosmos:toggle-pause", onCosmosTogglePause);
    window.addEventListener("cosmos:request-state", onCosmosRequestState);
  }
}

export function shiftCosmos(): void {
  starfieldInstance?.shiftFormation();
}

export function toggleCosmosPause(): boolean {
  return starfieldInstance ? starfieldInstance.togglePause() : false;
}

export function updateParallax(_normalizedX: number, _normalizedY: number): void {
  // Parallax is handled internally via ParallaxController
}

export function cleanup(): void {
  if (cosmosEventsBound) {
    cosmosEventsBound = false;
    window.removeEventListener("cosmos:shift", onCosmosShift);
    window.removeEventListener("cosmos:toggle-pause", onCosmosTogglePause);
    window.removeEventListener("cosmos:request-state", onCosmosRequestState);
  }
  if (starfieldInstance) {
    starfieldInstance.destroy();
    starfieldInstance = null;
  }
}
