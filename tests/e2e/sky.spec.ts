import { test, expect, type Page } from "@playwright/test";

/**
 * The live sky. CI draws it in software, so the window is small and the lowest tier is
 * pinned. These specs look at what reaches the screen: pictures of the page with
 * everything but the sky hidden.
 */

test.use({ viewport: { width: 640, height: 400 } });

const SKY = "#sky";
/** The dark ground alone averages about 12; the sky, live or still, about 40. */
const BARE_PAGE = 25;
const CREDIT_LINK = "https://esahubble.org/images/heic1808a/";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("starfield-quality-preference", "low");
    localStorage.setItem("cookie_notice_dismissed", "true");
    // Count drawing contexts, so a restart of the sky cannot go unnoticed
    const counter = window as unknown as { skyContexts: Set<unknown> };
    counter.skyContexts = new Set();
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: never[]) {
      const context = (original as (..._args: never[]) => unknown).apply(this, args);
      if ((args[0] as unknown) === "webgl2" && context) counter.skyContexts.add(context);
      return context;
    } as typeof original;
  });
});

const state = (page: Page, value: string) =>
  expect(page.locator(SKY)).toHaveAttribute("data-state", value, { timeout: 30_000 });

/** Red, green and blue of a small picture of the sky alone, 0 to 255. */
async function look(page: Page): Promise<number[]> {
  await page.evaluate(() => {
    if (document.getElementById("sky-only")) return;
    const style = document.createElement("style");
    style.id = "sky-only";
    style.textContent = "body > *:not(#sky) { visibility: hidden !important }";
    document.head.append(style);
  });
  const png = (await page.screenshot()).toString("base64");
  await page.evaluate(() => document.getElementById("sky-only")?.remove());
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(160, 100);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0, 160, 100);
    return [...context.getImageData(0, 0, 160, 100).data].filter((_, i) => i % 4 !== 3);
  }, png);
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const difference = (a: number[], b: number[]) => mean(a.map((v, i) => Math.abs(v - b[i]!)));

/** Past the fade-in, so only the sky's own movement is left. */
async function settled(page: Page): Promise<void> {
  await state(page, "live");
  await expect
    .poll(() => page.locator(`${SKY} canvas`).evaluate((el) => getComputedStyle(el).opacity))
    .toBe("1");
}

test("draws a picture that keeps moving, and Pause and Resume stop and start it", async ({
  page,
}) => {
  await page.goto("/");
  await settled(page);
  const first = await look(page);
  expect(mean(first)).toBeGreaterThan(BARE_PAGE);
  expect(Math.max(...first)).toBeGreaterThan(120);
  await page.waitForTimeout(2500);
  expect(difference(first, await look(page))).toBeGreaterThan(0.3);

  const toggle = page.locator("[data-cosmos-toggle]");
  await expect(toggle).toHaveText("Pause sky");
  await expect(toggle).toHaveAccessibleName("Pause sky"); // what it shows is what it is called
  await toggle.click();
  await expect(toggle).toHaveText("Resume sky");
  await expect(toggle).toHaveAccessibleName("Resume sky");
  await page.waitForTimeout(300);
  const held = await look(page);
  await page.waitForTimeout(2000);
  expect(difference(held, await look(page))).toBe(0);

  await toggle.click();
  await expect(toggle).toHaveText("Pause sky");
  await page.waitForTimeout(250);
  const resumed = await look(page);
  expect(difference(held, resumed)).toBeLessThan(3); // carries on from there, no leap
  await page.waitForTimeout(2500);
  expect(difference(resumed, await look(page))).toBeGreaterThan(0.3);
});

test("is still from the start under reduced motion, and pauses if it is turned on later", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await settled(page);
  const toggle = page.locator("[data-cosmos-toggle]");
  await expect(toggle).toHaveText("Resume sky");
  const first = await look(page);
  expect(mean(first)).toBeGreaterThan(BARE_PAGE);
  await page.waitForTimeout(1500);
  expect(difference(first, await look(page))).toBe(0);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await toggle.click();
  await expect(toggle).toHaveText("Pause sky");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(toggle).toHaveText("Resume sky");
});

