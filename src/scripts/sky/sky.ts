/**
 * Sky: the life of the background. Runs the clock, decides when to draw, and joins
 * the renderer to the page: pause and "Shift sky", reduced motion, hidden tabs,
 * window size, quality, pointer and tilt, and how bright each kind of page wants it.
 *
 * One instance lives as long as the visit. Its element is carried across in-site
 * navigations by `transition:persist`, so nothing here is set up twice.
 *
 * The page hears about it through `data-state` on the element:
 *   loading  dark ground, nothing drawn yet
 *   live     the canvas is drawing
 *   still    it cannot draw (no WebGL2, a failed download, a lost context): CSS shows
 *            a still frame of this same sky instead
 */

import { ParallaxController } from "../parallax";
import { QualityManager, getQualityPreset } from "../quality";
import { AnimationClock } from "./clock";
import { SkySurge, advanceSkyTime, ease, parallaxTarget, type SkyTime } from "./motion";
import { NebulaRenderer } from "./nebula";

export type SkyState = "loading" | "live" | "still";

/** Shown in the homepage's sky console. */
const SKY_NAME = "Lagoon Nebula";

/** Exposure on pages where people read (`<body data-sky="reading">`); 1 on the homepage. */
const READING_BRIGHTNESS = 0.55;

/** Longest step the sky takes in one frame, so a stall never shows as a leap. */
const MAX_STEP_SECONDS = 0.1;

/** Early frames up to this much are close enough: timers and displays do not agree exactly. */
const FRAME_TOLERANCE_MS = 2;

/**
 * Show the still if the pictures are not here this long after the page opened; the live
 * sky fades in over it. SpaceBackground.astro does the same if this script never arrives.
 */
const SLOW_LOAD_MS = 8000;

/** How soon to try again after a failed download. Later tries wait for something to change. */
const RETRY_MS = 5000;

class Sky {
  private readonly element: HTMLElement;
  /** Null when this browser cannot draw the sky */
  private readonly nebula: NebulaRenderer | null;
  private readonly quality: QualityManager | null;

  private state: SkyState = "loading";
  private paused: boolean;
  private time: SkyTime = { drift: 0, flow: 0 };
  private offset = { x: 0, y: 0 };
  private brightness: number;

  private readonly clock = new AnimationClock();
  private readonly surge = new SkySurge();
  private readonly parallax: ParallaxController;
  /** Kept from the query's own events: asking it for `matches` every frame can swallow them */
  private reducedMotion: boolean;

  private frameRequest = 0;
  private lastFrame = 0;
  private frameInterval = 1000 / 60;
  /** Something other than time changed, so one more frame is needed even when paused */
  private stale = false;
  private sizeChanged = false;
  private size = "";
  private contextLost = false;
  /** Counts attempts at loading: only the latest one may change anything */
  private loadAttempt = 0;
  private loadFailed = false;

  private constructor(
    element: HTMLElement,
    nebula: NebulaRenderer | null,
    quality: QualityManager | null
  ) {
    this.element = element;
    this.nebula = nebula;
    this.quality = quality;
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reducedMotion = motionQuery.matches;
    motionQuery.addEventListener("change", (event) => {
      this.reducedMotion = event.matches;
      if (event.matches) this.setPaused(true);
    });
    this.paused = this.reducedMotion;
    this.brightness = pageBrightness();
    this.parallax = new ParallaxController(this.reducedMotion);
    this.listen();
    if (!nebula || !quality) {
      this.setState("still");
      return;
    }
    this.frameInterval = 1000 / quality.getConfig().targetFps;
    quality.onConfigChange((config) => {
      this.frameInterval = 1000 / config.targetFps;
      nebula.setQuality(config).then(
        () => {
          quality.restartProbe();
          this.refresh();
        },
        () => {} // context lost meanwhile: the new tier is tried again when next asked for
      );
    });
    setTimeout(
      () => {
        if (this.state === "loading") this.setState("still");
      },
      Math.max(0, SLOW_LOAD_MS - performance.now())
    );
    void this.load(nebula);
  }

