import { test, expect } from "@playwright/test";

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
    await expect(blogTitle).toHaveText("Blog");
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

test("the name starts below the player, whatever the window's shape", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cookie_notice_dismissed", "true"));
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [932, 430], // a large phone on its side: two columns, taller than the window
    [956, 440],
    [1024, 500],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const [player, eyebrow, name] = await Promise.all(
      ["#bandcamp-player", ".artist-stage__eyebrow", ".artist-stage__name"].map((selector) =>
        page.locator(selector).evaluate((element) => {
          // Where it is laid out, not where its entrance animation has got to
          document.getAnimations().forEach((animation) => animation.finish());
          const { top, bottom } = element.getBoundingClientRect();
          return { top, bottom };
        })
      )
    );
    expect(eyebrow!.top, `${width}x${height}`).toBeGreaterThanOrEqual(player!.bottom);
    expect(name!.top, `${width}x${height}`).toBeGreaterThan(eyebrow!.top);
  }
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
