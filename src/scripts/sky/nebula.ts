/**
 * NebulaRenderer: draws the live sky. It owns every GPU resource and knows nothing
 * about time, input or the page; sky.ts tells it what to draw and when.
 *
 * The pictures in /public/sky/ all come from one Hubble image, heic1808a (credit in
 * SkyCredit.astro). The shaders in shaders.ts turn them into moving gas.
 */

import * as THREE from "three";
import type { QualityConfig } from "../quality";
import { gasSize, pixelRatioFor, skyLayout, textureSetFor, type TextureSet } from "./layout";
import {
  CAMERA_DRIFT_LIMIT,
  EDDY_COUNT,
  FLOW_TURN,
  cameraAt,
  eddyAt,
  flowCycleAt,
  grainSeedAt,
  withinReach,
} from "./motion";
import {
  FINAL_FRAGMENT,
  GAS_FRAGMENT,
  QUAD_VERTEX,
  STAR_FRAGMENT,
  STAR_VERTEX,
  UPSCALE_FRAGMENT,
} from "./shaders";
import { buildStarField, visibleStars, type StarField } from "./stars";

const BASE = "/sky/";

/** The pictures that come in two sizes. The other two are small and shared. */
const PICTURES: Record<TextureSet, { gas: string; ridge: string; veil: string }> = {
  large: { gas: "gas-3072.avif", ridge: "ridge-1536.avif", veil: "veil-1024.avif" },
  small: { gas: "gas-2048.avif", ridge: "ridge-1024.avif", veil: "veil-512.avif" },
};
const ENVELOPE = "env.avif";
const FILAMENT = "fil-512.webp";

/** Seconds over which a change of tier or textures fades in. */
const BLEND_SECONDS = 1.2;

/** One moment of sky, as sky.ts wants it drawn. */
export interface SkyView {
  drift: number;
  flow: number;
  /** Pointer or tilt offset of the camera */
  offsetX: number;
  offsetY: number;
  /** Multiplies the composition's exposure: 1 on the homepage, less where people read */
  brightness: number;
}

type Uniforms = Record<string, THREE.IUniform>;
type Pictures = { gas: THREE.Texture; ridge: THREE.Texture; veil: THREE.Texture };