  static start(element: HTMLElement, canvas: HTMLCanvasElement): Sky {
    let context: WebGL2RenderingContext | null = null;
    try {
      context = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance",
      });
    } catch {
      // Treated as no WebGL2
    }
    if (!context) return new Sky(element, null, null);

    const quality = new QualityManager(context as unknown as WebGLRenderingContext);
    const starBudget = getQualityPreset(quality.getMaxTier()).starCount;
    let nebula: NebulaRenderer | null = null;
    try {
      nebula = NebulaRenderer.create(canvas, context, quality.getConfig(), starBudget);
    } catch {
      // Treated as unable to draw
    }
    const sky = new Sky(element, nebula, quality);
    canvas.addEventListener("webglcontextlost", () => sky.onContextLost());
    canvas.addEventListener("webglcontextrestored", () => sky.onContextRestored());
    return sky;
  }

  private async load(nebula: NebulaRenderer): Promise<void> {
    const attempt = ++this.loadAttempt;
    this.loadFailed = false;
    try {
      this.fitToElement(nebula);
      await nebula.load();
      // While the context is lost there is nothing to draw on: its return loads again
      if (attempt === this.loadAttempt && !this.contextLost) this.goLive();
    } catch {
      if (attempt !== this.loadAttempt) return;
      this.loadFailed = true;
      this.setState("still");
      if (attempt === 1) setTimeout(() => this.retryLoad(), RETRY_MS);
    }
  }

  /** After a failed download: once by itself, then when the network or the page changes. */
  private retryLoad(): void {
    if (this.nebula && this.loadFailed && !this.contextLost) void this.load(this.nebula);
  }

  private goLive(): void {
    this.draw(performance.now(), 0); // the first frame is on the canvas before it fades in
    this.setState("live");
    this.wake();
  }

  private setState(state: SkyState): void {
    this.state = state;
    this.element.dataset.state = state;
    if (state === "still") this.element.dataset.hadStill = "";
    this.announce();
  }

  // ---- What the page can ask for ---------------------------------------------------

  private listen(): void {
    window.addEventListener("cosmos:shift", () => this.shift());
    window.addEventListener("cosmos:toggle-pause", () => {
      if (this.state === "live") this.setPaused(!this.paused);
    });
    window.addEventListener("cosmos:request-state", () => this.announce());
    window.addEventListener("cosmos:seek", (event) => {
      const seconds = (event as CustomEvent<unknown>).detail;
      if (typeof seconds === "number" && Number.isFinite(seconds)) this.seek(seconds);
    });

    new ResizeObserver(() => this.onSizeChange()).observe(this.element);
    window.addEventListener("resize", () => this.onSizeChange()); // also a new pixel ratio
    document.addEventListener("visibilitychange", () => this.onVisibilityChange());
    document.addEventListener("astro:after-swap", () => this.onPageChange());
    window.addEventListener("online", () => this.retryLoad());
  }

  /** "Shift sky": the clock surges and the view glides on. Wakes a paused sky, as it always has. */
  private shift(): void {
    if (this.state !== "live") return;
    this.surge.press();
    this.setPaused(false);
  }

  private setPaused(paused: boolean): void {
    if (paused !== this.paused) {
      this.paused = paused;
      if (paused) {
        this.clock.pause(performance.now());
        this.surge.cancel(); // or Resume would set off at the speed of the surge
      } else {
        this.quality?.restartProbe(); // the pause was not a slow frame
        this.wake();
      }
    }
    this.announce();
  }

  /** Jumps to a moment of sky time. For tests and for drawing the still frames. */
  private seek(seconds: number): void {
    this.time = { drift: seconds, flow: seconds };
    this.refresh();
  }

  private announce(): void {
    window.dispatchEvent(
      new CustomEvent("cosmos:state", {
        detail: { formation: SKY_NAME, paused: this.paused, available: this.state === "live" },
      })
    );
  }

  // ---- What happens to the page ----------------------------------------------------

  private onSizeChange(): void {
    this.sizeChanged = true;
    this.refresh();
  }

  /** An in-site navigation has put the next page in. The sky goes on; the page is busy. */
  private onPageChange(): void {
    this.quality?.restartProbe();
    this.retryLoad();
    this.refresh();
  }

  private onVisibilityChange(): void {
    this.quality?.restartProbe(); // the frame already asked for may only come on return
    if (document.hidden) this.clock.pause(performance.now());
    else this.wake();
  }

  private onContextLost(): void {
    this.contextLost = true;
    this.clock.pause(performance.now());
    this.setState("still");
  }

  private onContextRestored(): void {
    this.contextLost = false;
    if (!this.nebula) return;
    this.nebula.handleContextRestored();
    void this.load(this.nebula);
  }

  // ---- Frames ----------------------------------------------------------------------

  /** Draw again soon, even if the sky is paused. */
  private refresh(): void {
    this.stale = true;
    this.wake();
  }

  /** Whether another frame is worth drawing. */
  private get busy(): boolean {
    if (this.state !== "live" || document.hidden) return false;
    return (
      !this.paused ||
      this.stale ||
      this.brightness !== pageBrightness() ||
      (this.nebula?.blending ?? false)
    );
  }

  /** Starts the frame loop if it is not running. It stops by itself when nothing changes. */
  private wake(): void {
    if (!this.busy) return;
    const now = performance.now();
    if (!this.paused) this.clock.start(now);
    if (this.frameRequest !== 0) return;
    this.lastFrame = now - this.frameInterval;
    this.quality?.restartProbe();
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.frameRequest = 0;
    if (!this.busy) return;
    this.frameRequest = requestAnimationFrame(this.frame);

    // Hold each tier to its own frame rate
    const sinceLast = now - this.lastFrame;
    const early = this.frameInterval - sinceLast;
    if (early > FRAME_TOLERANCE_MS) return;
    this.lastFrame = now - (early < 0 ? -early % this.frameInterval : 0);

    if (!this.paused) this.quality?.recordFrame(now);
    this.draw(now, Math.min(sinceLast / 1000, MAX_STEP_SECONDS));
  };

  private draw(now: number, dt: number): void {
    const { nebula } = this;
    if (!nebula) return;
    if (this.sizeChanged) this.fitToElement(nebula);
    this.stale = false;

    if (!this.paused && dt > 0) {
      const { frameDeltaSeconds } = this.clock.tick(now);
      const step = Math.min(frameDeltaSeconds, MAX_STEP_SECONDS);
      this.time = advanceSkyTime(this.time, step, this.surge);
      const input = this.parallax.update();
      const target = this.reducedMotion ? { x: 0, y: 0 } : parallaxTarget(input.x, input.y);
      this.offset.x = ease(this.offset.x, target.x, step, 3);
      this.offset.y = ease(this.offset.y, target.y, step, 3);
    }

    const wanted = pageBrightness();
    const eased = this.reducedMotion ? wanted : ease(this.brightness, wanted, dt, 3.5);
    this.brightness = Math.abs(eased - wanted) < 0.003 ? wanted : eased;

    nebula.render(
      { ...this.time, offsetX: this.offset.x, offsetY: this.offset.y, brightness: this.brightness },
      dt
    );
  }

  private fitToElement(nebula: NebulaRenderer): void {
    this.sizeChanged = false;
    const width = this.element.clientWidth || window.innerWidth;
    const height = this.element.clientHeight || window.innerHeight;
    const size = [width, height, window.devicePixelRatio].join();
    if (size === this.size) return;
    this.size = size;
    nebula.resize(width, height, window.devicePixelRatio);
    this.quality?.restartProbe();
  }
}

function pageBrightness(): number {
  return document.body.dataset.sky === "reading" ? READING_BRIGHTNESS : 1;
}

let sky: Sky | null = null;

/** Starts the sky, once per visit however often the page is swapped. */
export function startSky(): void {
  if (sky) return;
  const element = document.getElementById("sky");
  const canvas = element?.querySelector("canvas");
  if (element && canvas) sky = Sky.start(element, canvas);
}
