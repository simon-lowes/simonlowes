/**
 * Sizes and placement: how large to draw, which textures to load, and where each
 * sheet of the picture sits for a given window shape. Plain arithmetic, no GPU.
 */

import type { QualityConfig } from "../quality";

/** x and y centre, half width, half height, all in screen heights at the sheet's depth. */
export type SheetBox = readonly [number, number, number, number];

export interface SkyLayout {
  gas: SheetBox;
  ridge: SheetBox;
  veil: SheetBox;
  /** Where the bright cavity sits on screen, in screen heights from the centre */
  core: readonly [number, number];
  /** Headline area to hold back: centre xy and spread xy as fractions of the screen */
  textArea: readonly [number, number, number, number];
  /** Half width and half height of the part of it held back in full, before the fade */
  textHold: readonly [number, number];
  /** How strongly: highlight compression, overall dimming */
  textLimit: readonly [number, number];
  /** Brightest the broad glow of the gas may be behind it, in linear light before exposure */
  textCeiling: number;
  exposure: number;
}

const GAS_SHAPE = 1.418; // width / height of the gas picture
const RIDGE_SHAPE = 1.937;
const VEIL_SHAPE = 1.87;

/** Where the homepage text ends in a roomy landscape window, as a fraction of its width. */
const TEXT_REACH = 0.49;

/**
 * How much further across than that the text reaches in a landscape window this many
 * CSS pixels wide. The text keeps its size while the window narrows (and below 860 px
 * the page is a single column), so on a phone held sideways it runs to about 70%.
 * Fitted to the homepage; tests/e2e/sky.spec.ts measures the contrast it is there for.
 */
export function textOverreach(width: number): number {
  return Math.min(0.31, Math.max(0, 0.25 + 305 / width - TEXT_REACH));
}

/**
 * Upright windows narrower than this show the homepage as a poster: open sky on top,
 * text low over a scrim of its own (the compact shell in style.css). So the nebula sits
 * high and bright, and nothing is held back for a headline.
 */
const POSTER_WIDTH = 860;

/** The composition for a window of this width / height, this many CSS pixels wide. */
export function skyLayout(aspect: number, width: number): SkyLayout {
  const portrait = aspect < 1;
  const poster = portrait && width < POSTER_WIDTH;
  const over = portrait ? 0 : textOverreach(width);
  const gasH = poster ? 0.72 : portrait ? 0.62 : Math.max(0.74, (aspect * 0.69) / GAS_SHAPE);
  const gasW = gasH * GAS_SHAPE;
  const core = portrait
    ? ([0, poster ? 0.22 : 0.14] as const)
    : ([Math.min(0.22, aspect * 0.1375) + over * aspect * 0.7, 0.09] as const); // clear of the text
  const ridgeW = portrait ? 0.8 : Math.max(0.8, aspect * 0.5);
  const veilH = Math.max(0.72, (aspect * 0.72) / VEIL_SHAPE);
  return {
    // The cavity is at 41% across and 47% down the picture
    gas: [core[0] + (0.5 - 0.41) * 2 * gasW, core[1] - (0.5 - 0.47) * 2 * gasH, gasW, gasH],
    // Tied to the right edge of the window, so the end of the picture stays out of view
    ridge: [
      aspect * 0.5 + (portrait ? 0.32 : 0.17) - ridgeW,
      portrait ? -0.4 : -0.37 - (ridgeW - 0.8) * 0.35,
      ridgeW,
      ridgeW / RIDGE_SHAPE,
    ],
    veil: [0, 0, veilH * VEIL_SHAPE, veilH],
    core,
    textArea: poster
      ? [0.5, 0.2, 0.95, 0.24]
      : portrait
        ? [0.42, 0.64, 0.95, 0.34]
        : [0.33, 0.5, 0.24, 0.37],
    textHold: [over, over], // the full width of the text, and the height it scrolls through
    textLimit: portrait ? [6.5, 0.45] : [13, 0.34],
    textCeiling: 0.32,
    exposure: portrait && !poster ? 0.72 : 0.8,
  };
}

// ---- Buffers -------------------------------------------------------------------

type BufferLimits = Pick<
  QualityConfig,
  "pixelRatioLimit" | "maxScreenPixels" | "gasScale" | "maxGasPixels"
>;

/** Device pixels per CSS pixel to draw at, within the tier's limits. */
export function pixelRatioFor(
  width: number,
  height: number,
  devicePixelRatio: number,
  limits: BufferLimits
): number {
  const ratio = Math.min(devicePixelRatio || 1, limits.pixelRatioLimit);
  return Math.min(ratio, Math.sqrt(limits.maxScreenPixels / Math.max(1, width * height)));
}

/** Size of the gas pass for a screen buffer: the tier's scale, never more than its pixel cap. */
export function gasSize(
  bufferWidth: number,
  bufferHeight: number,
  limits: BufferLimits
): { width: number; height: number } {
  const cap = Math.sqrt(limits.maxGasPixels / Math.max(1, bufferWidth * bufferHeight));
  const scale = Math.min(limits.gasScale, cap);
  // Rounding down keeps the result under the cap
  const round = scale < limits.gasScale ? Math.floor : Math.round;
  return {
    width: Math.max(1, round(bufferWidth * scale)),
    height: Math.max(1, round(bufferHeight * scale)),
  };
}

// ---- Textures ------------------------------------------------------------------

export type TextureSet = "small" | "large";

/** Width of the gas picture in the small set. */
const SMALL_GAS_WIDTH = 2048;

/**
 * The large pictures are worth their download only when the tier can show them and
 * the gas pass spreads the small one over about as many pixels as it has.
 */
export function textureSetFor(
  gas: { width: number; height: number },
  largeTextures: boolean
): TextureSet {
  if (!largeTextures) return "small";
  const { gas: box } = skyLayout(gas.width / gas.height, Infinity); // width moves it, no more
  return box[2] * 2 * gas.height > SMALL_GAS_WIDTH * 0.9 ? "large" : "small";
}
