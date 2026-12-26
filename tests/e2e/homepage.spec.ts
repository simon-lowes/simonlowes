import { test, expect, type Page } from "@playwright/test";

test.describe("Homepage", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("should have correct title", async ({ page }) => {
    await expect(page).toHaveTitle("Simon Lowes - Musician");
  });

  test("should have meta description", async ({ page }) => {
    const description = page.locator('meta[name="description"]');
    await expect(description).toHaveAttribute("content", /Simon Lowes/);
  });

  test("should have Open Graph tags", async ({ page }) => {
    const ogTitle = page.locator('meta[property="og:title"]');
    await expect(ogTitle).toHaveAttribute("content", "Simon Lowes - Musician");
  });

  test("should have skip link for accessibility", async ({ page }) => {
    const skipLink = page.locator(".skip-link");
    await expect(skipLink).toHaveText("Skip to main content");
    await expect(skipLink).toHaveAttribute("href", "#main-content");
  });

  test("should have main content area", async ({ page }) => {
    const main = page.locator("#main-content");
    await expect(main).toBeVisible();
  });

  test("should have blog section", async ({ page }) => {
    const blogPanel = page.locator(".blog-panel");
    await expect(blogPanel).toBeVisible();

    const blogTitle = page.locator(".blog-panel__title");
    await expect(blogTitle).toHaveText("Blog", { useInnerText: true });
  });

  test("should have footer with social links", async ({ page }) => {
    const footer = page.locator("footer");
    await expect(footer).toBeVisible();

    // Check for at least some social links
    const socialLinks = footer.locator("a");
    expect(await socialLinks.count()).toBeGreaterThan(5);
  });

  test("social links should open in new tab", async ({ page }) => {
    const socialLinks = page.locator('footer a[target="_blank"]');
    const count = await socialLinks.count();

    for (let i = 0; i < count; i++) {
      const link = socialLinks.nth(i);
      await expect(link).toHaveAttribute("rel", /noopener/);
    }
  });
});