export class NebulaRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private quality: QualityConfig;
  /** Stars in the full catalogue: what the best tier this device can reach shows */
  private readonly starBudget: number;

  private readonly scene = new THREE.Scene();
  private readonly starScene = new THREE.Scene();
  private readonly camera = new THREE.Camera(); // unused by the shaders, required by three
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));

  // Shared between passes
  private readonly cameraUniform = { value: new THREE.Vector4() };
  private readonly aspectUniform = { value: 1 };
  private readonly textAreaUniform = { value: new THREE.Vector4() };
  private readonly textHoldUniform = { value: new THREE.Vector2() };
  private readonly skyUniform: THREE.IUniform<THREE.Texture | null> = { value: null };

  private readonly gasUniforms: Uniforms;
  private gasMaterial: THREE.ShaderMaterial;
  private readonly upscale: THREE.ShaderMaterial;
  private readonly starMaterial: THREE.ShaderMaterial;
  private readonly final: THREE.ShaderMaterial;

  private gasTarget: THREE.WebGLRenderTarget | null = null;
  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  /** The last gas drawn before a change of quality, fading out */
  private previousGas: THREE.WebGLRenderTarget | null = null;
  private previousWeight = 0;
  /** The composition's own exposure for this window shape */
  private exposure = 1;

  private field: StarField | null = null;
  private fieldAspect = 0;
  private fieldCore = 0;
  private stars: THREE.Points | null = null;
  private starsShown = 0;

  private cssSize = { width: 0, height: 0, devicePixelRatio: 1 };
  private textureSet: TextureSet | null = null;
  private pictures: Pictures | null = null;
  private loadingLarge = false;
  /** The large set would not load: asking again at every resize would not help */
  private largeFailed = false;
  private qualityRequest = 0;
  private lastView: SkyView | null = null;
  /** Counts graphics contexts: what was loaded for one is no use in the next */
  private contextCount = 0;

  private constructor(renderer: THREE.WebGLRenderer, quality: QualityConfig, starBudget: number) {
    this.renderer = renderer;
    this.quality = quality;
    this.starBudget = starBudget;
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    renderer.autoClear = false;

    const vec4 = (): THREE.IUniform => ({ value: new THREE.Vector4() });
    this.gasUniforms = {
      tGas: { value: null },
      tEnvelope: { value: null },
      tRidge: { value: null },
      tVeil: { value: null },
      tFilament: { value: null },
      uModes: { value: Array.from({ length: EDDY_COUNT }, () => new THREE.Vector4()) },
      uCamera: this.cameraUniform,
      uCycle: { value: 0 },
      uTurn: { value: new THREE.Vector2(...FLOW_TURN) },
      uGasBox: vec4(),
      uRidgeBox: vec4(),
      uVeilBox: vec4(),
      uAspect: this.aspectUniform,
      uDetail: { value: 0.6 },
      uTextArea: this.textAreaUniform,
      uTextHold: this.textHoldUniform,
      uCeiling: { value: 1 },
    };
    this.gasMaterial = this.createGasMaterial(quality);
    this.upscale = pass(
      UPSCALE_FRAGMENT,
      {
        tSky: this.skyUniform,
        tPrevious: { value: null },
        uPrevious: { value: 0 },
        uTexel: { value: new THREE.Vector2() },
      },
      { SHARP: 0 }
    );
    this.starMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      uniforms: {
        tSky: this.skyUniform,
        uCamera: this.cameraUniform,
        uAspect: this.aspectUniform,
        uPixelRatio: { value: 1 },
        uCount: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    this.final = pass(FINAL_FRAGMENT, {
      tScene: { value: null },
      uExposure: { value: 1 },
      uSeed: { value: 0 },
      uTextArea: this.textAreaUniform,
      uTextHold: this.textHoldUniform,
      uTextLimit: { value: new THREE.Vector2() },
    });
  }

  /** Null when this browser cannot draw the sky: no WebGL2, or no half-float buffers. */
  static create(
    canvas: HTMLCanvasElement,
    context: WebGL2RenderingContext,
    quality: QualityConfig,
    starBudget: number
  ): NebulaRenderer | null {
    if (!supportsHalfFloatTargets(context)) return null;
    const renderer = new THREE.WebGLRenderer({ canvas, context, antialias: false, alpha: false });
    // The final pass writes display-ready colour itself
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    return new NebulaRenderer(renderer, quality, starBudget);
  }

  /**
   * Loads the pictures for the current size and compiles the shaders. Call resize() first,
   * and call this again after a failure or once a lost context is back.
   */
  async load(): Promise<void> {
    const context = this.contextCount;
    const [{ set, pictures }, envelope, filament] = await Promise.all([
      this.loadWantedPictures(),
      loadTexture(ENVELOPE, THREE.ClampToEdgeWrapping, { mipmaps: false }),
      loadTexture(FILAMENT, THREE.RepeatWrapping, { flipY: true }),
    ]);
    if (context !== this.contextCount) throw new Error("The graphics context has changed");
    this.gasUniforms.tEnvelope!.value = envelope;
    this.gasUniforms.tFilament!.value = filament;
    await this.upload([envelope, filament, ...Object.values(pictures)]);
    if (context !== this.contextCount) throw new Error("The graphics context has changed");
    this.usePictures(set, pictures);
    await this.compile([this.gasMaterial, this.upscale, this.final], this.stars);
    void this.upgradePictures(); // the window may have grown meanwhile
  }

  /**
   * Moves to another tier while the sky is running. The new shader is compiled in the
   * background; then the last picture fades into the new one, so nothing flashes or jumps.
   */
  async setQuality(quality: QualityConfig): Promise<void> {
    const request = ++this.qualityRequest;
    const before = this.quality;
    const shaderChanged =
      quality.warpModes !== before.warpModes ||
      quality.flowEnabled !== before.flowEnabled ||
      quality.reliefSteps !== before.reliefSteps ||
      quality.filamentOctaves !== before.filamentOctaves;

    if (shaderChanged) {
      const material = this.createGasMaterial(quality);
      await this.compile([material]);
      if (request !== this.qualityRequest) {
        material.dispose();
        return;
      }
      this.keepPreviousGas();
      this.gasMaterial.dispose();
      this.gasMaterial = material;
    }
    this.quality = quality;
    this.applySize();
  }

  /** The window's size in CSS pixels. */
  resize(width: number, height: number, devicePixelRatio: number): void {
    this.cssSize = { width, height, devicePixelRatio };
    this.dropPreviousGas(); // it has the old shape
    this.applySize();
  }

  /** Whether a fade is still running, so frames are needed even while the sky is paused. */
  get blending(): boolean {
    return this.previousWeight > 0 || this.starsShown !== this.starsWanted();
  }

  /** Draws one frame. dt (real seconds) only moves the fades on. */
  render(view: SkyView, dt: number): void {
    if (!this.gasTarget || !this.sceneTarget || !this.pictures) return;
    this.lastView = view;
    this.advanceBlend(dt);

    const time = { drift: view.drift, flow: view.flow };
    const modes = this.gasUniforms.uModes!.value as THREE.Vector4[];
    modes.forEach((mode, i) => mode.set(...eddyAt(i, time)));
    this.gasUniforms.uCycle!.value = flowCycleAt(view.flow);
    const [x, y, z, roll] = cameraAt(view.drift);
    this.cameraUniform.value.set(
      withinReach(x, view.offsetX, CAMERA_DRIFT_LIMIT[0]),
      withinReach(y, view.offsetY, CAMERA_DRIFT_LIMIT[1]),
      z,
      roll
    );
    this.final.uniforms.uExposure!.value = this.exposure * view.brightness;
    this.final.uniforms.uSeed!.value = grainSeedAt(view.drift);

    const { renderer } = this;
    this.drawQuad(this.gasMaterial, this.gasTarget);
    this.drawQuad(this.upscale, this.sceneTarget);
    renderer.render(this.starScene, this.camera);
    this.drawQuad(this.final, null);
  }

  /**
   * After a lost context comes back nothing drawn or uploaded before is left: no frame to
   * fade from, and no pictures until load() has run again.
   */
  handleContextRestored(): void {
    this.contextCount++;
    this.lastView = null;
    this.pictures = null;
    this.textureSet = null;
    this.dropPreviousGas();
  }

  // ---- Sizes ---------------------------------------------------------------------

  private applySize(): void {
    const { width, height, devicePixelRatio } = this.cssSize;
    const { renderer, quality } = this;
    const ratio = pixelRatioFor(width, height, devicePixelRatio, quality);
    const canvas = renderer.domElement;
    if (renderer.getPixelRatio() !== ratio || !this.canvasFits(width, height)) {
      renderer.setDrawingBufferSize(width, height, ratio);
    }
    const buffer = { width: canvas.width, height: canvas.height };
    const gas = gasSize(buffer.width, buffer.height, quality);

    if (!sameSize(this.sceneTarget, buffer)) {
      this.sceneTarget?.dispose();
      this.sceneTarget = halfFloatTarget(buffer);
      this.final.uniforms.tScene!.value = this.sceneTarget.texture;
    }
    if (!sameSize(this.gasTarget, gas)) {
      this.keepPreviousGas();
      this.gasTarget?.dispose();
      this.gasTarget = halfFloatTarget(gas);
      this.skyUniform.value = this.gasTarget.texture;
      (this.upscale.uniforms.uTexel!.value as THREE.Vector2).set(1 / gas.width, 1 / gas.height);
    }
    const sharp = gas.width < buffer.width ? 1 : 0;
    if (this.upscale.defines.SHARP !== sharp) {
      this.upscale.defines.SHARP = sharp;
      this.upscale.needsUpdate = true;
    }

    const aspect = buffer.width / buffer.height;
    const layout = skyLayout(aspect, width);
    this.aspectUniform.value = aspect;
    (this.gasUniforms.uGasBox!.value as THREE.Vector4).set(...layout.gas);
    (this.gasUniforms.uRidgeBox!.value as THREE.Vector4).set(...layout.ridge);
    (this.gasUniforms.uVeilBox!.value as THREE.Vector4).set(...layout.veil);
    this.gasUniforms.uDetail!.value = ratio > 1.3 ? 0.85 : 0.6; // finer pixels hold more
    this.textAreaUniform.value.set(...layout.textArea);
    this.textHoldUniform.value.set(...layout.textHold);
    this.exposure = layout.exposure;
    this.gasUniforms.uCeiling!.value = layout.textCeiling;
    (this.final.uniforms.uTextLimit!.value as THREE.Vector2).set(...layout.textLimit);
    this.starMaterial.uniforms.uPixelRatio!.value = ratio;

    this.fitStars(aspect, layout.core);
    void this.upgradePictures();

    // Resizing a canvas clears it: draw again before the browser can show it empty
    if (this.lastView) this.render(this.lastView, 0);
  }

  private canvasFits(width: number, height: number): boolean {
    const size = this.renderer.getSize(new THREE.Vector2());
    return size.x === width && size.y === height;
  }

  // ---- Stars ---------------------------------------------------------------------

  /** Keeps the same stars while a window is resized; new ones only when it outgrows them. */
  private fitStars(aspect: number, core: readonly [number, number]): void {
    const turned = this.fieldAspect < 1 !== aspect < 1;
    const outgrown = aspect > this.fieldAspect * 1.01 || aspect < this.fieldAspect * 0.55;
    const recomposed = Math.abs(core[0] - this.fieldCore) > 0.1; // the cluster moved with the cavity
    if (this.stars && !turned && !outgrown && !recomposed) return;

    // Room to spare when a window is being dragged wider, so this happens rarely
    const roomy = this.stars && !turned ? aspect * 1.2 : aspect;
    this.fieldAspect = turned || !this.stars ? aspect : roomy;
    this.fieldCore = core[0];
    this.field = buildStarField(this.fieldAspect, this.starBudget, core);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.field.positions, 3));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(this.field.colors, 4));
    geometry.setAttribute("aStar", new THREE.BufferAttribute(this.field.params, 4));
    if (this.stars) {
      this.stars.geometry.dispose();
      this.stars.geometry = geometry;
    } else {
      this.stars = new THREE.Points(geometry, this.starMaterial);
      this.stars.frustumCulled = false;
      this.starScene.add(this.stars);
    }
    this.showStars(this.starsWanted());
  }

  private starsWanted(): number {
    return this.field ? visibleStars(this.field, this.quality.starCount, this.starBudget) : 0;
  }

  private showStars(count: number): void {
    this.starsShown = count;
    this.starMaterial.uniforms.uCount!.value = count;
    this.stars?.geometry.setDrawRange(0, Math.ceil(count));
  }

  // ---- Fades between qualities -----------------------------------------------------

  /** Holds on to the gas as last drawn, to fade out over whatever is drawn next. */
  private keepPreviousGas(): void {
    if (!this.gasTarget || !this.lastView || this.previousGas || this.shapeChanged()) return;
    this.previousGas = this.gasTarget;
    this.previousWeight = 1;
    this.upscale.uniforms.tPrevious!.value = this.previousGas.texture;
    // The next picture needs somewhere of its own to go; applySize() may resize it
    this.gasTarget = halfFloatTarget(this.previousGas);
    this.skyUniform.value = this.gasTarget.texture;
  }

  private shapeChanged(): boolean {
    const { width, height } = this.cssSize;
    const drawn = this.gasTarget!;
    return Math.abs(drawn.width / drawn.height - width / height) > 0.02;
  }

  private dropPreviousGas(): void {
    this.previousGas?.dispose();
    this.previousGas = null;
    this.previousWeight = 0;
    this.upscale.uniforms.tPrevious!.value = null;
    this.upscale.uniforms.uPrevious!.value = 0;
  }

  private advanceBlend(dt: number): void {
    if (this.previousGas) {
      this.previousWeight = Math.max(0, this.previousWeight - dt / BLEND_SECONDS);
      const w = this.previousWeight;
      this.upscale.uniforms.uPrevious!.value = w * w * (3 - 2 * w);
      if (w === 0) this.dropPreviousGas();
    }
    const wanted = this.starsWanted();
    if (this.starsShown !== wanted && this.field) {
      const step = (this.field.count * dt) / BLEND_SECONDS;
      const gap = wanted - this.starsShown;
      this.showStars(Math.abs(gap) <= step ? wanted : this.starsShown + Math.sign(gap) * step);
    }
  }

  // ---- Pictures ------------------------------------------------------------------

  private wantedTextureSet(): TextureSet {
    return this.gasTarget ? textureSetFor(this.gasTarget, this.quality.largeTextures) : "small";
  }

  private usePictures(set: TextureSet, pictures: Pictures): void {
    this.keepPreviousGas();
    const old = this.pictures;
    this.textureSet = set;
    this.pictures = pictures;
    this.gasUniforms.tGas!.value = pictures.gas;
    this.gasUniforms.tRidge!.value = pictures.ridge;
    this.gasUniforms.tVeil!.value = pictures.veil;
    if (old) Object.values(old).forEach((texture) => texture.dispose());
  }

  /** The set that suits this size, or the small one if the large one will not load. */
  private async loadWantedPictures(): Promise<{ set: TextureSet; pictures: Pictures }> {
    if (this.wantedTextureSet() === "large") {
      try {
        return { set: "large", pictures: await loadPictures("large") };
      } catch {
        this.largeFailed = true;
      }
    }
    return { set: "small", pictures: await loadPictures("small") };
  }

  /** Swaps in the large pictures once they are worth it. Never swaps back: they are paid for. */
  private async upgradePictures(): Promise<void> {
    if (this.textureSet !== "small" || this.loadingLarge || this.largeFailed) return;
    if (this.wantedTextureSet() !== "large") return;
    const context = this.contextCount;
    this.loadingLarge = true;
    try {
      const pictures = await loadPictures("large");
      await this.upload(Object.values(pictures));
      if (context === this.contextCount) this.usePictures("large", pictures);
    } catch {
      this.largeFailed = true; // the small set goes on doing the job
    } finally {
      this.loadingLarge = false;
    }
  }

  /** Sends textures to the GPU one at a time, with room for a frame in between. */
  private async upload(textures: THREE.Texture[]): Promise<void> {
    for (const texture of textures) {
      this.renderer.initTexture(texture);
      // The GPU has its own copy now. A decoded picture is up to 25 MB, so let go of it:
      // after a lost context load() fetches it again from the browser's cache.
      if (isBitmap(texture.image)) texture.image.close();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  // ---- Drawing -------------------------------------------------------------------

  private createGasMaterial(quality: QualityConfig): THREE.ShaderMaterial {
    return pass(GAS_FRAGMENT, this.gasUniforms, {
      MODES: quality.warpModes,
      FLOW: quality.flowEnabled ? 1 : 0,
      RELIEF: quality.reliefSteps,
      DETAIL: quality.filamentOctaves,
    });
  }

  /** Compiles off the main thread where the browser can. */
  private async compile(
    materials: THREE.ShaderMaterial[],
    points: THREE.Points | null = null
  ): Promise<void> {
    const scene = new THREE.Scene();
    for (const material of materials) scene.add(new THREE.Mesh(this.quad.geometry, material));
    if (points) scene.add(new THREE.Points(points.geometry, points.material));
    await this.renderer.compileAsync(scene, this.camera);
  }

  private drawQuad(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }
}

function pass(
  fragmentShader: string,
  uniforms: Uniforms,
  defines: Record<string, number> = {}
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: QUAD_VERTEX,
    fragmentShader,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
}

interface Size {
  width: number;
  height: number;
}

function sameSize(target: THREE.WebGLRenderTarget | null, size: Size): boolean {
  return target !== null && target.width === size.width && target.height === size.height;
}

function halfFloatTarget({ width, height }: Size): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearFilter,
  });
}

