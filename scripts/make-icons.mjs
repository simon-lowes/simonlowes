/**
 * Makes every site icon from one portrait photo:
 *   node scripts/make-icons.mjs <photo.jpg>
 *
 * The crops below fit the photo in use since December 2026 (1500 x 2000 px).
 * For another photo, set the centre of the face and how much around it to keep.
 * Browsers hold on to icons by address, so give changed files a new name too.
 */
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";

const FACE = { x: 735, y: 1130 };
/** Beanie edge to beard */
const CLOSE = 1060;
/** Android cuts its icons to any shape inside the middle 80%: more room around the face */
const ROOMY = CLOSE / 0.8;

const photo = process.argv[2];
if (!photo) throw new Error("Which photo? node scripts/make-icons.mjs <photo.jpg>");

/** A square cut from the photo, never stretched */
async function square(size, side = CLOSE) {
  const cut = Math.round(side);
  const image = sharp(photo)
    .extract({
      left: Math.round(FACE.x - cut / 2),
      top: Math.round(FACE.y - cut / 2),
      width: cut,
      height: cut,
    })
    .resize(size, size, { kernel: "lanczos3" })
    .removeAlpha();
  // Tab sizes lose their edges in the shrinking: give some back
  if (size <= 48) image.linear(1.05, -6).sharpen({ sigma: 0.6 });
  return image.png().toBuffer();
}

async function circle(size) {
  const r = size / 2;
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r}" fill="#fff"/></svg>`
  );
  return sharp(await square(size))
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An .ico holding PNG pictures */
function ico(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let offset = head.length;
  pictures.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size, at);
    head.writeUInt8(size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pictures.map(({ png }) => png)]);
}

const small = (png) => sharp(png).png({ palette: true, quality: 95, effort: 10 }).toBuffer();

await mkdir("public/favicons", { recursive: true });
const tabs = await Promise.all(
  [16, 32, 48].map(async (size) => ({ size, png: await circle(size) }))
);
await Promise.all([
  writeFile("public/favicon.ico", ico(tabs)),
  writeFile("public/favicons/face-96.png", await circle(96)),
  writeFile("public/favicons/face-192.png", await circle(192)),
  writeFile("public/favicons/face-512.png", await small(await circle(512))),
  writeFile("public/favicons/face-maskable-512.png", await small(await square(512, ROOMY))),
  // iPhones round the corners themselves and paint transparency black: a full square
  writeFile("public/favicons/face-apple-180.png", await square(180)),
]);