test.describe("the first screen", () => {
  test.beforeEach(({ page }) =>
    page.addInitScript(() => localStorage.setItem("cookie_notice_dismissed", "true"))
  );
  const box = (page: Page, selector: string) =>
    page.locator(selector).evaluate((element) => {
      // Where it is laid out, not where its entrance animation has got to
      document.getAnimations().forEach((animation) => animation.finish());
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    });

  test("on desktop the name starts below the player", async ({ page }) => {
    for (const [width, height] of [
      [860, 500],
      [1024, 500],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      const player = await box(page, "#bandcamp-player");
      const eyebrow = await box(page, ".artist-stage__eyebrow");
      expect(eyebrow.top, `${width}x${height}`).toBeGreaterThanOrEqual(player.bottom);
    }
  });

  // The window with the browser's own bars showing. Smaller ones than these scroll.
  for (const [device, width, height] of [
    ["iPhone SE", 375, 553],
    ["a small Android phone", 360, 640],
    ["iPhone 15", 393, 659],
    ["iPhone 13 Pro Max", 428, 735],
    ["a phone on its side", 844, 340],
    ["a large phone on its side", 932, 370],
    ["iPad mini", 744, 1026],
  ] as const) {
    for (const letters of ["as here", "a little wider"]) {
      test(`shows everything at once on ${device}, nothing covered, letters ${letters}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await page.goto("/");
        if (letters !== "as here") {
          // Devices space the same font differently: 1% more once wrapped the tagline on CI
          await page.addStyleTag({ content: "body { letter-spacing: 0.02em }" });
        }
        const player = await box(page, "#bandcamp-player");
        for (const selector of [
          ".sky-console",
          ".artist-stage__eyebrow",
          ".artist-stage__name",
          ".artist-stage__tagline",
          ".releases-strip",
          ".blog-panel",
          "footer nav",
          ".sky-credit",
        ]) {
          const { top, bottom, left, right } = await box(page, selector);
          expect(top, selector).toBeGreaterThanOrEqual(0);
          expect(bottom, selector).toBeLessThanOrEqual(player.top);
          // The icons' tap areas reach a little into the margin
          expect(left, selector).toBeGreaterThanOrEqual(8);
          expect(right, selector).toBeLessThanOrEqual(width - 8);
        }
        const buttons = page.locator(
          ".sky-console button, .releases-strip button:visible, .blog-panel a"
        );
        for (const button of await buttons.all()) {
          expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
      });
    }
  }

  test("the line above the name stays one line in a wider monospace font", async ({ page }) => {
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [667, 375],
      [844, 340],
      [932, 370],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      // Phones bring their own monospace font. Extra spacing stands in for the widest,
      // about 0.05em a letter more than the usual 0.6em
      await page.addStyleTag({
        content: ".artist-stage__eyebrow { letter-spacing: 0.098em !important }",
      });
      const { top, bottom } = await box(page, ".artist-stage__eyebrow");
      expect(bottom - top, `${width}x${height}`).toBeLessThan(26);
    }
  });

  test("a long blog title is cut short, not the page made wider", async ({ page }) => {
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [667, 375],
      [844, 390],
      [768, 1024],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await page
        .locator(".blog-panel__item a")
        .first()
        .evaluate((link) => {
          link.textContent =
            "Recording Slow Motion: the guitars after midnight, the long takes and the last mix";
        });
      const at = `${width}x${height}`;
      expect(await page.evaluate(() => document.documentElement.scrollWidth), at).toBe(width);
      const title = await box(page, ".blog-panel__item a");
      const more = await box(page, ".blog-panel__more a");
      expect(title.right, at).toBeLessThanOrEqual(more.left);
      expect(more.right, at).toBeLessThanOrEqual(width - 16);
    }
  });

  test("much larger text wraps, and nothing runs off the side", async ({ page }) => {
    await page.addInitScript(() => {
      addEventListener("DOMContentLoaded", () => {
        document.documentElement.style.fontSize = "32px";
      });
    });
    for (const [width, height] of [
      [390, 844],
      [744, 1026],
      [844, 390],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const path of ["/", "/blog/", "/no-such-page/"]) {
        await page.goto(path);
        const over = await page.evaluate(() =>
          [...document.querySelectorAll("main *, footer *")]
            .filter((e) => e.getBoundingClientRect().width > 0)
            .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .map((e) => e.className || e.tagName)
        );
        expect(over, `${path} at ${width}x${height}`).toEqual([]);
      }
    }
  });

  test("a smaller phone scrolls, and everything comes clear of the player", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 454 });
    await page.goto("/");
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const player = await box(page, "#bandcamp-player");
    expect((await box(page, ".sky-credit")).bottom).toBeLessThanOrEqual(player.top);
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  });
});

test("each page's stylesheet address changes with its contents", async ({ page }) => {
  for (const path of ["/", "/blog/", "/blog/hello/", "/no-such-page/"]) {
    await page.goto(path);
    await expect(page.locator('head link[href^="/css/style.css"]')).toHaveAttribute(
      "href",
      /^\/css\/style\.css\?v=[0-9a-f]{10}$/
    );
  }
});

test.describe("Cookie Notice", () => {
  test("should display cookie notice", async ({ page }) => {
    await page.goto("/");
    const cookieNotice = page.locator("#cookie-message");
    await expect(cookieNotice).toBeVisible();
  });

  test("should close when dismiss button clicked", async ({ page }) => {
    await page.goto("/");
    const cookieNotice = page.locator("#cookie-message");
    const dismissBtn = page.locator("[data-cookie-dismiss]");

    await expect(cookieNotice).toBeVisible();
    await dismissBtn.click();
    await expect(cookieNotice).toBeHidden();
  });

  test("should close on Escape key", async ({ page }) => {
    await page.goto("/");
    const cookieNotice = page.locator("#cookie-message");

    await expect(cookieNotice).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cookieNotice).toBeHidden();
  });

  test("does not steal focus or trap the Tab key", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#cookie-message")).toBeVisible();
    // A polite status region is announced without taking focus
    expect(await page.evaluate(() => document.activeElement?.id ?? "")).not.toBe("cookie-message");
    // Tab moves through the page, not round and round the OK button
    const ids = new Set<string>();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      ids.add(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 60) ?? ""));
    }
    expect(ids.size).toBeGreaterThan(2);
  });

  test("stays hidden for returning visitors", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("cookie_notice_dismissed", "true"));
    await page.goto("/");
    await expect(page.locator("#cookie-message")).toBeHidden();
    await expect(page.locator("#cookie-message")).toHaveAttribute("hidden", "");
  });
});