/** Extensions promise it; a tiny framebuffer proves it. */
function supportsHalfFloatTargets(gl: WebGL2RenderingContext): boolean {
  if (
    !gl.getExtension("EXT_color_buffer_float") &&
    !gl.getExtension("EXT_color_buffer_half_float")
  ) {
    return false;
  }
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteFramebuffer(framebuffer);
  gl.deleteTexture(texture);
  return complete;
}

/** Edges mirror rather than stretch, except the ridge's, which are clear at the top. */
async function loadPictures(set: TextureSet): Promise<Pictures> {
  const names = PICTURES[set];
  const [gas, ridge, veil] = await Promise.all([
    loadTexture(names.gas, THREE.MirroredRepeatWrapping, { large: true }),
    loadTexture(names.ridge, THREE.MirroredRepeatWrapping),
    loadTexture(names.veil, THREE.MirroredRepeatWrapping),
  ]);
  ridge.wrapT = THREE.ClampToEdgeWrapping;
  return { gas, ridge, veil };
}

async function loadTexture(
  name: string,
  wrap: THREE.Wrapping,
  { mipmaps = true, flipY = false, large = false } = {}
): Promise<THREE.Texture> {
  const image = await (large ? loadBitmap(name) : loadImage(name));
  const texture = new THREE.Texture(image);
  texture.wrapS = wrap;
  texture.wrapT = wrap;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.generateMipmaps = mipmaps;
  texture.colorSpace = THREE.NoColorSpace; // the shader linearises
  texture.flipY = flipY;
  texture.needsUpdate = true;
  return texture;
}

async function loadImage(name: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.decoding = "async";
  image.fetchPriority = "low"; // never ahead of the page's own content
  image.src = BASE + name;
  await image.decode();
  return image;
}

/**
 * Browsers decode an image element a second time, on the main thread, while it is sent to
 * the GPU: over 100 ms for the gas. A bitmap is decoded once, off the main thread. Only the
 * gas is large enough to need it. The others stay image elements, because older versions of
 * Safari and Firefox are unreliable about a bitmap's alpha and orientation.
 */
async function loadBitmap(name: string): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap !== "function") return loadImage(name);
  const response = await fetch(BASE + name, { priority: "low" });
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return createImageBitmap(await response.blob(), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
}

function isBitmap(image: unknown): image is ImageBitmap {
  return typeof ImageBitmap === "function" && image instanceof ImageBitmap;
}