test("Shift sky moves the view on without starting over, and wakes a paused sky", async ({
  page,
}) => {
  await page.goto("/");
  await settled(page);
  await expect(page.locator("[data-cosmos-label]")).toHaveText("Lagoon Nebula");
  await page.locator("[data-cosmos-toggle]").click();
  await page.waitForTimeout(300);
  const before = await look(page);

  const shift = page.locator("[data-cosmos-shift]");
  for (let i = 0; i < 5; i++) await shift.click();
  await expect(page.locator("[data-cosmos-toggle]")).toHaveText("Pause sky");
  await expect
    .poll(async () => difference(before, await look(page)), { timeout: 15_000 })
    .toBeGreaterThan(4);
  await expect(page.locator("[data-cosmos-label]")).toHaveText("Lagoon Nebula");
  await state(page, "live");
  expect(await contexts(page)).toBe(1);
});

test("a pause in the middle of a shift does not leave the rest of it for Resume", async ({
  page,
}) => {
  await page.goto("/");
  await settled(page);
  const toggle = page.locator("[data-cosmos-toggle]");
  await page.locator("[data-cosmos-shift]").click();
  await page.waitForTimeout(1200);
  await toggle.click();
  await page.waitForTimeout(300);
  const held = await look(page);
  await toggle.click();
  await page.waitForTimeout(700);
  await toggle.click();
  await page.waitForTimeout(300);
  // The everyday speed gives 2 to 3.5 here; the rest of a surge gives more than 10
  expect(difference(held, await look(page))).toBeLessThan(6);
});

for (const notice of [false, true]) {
  test(`nothing cuts a band out of a phone's sky, ${notice ? "with" : "without"} the cookie notice`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 660 });
    if (notice) {
      await page.addInitScript(() => localStorage.removeItem("cookie_notice_dismissed"));
    }
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<body style="margin:0;background:#303030"><script>parent.postMessage("playerinited", "*")</script>',
      })
    );
    await page.route("https://*.bcbits.com/**", (route) => route.fulfill({ body: "" }));
    await page.goto("/");
    await settled(page);
    await expect(page.locator("#bandcamp-player")).toHaveClass(/is-loaded/);
    await page.waitForTimeout(500); // the embed's own fade
    await page.addStyleTag({
      content:
        "body > *:not(#sky, #bandcamp-player, #cookie-message) { visibility: hidden !important; background: none }",
    });
    const png = (await page.screenshot()).toString("base64");
    const top = notice ? (await page.locator("#cookie-message").boundingBox())!.height + 1 : 1;
    const step = await page.evaluate(
      async ([data, first]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
        context.drawImage(image, 0, 0);
        const row = (y: number) => {
          const pixels = context.getImageData(0, y, image.width, 1).data;
          return pixels.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0) / (image.width * 3);
        };
        let most = 0;
        for (let y = Math.ceil(first) + 1; y < image.height - 61; y++)
          most = Math.max(most, Math.abs(row(y) - row(y - 1)));
        return most;
      },
      [png, top] as const
    );
    expect(step).toBeLessThan(6); // gas changes by 2 or so from one row to the next
  });
}

