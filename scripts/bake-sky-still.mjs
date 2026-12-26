/**
 * Draws the still frames in public/sky/ from the live sky, for browsers that cannot
 * run it. Run again after changing the pictures, the shaders or the composition:
 *
 *   npm run build && npm run preview        (leave it running)
 *   node scripts/bake-sky-still.mjs http://localhost:4321
 *
 * CHROMIUM_PATH picks a browser other than Playwright's own.
 */
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp"; // comes with Astro

const base = process.argv[2] ?? "http://localhost:4321";
const out = fileURLToPath(new URL("../public/sky/", import.meta.url));

// WebP: a browser that cannot decode the live sky's AVIF pictures is one that needs these
const stills = [
  { file: "still.webp", width: 1920, height: 1200, scale: 1, quality: 62 },
  { file: "still-phone.webp", width: 860, height: 1200, scale: 1, quality: 60 }, // upright, 860px and wider
  { file: "still-poster.webp", width: 390, height: 844, scale: 2, quality: 60 }, // upright phones and tablets
  { file: "still-phone-wide.webp", width: 780, height: 390, scale: 2, quality: 60 },
];

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
for (const { file, width, height, scale, quality } of stills) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: scale,
    reducedMotion: "reduce", // starts, and stays, on the opening frame
    serviceWorkers: "block",
  });
  await page.addInitScript(() => localStorage.setItem("starfield-quality-preference", "high"));
  await page.goto(base);
  await page.addStyleTag({ content: "body > *:not(#sky) { visibility: hidden !important }" });
  await page.waitForSelector('#sky[data-state="live"]', { timeout: 60000 });
  await page.waitForTimeout(500);
  const info = await sharp(await page.screenshot())
    .webp({ quality, effort: 6 })
    .toFile(out + file);
  process.stdout.write(`${file} ${info.width}x${info.height} ${info.size} bytes\n`);
  await page.close();
}
await browser.close();
