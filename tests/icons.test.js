import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sharp from "sharp";

const read = (path) => readFileSync(path, "utf8");
const file = (href) => `public${href}`;
const component = read("src/components/Favicons.astro");
const config = read("astro.config.mjs");

/** Every PNG icon that a page or the app manifest names, with the size it claims */
const pngs = [
  ...component.matchAll(/href="([^"]+\.png)" sizes="(\d+)x(\d+)"/g),
  ...config.matchAll(/src: "([^"]+\.png)",\s*sizes: "(\d+)x(\d+)"/g),
].map(([, href, width, height]) => ({ href, width: Number(width), height: Number(height) }));

describe("site icons", () => {
  it("names six pictures", () => expect(pngs).toHaveLength(6));

  it.each(pngs)("$href is square and as large as it claims", async ({ href, width, height }) => {
    expect(width).toBe(height);
    const picture = await sharp(readFileSync(file(href))).metadata();
    expect([picture.width, picture.height]).toEqual([width, height]);
  });

  it("holds the tab sizes in favicon.ico", () => {
    const ico = readFileSync(file("/favicon.ico"));
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico.readUInt8(6 + 16 * i));
    expect(sizes).toEqual([16, 32, 48]);
  });

  it.each(["src/pages/index.astro", "src/pages/404.astro", "src/layouts/BlogLayout.astro"])(
    "%s uses the shared icons only",
    (page) => {
      expect(read(page)).toContain("<Favicons />");
      expect(read(page)).not.toMatch(/rel="(icon|apple-touch-icon)"/);
    }
  );

  it("gives iPhones and Android a picture without see-through corners", async () => {
    for (const href of ["/favicons/face-apple-180.png", "/favicons/face-maskable-512.png"]) {
      expect(existsSync(file(href))).toBe(true);
      expect((await sharp(readFileSync(file(href))).stats()).isOpaque).toBe(true);
    }
  });
});