test.describe("text over the sky", () => {
  /** Contrast of each piece of homepage text with the 99th percentile of what is behind it. */
  async function contrasts(page: Page): Promise<Record<string, number>> {
    const items = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".artist-stage__eyebrow, .artist-stage__tagline, .releases-strip__pick > span:last-child, .social-name, .sky-credit, .sky-credit a"
        ),
      ].flatMap((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const { left, top, width, height } = range.getBoundingClientRect();
        if (width === 0) return []; // a song that is not in this visit's line-up
        // Not what the player or the dock covers
        const front = document.elementFromPoint(left + width / 2, top + height / 2);
        if (!front || !(front === element || element.contains(front) || front.contains(element)))
          return [];
        const color = getComputedStyle(element)
          .color.match(/[\d.]+/g)!
          .map(Number);
        return [
          { name: element.textContent!.trim().slice(0, 16), left, top, width, height, color },
        ];
      })
    );
    const hide = await page.addStyleTag({
      content:
        "* { color: transparent !important; text-decoration-color: transparent !important; transition: none !important }",
    });
    const png = (await page.screenshot()).toString("base64");
    await hide.evaluate((element) => (element as HTMLElement).remove());
    return page.evaluate(
      async ([data, texts]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
        context.drawImage(image, 0, 0);
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((v) =>
            v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4
          );
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const result: Record<string, number> = {};
        for (const { name, left, top, width, height, color } of texts) {
          const pixels = context.getImageData(left, top, width, height).data;
          const behind: number[][] = [];
          for (let i = 0; i < pixels.length; i += 4) behind.push([...pixels.slice(i, i + 3)]);
          behind.sort((a, b) => luminance(a) - luminance(b));
          const bright = behind[Math.floor(behind.length * 0.99)]!;
          const alpha = color[3] ?? 1;
          const text = bright.map((v, i) => color[i]! * alpha + v * (1 - alpha));
          result[name] = (luminance(text) + 0.05) / (luminance(bright) + 0.05);
        }
        return result;
      },
      [png, items] as const
    );
  }

  for (const [width, height] of [
    [390, 844],
    [667, 375], // phones on their side: the text reaches most of the way across
    [844, 390],
    [932, 430],
    [720, 450], // a laptop at 200% zoom
    [1024, 768],
    [1440, 900],
  ] as const) {
    test(`keeps its contrast at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await settled(page);
      // Moments at which the bright bank has drifted furthest behind the text, and the start
      for (const moment of [0, 120, 260, 460, 680]) {
        await page.evaluate((detail) => {
          dispatchEvent(new CustomEvent("cosmos:seek", { detail }));
        }, moment);
        await page.waitForTimeout(250);
        const found = await contrasts(page);
        expect(Object.keys(found).length).toBeGreaterThan(1);
        for (const [name, contrast] of Object.entries(found)) {
          expect(contrast, `${name} at ${moment} s`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});

const contexts = (page: Page) =>
  page.evaluate(() => (window as unknown as { skyContexts: Set<unknown> }).skyContexts.size);

test("one sky lives through navigation, and dims where people read", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.locator("[data-cosmos-toggle]").click();
  await page.waitForTimeout(300);
  const home = mean(await look(page));
  await page.locator(`${SKY} canvas`).evaluate((el) => {
    (el as HTMLCanvasElement & { mark?: string }).mark = "same";
  });

  await page.locator('.blog-panel__more a[href="/blog/"]').click();
  await expect(page).toHaveURL("/blog/");
  await expect.poll(async () => mean(await look(page))).toBeLessThan(home * 0.85);
  await page.locator('.blog-list a[href="/blog/hello/"]').click();
  await expect(page).toHaveURL("/blog/hello/");
  await page.locator('.blog-nav a[href="/"]').first().click();
  await expect(page).toHaveURL("/");

  // Still paused, still the same canvas and context, and as bright as before
  await expect(page.locator("[data-cosmos-toggle]")).toHaveText("Resume sky");
  await expect(page.locator("canvas")).toHaveCount(1);
  const mark = await page
    .locator(`${SKY} canvas`)
    .evaluate((el) => (el as HTMLCanvasElement & { mark?: string }).mark);
  expect(mark).toBe("same");
  expect(await contexts(page)).toBe(1);
  await expect
    .poll(async () => Math.abs(mean(await look(page)) - home), { timeout: 10_000 })
    .toBeLessThan(1);

  // One press is one change: nothing was bound twice on the way
  await page.locator("[data-cosmos-toggle]").click();
  await expect(page.locator("[data-cosmos-toggle]")).toHaveText("Pause sky");
});

test("is as good after ten hours", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await settled(page);
  await page.evaluate(() => dispatchEvent(new CustomEvent("cosmos:seek", { detail: 36_000 })));
  await page.waitForTimeout(500);
  const later = await look(page);
  expect(mean(later)).toBeGreaterThan(BARE_PAGE);
  expect(Math.max(...later)).toBeGreaterThan(120);
});

test.describe("when it cannot be drawn", () => {
  const expectStill = async (page: Page) => {
    await state(page, "still");
    const background = await page
      .locator(SKY)
      .evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(background).toContain("/sky/still");
    await expect
      .poll(async () => mean(await look(page)), { timeout: 10_000 })
      .toBeGreaterThan(BARE_PAGE);
    await expect(page.locator(".artist-stage__name")).toBeVisible();
    // Nothing to shift or pause
    await expect(page.locator("[data-cosmos-shift]")).toBeDisabled();
    await expect(page.locator("[data-cosmos-toggle]")).toBeDisabled();
  };

  test("a picture that fails to load leaves the still frame", async ({ page }) => {
    await page.route("**/sky/gas-*", (route) => route.abort());
    await page.goto("/");
    await expectStill(page);
  });

  test("so does a browser that cannot decode the pictures", async ({ page }) => {
    await page.route("**/*.avif", (route) =>
      route.fulfill({ contentType: "image/avif", body: "not a picture" })
    );
    await page.goto("/");
    await expectStill(page);
  });

  test("so does a script that never arrives", async ({ page }) => {
    await page.route(/SpaceBackground.*\.js/, (route) => route.abort());
    const stills: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/sky/still")) stills.push(request.url());
    });
    await page.goto("/");
    await expect(page.locator("[data-cosmos-toggle]")).toBeDisabled();
    await page.waitForTimeout(1500);
    expect(stills).toEqual([]); // not paid for unless it is needed
    await expect
      .poll(async () => mean(await look(page)), { timeout: 15_000 })
      .toBeGreaterThan(BARE_PAGE);
    await expect(page.locator("[data-cosmos-shift]")).toBeDisabled();
  });

  test("one failed download is tried again, and the sky comes alive", async ({ page }) => {
    let failures = 1;
    await page.route("**/sky/veil-*", (route) =>
      failures-- > 0 ? route.abort() : route.continue()
    );
    await page.goto("/");
    await state(page, "still");
    await settled(page);
    await expect(page.locator("[data-cosmos-toggle]")).toBeEnabled();
  });

  test("a page change tries again too", async ({ page }) => {
    let blocked = true;
    await page.route("**/sky/veil-*", (route) => (blocked ? route.abort() : route.continue()));
    await page.goto("/");
    await state(page, "still");
    await page.waitForTimeout(6000); // past the try it makes by itself
    await state(page, "still");
    blocked = false;
    await page.locator('.blog-panel__more a[href="/blog/"]').click();
    await expect(page).toHaveURL("/blog/");
    await state(page, "live");
  });

  test("a large picture that will not load leaves the small one", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("starfield-quality-preference", "high"));
    await page.route("**/sky/gas-3072*", (route) => route.abort());
    const small = page.waitForRequest("**/sky/gas-2048*");
    await page.goto("/");
    await small;
    await state(page, "live");
  });

  test("a browser without WebGL2 gets the still frame", async ({ page }) => {
    await page.addInitScript(() => {
      HTMLCanvasElement.prototype.getContext = (() => null) as never;
    });
    await page.goto("/");
    await expectStill(page);
  });

  const loseContext = (page: Page) =>
    page.locator(`${SKY} canvas`).evaluate((el) => {
      const gl = (el as HTMLCanvasElement).getContext("webgl2")!;
      const extension = gl.getExtension("WEBGL_lose_context")!;
      (window as unknown as { restore: () => void }).restore = () => extension.restoreContext();
      extension.loseContext();
    });
  const restoreContext = (page: Page) =>
    page.evaluate(() => (window as unknown as { restore: () => void }).restore());

  test("reduced motion turned on meanwhile is kept when the sky comes back", async ({ page }) => {
    await page.goto("/");
    await settled(page);
    await loseContext(page);
    await state(page, "still");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await restoreContext(page);
    await settled(page);
    await expect(page.locator("[data-cosmos-toggle]")).toHaveText("Resume sky");
    const first = await look(page);
    await page.waitForTimeout(1500);
    expect(difference(first, await look(page))).toBe(0);
  });

  test("a lost graphics context shows the still and comes back by itself", async ({ page }) => {
    await page.goto("/");
    await settled(page);
    await loseContext(page);
    await expectStill(page);
    await restoreContext(page);
    await settled(page);
    const first = await look(page);
    expect(mean(first)).toBeGreaterThan(BARE_PAGE);
    await page.waitForTimeout(2500);
    expect(difference(first, await look(page))).toBeGreaterThan(0.3);
    await expect(page.locator("[data-cosmos-toggle]")).toBeEnabled();
  });
});

test.describe("credit", () => {
  for (const path of ["/", "/blog/", "/blog/hello/", "/no-such-page/"]) {
    test(`is whole, visible and linked on ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 660 }); // a phone, its browser bars showing
      await page.goto(path);
      const credit = page.locator(".sky-credit");
      await expect(credit).toHaveCount(1);
      await expect(credit).toHaveText(
        "Sky: “Lagoon Nebula”, NASA, ESA, STScI, CC BY 4.0, recoloured and animated"
      );
      await expect(credit).toBeInViewport({ ratio: 1 });
      const link = credit.locator(`a[href="${CREDIT_LINK}"]`);
      await expect(link).toHaveText("“Lagoon Nebula”, NASA, ESA, STScI");
      await expect(
        credit.locator('a[href="https://creativecommons.org/licenses/by/4.0/"]')
      ).toHaveText("CC BY 4.0");
    });
  }

  test("link opens the image's page, by mouse and by keyboard", async ({ page, context }) => {
    await context.route("https://esahubble.org/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Lagoon Nebula</title>" })
    );
    await page.goto("/");
    const link = page.locator(`.sky-credit a[href="${CREDIT_LINK}"]`);
    const [byMouse] = await Promise.all([context.waitForEvent("page"), link.click()]);
    expect(byMouse.url()).toBe(CREDIT_LINK);
    await byMouse.close();

    // Reachable with the Tab key alone
    await page.locator("footer nav a").last().focus();
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    const [byKey] = await Promise.all([context.waitForEvent("page"), page.keyboard.press("Enter")]);
    expect(byKey.url()).toBe(CREDIT_LINK);
  });

  test("folds away once it has been readable for a while, and comes back when asked", async ({
    page,
  }) => {
    await page.goto("/");
    await settled(page);
    const credit = page.locator(".sky-credit");
    const open = page.getByRole("button", { name: "Sky credit", exact: true });
    await page.waitForTimeout(5_000);
    await expect(credit).toBeVisible();
    await expect(open).toBeHidden();
    await expect(credit).toBeHidden({ timeout: 15_000 });
    await expect(open).toBeVisible();

    // It stays folded round the site, and says it all again when asked, until closed
    await page.evaluate(() => document.querySelector<HTMLElement>('a[href="/blog/"]')!.click());
    await expect(page).toHaveURL("/blog/");
    await expect(open).toBeVisible();
    await open.click();
    await expect(credit).toHaveText(
      "Sky: “Lagoon Nebula”, NASA, ESA, STScI, CC BY 4.0, recoloured and animated"
    );
    await page.mouse.move(5, 5);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.waitForTimeout(12_000);
    await expect(credit).toBeVisible();

    // The next visit shows it in full again
    await page.goto("/");
    await expect(credit).toBeVisible();
  });

  test("on the smallest phones it waits until it has been scrolled to", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 454 });
    await page.goto("/");
    await settled(page);
    const credit = page.locator(".sky-credit");
    await page.waitForTimeout(12_000);
    await expect(credit).toBeVisible();
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect(credit).toBeHidden({ timeout: 20_000 });
  });

  test("can be closed at once, by keyboard too, and waits while someone is on it", async ({
    page,
  }) => {
    await page.goto("/");
    await settled(page);
    const credit = page.locator(".sky-credit");
    await credit.locator("a").first().focus();
    await page.waitForTimeout(12_000);
    await expect(credit).toBeVisible();
    await page.getByRole("button", { name: "Fold the sky credit away" }).focus();
    await page.keyboard.press("Enter");
    await expect(credit).toBeHidden();
    await expect(page.getByRole("button", { name: "Sky credit", exact: true })).toBeFocused();
  });

  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [640, 360],
    [844, 390],
    [768, 1024],
    [1100, 700],
    [1440, 900],
  ] as const) {
    test(`stays clear of its neighbours at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript(() => localStorage.removeItem("cookie_notice_dismissed"));
      await page.goto("/");
      await expect(page.locator("#cookie-message")).toBeVisible();
      await page.evaluate(() => {
        document.getElementById("motion-prompt")!.style.opacity = "1";
        document.getElementById("motion-prompt")!.style.display = "flex";
      });
      // On a small phone both notices at once push the page past the window
      await page.locator(".sky-credit").scrollIntoViewIfNeeded();
      const clear = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const credit = box(".sky-credit");
        const apart = (other: DOMRect) =>
          other.bottom <= credit.top + 0.5 ||
          other.top >= credit.bottom - 0.5 ||
          other.right <= credit.left + 0.5 ||
          other.left >= credit.right - 0.5;
        const target = document.querySelector(".sky-credit a")!;
        const area = getComputedStyle(target, "::after");
        return {
          icons: apart(box("footer nav")),
          cookies: apart(box("#cookie-message")),
          motion: apart(box("#motion-prompt")),
          player: apart(box("#bandcamp-player")),
          // Beside the icons on a short, wide screen
          low: innerHeight >= 480 || box(".footer-dock").height < 64,
          inside: credit.left >= 0 && credit.right <= innerWidth && credit.bottom <= innerHeight,
          tapHeight: parseFloat(area.height),
        };
      });
      expect(clear).toMatchObject({
        icons: true,
        cookies: true,
        motion: true,
        player: true,
        inside: true,
      });
      expect(clear.low).toBe(true);
      expect(clear.tapHeight).toBeGreaterThanOrEqual(40);
    });
  }
});
