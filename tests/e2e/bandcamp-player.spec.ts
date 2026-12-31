import { test, expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

test.describe("Bandcamp player", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    // Dismiss the cookie notice so it cannot overlap anything
    await page.keyboard.press("Escape");
  });

  test("sits in the top bar as a labelled region", async ({ page }) => {
    const player = page.locator("#bandcamp-player");
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute("role", "region");
    // "Bandcamp player" normally; "Site player" once the fallback has taken over
    await expect(player).toHaveAttribute("aria-label", /(Bandcamp|Site) player/);

    // The bar is fixed at the top of the viewport
    const box = await player.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeLessThan(100);
  });

  test("facade links to the release on Bandcamp in a new tab", async ({ page }) => {
    const facade = page.locator("#bandcamp-player .bc-player__facade");
    await expect(facade).toHaveAttribute("href", /bandcamp\.com/);
    await expect(facade).toHaveAttribute("target", "_blank");
    await expect(facade).toHaveAttribute("rel", /noopener/);
    await expect(facade.locator(".bc-player__title")).not.toBeEmpty();
  });

  test("only embeds Bandcamp when a release ID is configured", async ({ page }) => {
    const player = page.locator("#bandcamp-player");
    const embed = player.locator(".bc-player__embed");
    const hasEmbed = (await player.getAttribute("data-has-embed")) === "true";

    if (hasEmbed) {
      await expect(embed).toHaveCount(1);
      await expect(embed).toHaveAttribute("data-src-large", /bandcamp\.com\/EmbeddedPlayer/);
      await expect(embed).toHaveAttribute("data-src-small", /bandcamp\.com\/EmbeddedPlayer/);
    } else {
      // No ID: nothing is requested from bandcamp.com and the facade stays
      await expect(embed).toHaveCount(0);
      await expect(player.locator(".bc-player__facade")).toBeVisible();
    }
  });

  test("swaps the facade for the embed once Bandcamp answers", async ({ page }) => {
    // Stand in for bandcamp.com so the test never depends on the network
    // The stub does what the real player does once rendered: tells the parent
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><title>Bandcamp player stub</title><script>parent.postMessage("playerinited", "*")</script>',
      })
    );
    // ...and for its CDN, which the player probes before trusting the embed
    await page.route("https://*.bcbits.com/**", (route) =>
      route.fulfill({ status: 200, body: "" })
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-embed")) !== "true", "No release ID set");

    const embed = player.locator(".bc-player__embed");
    await expect(embed).toHaveAttribute("src", /bandcamp\.com\/EmbeddedPlayer/);
    await expect(player).toHaveClass(/is-loaded/);
    await expect(embed).toBeVisible();
    // The facade is faded out and taken out of the tab order
    await expect(player.locator(".bc-player__facade")).toBeHidden();
  });

  test("keeps the facade when Bandcamp cannot be reached", async ({ page }) => {
    await page.route("https://bandcamp.com/**", (route) => route.abort("connectionfailed"));
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.abort("connectionfailed")
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-embed")) !== "true", "No release ID set");

    // Give the probe time to fail, then check nothing was swapped in
    await page.waitForTimeout(500);
    await expect(player).not.toHaveClass(/is-loaded/);
    await expect(player.locator(".bc-player__embed")).toBeHidden();
    if ((await player.getAttribute("data-has-native")) === "true") {
      await expect(player).toHaveClass(/is-native/);
      await expect(player.locator(".bc-player__native")).toBeVisible();
    } else {
      await expect(player.locator(".bc-player__facade")).toBeVisible();
    }
  });

  test("keeps waiting for a loaded embed that never reports ready, then falls back", async ({
    page,
  }) => {
    // A blank iframe still fires `load`; without Bandcamp's ready message the
    // facade must not be hidden over nothing.
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>blank</title>",
      })
    );
    await page.route("https://*.bcbits.com/**", (route) =>
      route.fulfill({ status: 200, body: "" })
    );
    // Pin the relay as unavailable so this test covers the "never ready" path
    // and not the live relay's health: once the relay is answering, the player
    // rightly moves to it after the grace period (covered by the relay test).
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ ok: false, reason: "challenge" }),
      })
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-embed")) !== "true", "No release ID set");

    await expect(player.locator(".bc-player__embed")).toHaveAttribute("src", /bandcamp\.com/);
    await page.waitForTimeout(1500);
    await expect(player).not.toHaveClass(/is-loaded/);
    await expect(player.locator(".bc-player__facade")).toBeVisible();
    // After the grace period the fallback (native player or facade) takes over
    await expect(player.locator(".bc-player__embed")).toBeHidden({ timeout: 12000 });
    await expect(player).not.toHaveClass(/is-loaded/);
  });

  test("uses the first-party relay when Bandcamp's CDN is blocked", async ({ page }) => {
    // Pi-hole / shields commonly allow bandcamp.com but block its CDN. The
    // relay at player.simonlowes.com serves the same player from our host.
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>stub</title>",
      })
    );
    await page.route("https://*.bcbits.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://player.simonlowes.com/health", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ ok: true }),
      })
    );
    await page.route("https://player.simonlowes.com/EmbeddedPlayer/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><title>relay stub</title><script>parent.postMessage("playerinited", "*")</script>',
      })
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-embed")) !== "true", "No release ID set");
    test.skip(!(await player.getAttribute("data-proxy-origin")), "No relay configured");

    await expect(player.locator(".bc-player__embed")).toHaveAttribute(
      "src",
      /player\.simonlowes\.com\/EmbeddedPlayer/,
      { timeout: 8000 }
    );
    await expect(player).toHaveClass(/is-loaded/);
    await expect(player).not.toHaveClass(/is-native/);
    await expect(player.locator(".bc-player__facade")).toBeHidden();
  });

  test("falls back to the site player when Bandcamp's CDN and the relay are both blocked", async ({
    page,
  }) => {
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>stub</title>",
      })
    );
    await page.route("https://*.bcbits.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://player.simonlowes.com/**", (route) => route.abort("blockedbyclient"));
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-embed")) !== "true", "No release ID set");

    await expect(player).not.toHaveClass(/is-loaded/, { timeout: 8000 });
    await expect(player.locator(".bc-player__embed")).toBeHidden();
    if ((await player.getAttribute("data-has-native")) === "true") {
      // Self-hosted tracks configured: the native player takes over
      await expect(player).toHaveClass(/is-native/);
      const native = player.locator(".bc-player__native");
      await expect(native).toBeVisible();
      await expect(native.locator('[data-native="play"]')).toBeVisible();
      await expect(native.locator('[data-native="title"]')).not.toBeEmpty();
      await expect(native.locator("audio")).toHaveAttribute("src", /\.(mp3|m4a|ogg|wav)$/i);
      await expect(player.locator(".bc-player__facade")).toBeHidden();
    } else {
      // Nothing to self-host yet: the facade link stays
      await expect(player.locator(".bc-player__facade")).toBeVisible();
    }
  });

  test("the site player plays a self-hosted track", async ({ page }) => {
    await page.route("https://bandcamp.com/**", (route) => route.abort("connectionfailed"));
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.abort("connectionfailed")
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-native")) !== "true", "No self-hosted tracks");

    const native = player.locator(".bc-player__native");
    await expect(native).toBeVisible();
    // The file itself must be reachable from the site
    const src = await native.locator("audio").getAttribute("src");
    expect(src).toBeTruthy();
    const head = await page.request.head(new URL(src!, page.url()).toString());
    expect(head.ok()).toBe(true);

    await native.locator('[data-native="play"]').click();
    await expect(player).toHaveClass(/is-playing/, { timeout: 10000 });
    await expect(native.locator('[data-native="play"]')).toHaveAttribute("aria-label", "Pause");
    await native.locator('[data-native="play"]').click();
    await expect(player).not.toHaveClass(/is-playing/);
  });

  test("a slow but working Bandcamp takes the bar back from the fallback", async ({ page }) => {
    // The embed's HTML arrives at once but its player script is slow: the
    // fallback shows after the grace period, then Bandcamp reports ready and,
    // with nothing playing, gets the bar back.
    await page.route("https://bandcamp.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: '<!doctype html><title>slow</title><script>setTimeout(() => parent.postMessage("playerinited", "*"), 12500)</script>',
      })
    );
    await page.route("https://*.bcbits.com/**", (route) =>
      route.fulfill({ status: 200, body: "" })
    );
    // Relay unavailable, so the grace period hands over to the site player
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({ ok: false, reason: "challenge" }),
      })
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-native")) !== "true", "No self-hosted tracks");

    await expect(player).toHaveClass(/is-native/, { timeout: 12000 });
    await expect(player.locator(".bc-player__embed")).toBeHidden();
    await expect(player).toHaveClass(/is-loaded/, { timeout: 6000 });
    await expect(player).not.toHaveClass(/is-native/);
    await expect(player.locator(".bc-player__embed")).toBeVisible();
    await expect(player.locator(".bc-player__native")).toBeHidden();
  });

  test("keeps playing across an in-site navigation", async ({ page }) => {
    await page.route("https://bandcamp.com/**", (route) => route.abort("connectionfailed"));
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.abort("connectionfailed")
    );
    await page.goto("/");
    const player = page.locator("#bandcamp-player");
    test.skip((await player.getAttribute("data-has-native")) !== "true", "No self-hosted tracks");

    await player.locator('[data-native="play"]').click();
    await expect(player).toHaveClass(/is-playing/, { timeout: 10000 });
    await page.getByRole("link", { name: /all posts/i }).click();
    await expect(page).toHaveURL(/\/blog\/?$/);
    // The bar is persisted by the view transition, so the same audio keeps going
    await expect(page.locator("#bandcamp-player")).toHaveClass(/is-playing/);
    expect(
      await page.locator("#bandcamp-player audio").evaluate((a) => (a as HTMLAudioElement).paused)
    ).toBe(false);
  });

  test("the old self-hosted audio player is gone", async ({ page }) => {
    await expect(page.locator("#myAudio")).toHaveCount(0);
    // Any <audio> left belongs to the fallback inside the bar, not the old player
    await expect(page.locator("audio:not(#bandcamp-player audio)")).toHaveCount(0);
  });

  test("is present on blog pages too", async ({ page }) => {
    await page.goto("/blog/");
    await expect(page.locator("#bandcamp-player")).toBeVisible();
    await page.goto("/blog/hello/");
    await expect(page.locator("#bandcamp-player")).toBeVisible();
  });
});

test.describe("Picking a song on the homepage", () => {
  const READY = '<script>parent.postMessage("playerinited", "*")</script>';
  const stub = (route: Route, script = READY): Promise<void> =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<!doctype html><title>Bandcamp player stub</title>${script}`,
    });
  const health = (route: Route, ok: boolean): Promise<void> =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({ ok }),
    });

  /** Bandcamp and its CDN answer; the relay is not needed. */
  async function workingBandcamp(page: Page): Promise<void> {
    await page.route("https://bandcamp.com/**", (route) => stub(route));
    await page.route("https://*.bcbits.com/**", (route) =>
      route.fulfill({ status: 200, body: "" })
    );
    await page.route("https://player.simonlowes.com/**", (route) => health(route, false));
  }

  /** Every visit draws other songs; these tests need the same ones each time. */
  const LINEUP = [
    { slug: "slow-motion", title: "Slow Motion" },
    { slug: "nobody-else", title: "Nobody Else" },
    { slug: "false-light", title: "False Light" },
    { slug: "stolen-moment", title: "Stolen Moment" },
  ].map((song) => ({ ...song, url: `https://simonlowes.bandcamp.com/track/${song.slug}` }));

  async function open(page: Page, path = "/", lineup = LINEUP): Promise<void> {
    await page.addInitScript((songs) => {
      localStorage.setItem("cookie_notice_dismissed", "true");
      window.songLineup = songs;
    }, lineup);
    await page.goto(path);
  }

  const bar = (page: Page) => page.locator("#bandcamp-player");
  const embed = (page: Page) => page.locator("#bandcamp-player .bc-player__embed");
  const pick = (page: Page, title: string) =>
    page.locator(".releases-strip").getByRole("button", { name: title, exact: true });

  async function expectSelected(page: Page, title: string): Promise<void> {
    await expect(pick(page, title)).toHaveAttribute("aria-current", "true");
    await expect(page.locator(".releases-strip [aria-current]")).toHaveCount(1);
  }

  const RELEASES = [
    { title: "Nobody Else", key: "track=3343710794", url: "/track/nobody-else" },
    { title: "False Light", key: "track=2447536455", url: "/track/false-light" },
    { title: "Stolen Moment", key: "track=4001203602", url: "/track/stolen-moment" },
    { title: "Slow Motion", key: "track=1751442335", url: "/track/slow-motion" },
  ];

  test("each release loads in the bar, with no navigation and no new tab", async ({
    page,
    context,
  }) => {
    await workingBandcamp(page);
    await open(page);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await expectSelected(page, "Slow Motion");
    await expect(page.locator(".releases-strip a")).toHaveCount(0);
    const address = page.url();
    const historyLength = await page.evaluate(() => history.length);

    for (const { title, key, url } of RELEASES) {
      await pick(page, title).click();
      await expect(embed(page)).toHaveAttribute(
        "src",
        new RegExp(`^https://bandcamp\\.com/EmbeddedPlayer/${key}/size=large/`)
      );
      await expect(bar(page)).toHaveClass(/is-loaded/);
      const label = `Bandcamp player: ${title} by Simon Lowes`;
      await expect(bar(page)).toHaveAttribute("aria-label", label);
      await expect(embed(page)).toHaveAttribute("title", label);
      await expect(bar(page).locator(".bc-player__facade .bc-player__title")).toHaveText(title);
      for (const link of [".bc-player__facade", ".bc-player__buy"]) {
        await expect(bar(page).locator(link)).toHaveAttribute(
          "href",
          `https://simonlowes.bandcamp.com${url}`
        );
      }
      await expect(bar(page).locator("[data-player-announce]")).toHaveText(
        `Player switched to ${title}`
      );
      await expectSelected(page, title);
    }
    expect(context.pages()).toHaveLength(1);
    expect(page.url()).toBe(address);
    // The Back button leaves the page; it does not step back through songs
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
  });

  test("the last of several rapid picks wins", async ({ page }) => {
    await workingBandcamp(page);
    // The earlier songs answer late, after the last one is already in place
    await page.route("https://bandcamp.com/EmbeddedPlayer/track=3343710794/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      await stub(route).catch(() => undefined);
    });
    await open(page);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await page.evaluate(() => {
      for (const slug of ["nobody-else", "false-light", "nobody-else", "stolen-moment"])
        document.querySelector<HTMLElement>(`[data-song-pick="${slug}"]`)?.click();
    });
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await page.waitForTimeout(1500);
    await expect(embed(page)).toHaveAttribute("src", /track=4001203602/);
    await expect(embed(page)).toBeVisible();
    await expect(bar(page)).not.toHaveClass(/is-native|is-playing/);
    expect(await bar(page).evaluate((el) => el.querySelector("audio")?.paused)).toBe(true);
    await expectSelected(page, "Stolen Moment");
  });

  test("checks begun for an earlier song cannot undo a later pick", async ({ page }) => {
    await workingBandcamp(page);
    // The page-load probe of the default release fails, but only after the pick
    await page.route("https://bandcamp.com/EmbeddedPlayer/track=1751442335/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.abort("connectionfailed").catch(() => undefined);
    });
    await open(page);
    await page.evaluate(() =>
      document.querySelector<HTMLElement>('[data-song-pick="false-light"]')?.click()
    );
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await page.waitForTimeout(1800);
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455/);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await expect(bar(page)).not.toHaveClass(/is-native/);
  });

  test("picking the current song again leaves it alone", async ({ page }) => {
    await workingBandcamp(page);
    let loads = 0;
    page.on("request", (request) => {
      if (request.resourceType() === "document" && /EmbeddedPlayer/.test(request.url())) loads++;
    });
    await open(page);
    await pick(page, "Nobody Else").click();
    await expect(bar(page)).toHaveClass(/is-loaded/);
    const before = loads;
    await pick(page, "Nobody Else").click();
    await page.waitForTimeout(400);
    expect(loads).toBe(before);
    await expect(bar(page)).toHaveClass(/is-loaded/);
  });

  const shown = (page: Page) =>
    page
      .locator(".releases-strip button:visible")
      .evaluateAll((all) => all.map((b) => b.dataset.songPick!));

  test("shows this visit's songs, in the order drawn, with the first in the player", async ({
    page,
  }) => {
    await workingBandcamp(page);
    const drawn = [LINEUP[2]!, LINEUP[0]!, LINEUP[3]!, LINEUP[1]!];
    await open(page, "/", drawn);
    expect(await shown(page)).toEqual(drawn.map((song) => song.slug));
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455/);
    await expectSelected(page, "False Light");
    await expect(bar(page)).toHaveAttribute("aria-label", /False Light/);
    await expect(bar(page).locator(".bc-player__facade")).toHaveAttribute("href", /false-light$/);
  });

  test("each visit offers other songs than the last, and going round the site keeps them", async ({
    page,
  }) => {
    await workingBandcamp(page);
    await page.addInitScript(() => localStorage.setItem("cookie_notice_dismissed", "true"));
    let last: string[] = [];
    const seen = new Set<string>();
    for (let visit = 0; visit < 5; visit++) {
      await page.goto("/");
      const now = await shown(page);
      expect(new Set(now).size).toBe(4);
      expect(now.filter((slug) => last.includes(slug))).toEqual([]);
      await expect(bar(page)).toHaveAttribute("data-song", now[0]!);
      now.forEach((slug) => seen.add(slug));
      last = now;
    }
    expect(seen.size).toBeGreaterThan(4);

    await page.locator('.blog-panel__more a[href="/blog/"]').click();
    await expect(page).toHaveURL("/blog/");
    await expect(bar(page)).toHaveAttribute("data-song", last[0]!);
    await page.locator('.blog-nav a[href="/"]').click();
    await expect(page.locator(".releases-strip")).toBeVisible();
    expect(await shown(page)).toEqual(last);
  });

  test("loading the page asks nothing of Bandcamp's audio host", async ({ page }) => {
    // Every unsigned t4.bcbits.com URL answers 403, which browsers log as a
    // console error on every visit; the audio host is only checked on use
    const audioHost: string[] = [];
    await workingBandcamp(page);
    page.on("request", (r) => {
      if (new URL(r.url()).hostname === "t4.bcbits.com") audioHost.push(r.url());
    });
    await open(page);
    await expect(embed(page)).toHaveAttribute("src", /^https:\/\/bandcamp\.com\/EmbeddedPlayer/);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    expect(audioHost).toEqual([]);
  });

  test("with only Bandcamp's audio blocked, the relay takes over once the player is used", async ({
    page,
  }) => {
    await workingBandcamp(page);
    await page.route("https://t4.bcbits.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.request().url().endsWith("/health") ? health(route, true) : stub(route)
    );
    await open(page);
    // Bandcamp's own player shows first: nothing has been played yet
    await expect(embed(page)).toHaveAttribute("src", /^https:\/\/bandcamp\.com\/EmbeddedPlayer/);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    // Reaching into it (to press play) checks the audio host, and the relay
    // replaces what would have been a silent player
    await embed(page).click();
    await expect(embed(page)).toHaveAttribute("src", /player\.simonlowes\.com\/EmbeddedPlayer/);
    await expect(bar(page)).toHaveClass(/is-loaded/);
  });

  test("with Bandcamp's audio reachable, using the player keeps Bandcamp", async ({ page }) => {
    await workingBandcamp(page);
    await open(page);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    const checked = page.waitForRequest((r) => new URL(r.url()).hostname === "t4.bcbits.com");
    await embed(page).click();
    await checked;
    // Give a (wrong) swap the chance to happen before checking it did not
    await page.waitForTimeout(500);
    await expect(embed(page)).toHaveAttribute("src", /^https:\/\/bandcamp\.com\/EmbeddedPlayer/);
    await expect(bar(page)).toHaveClass(/is-loaded/);
  });

  test("on desktop the bar hugs Bandcamp's player instead of stretching past it", async ({
    page,
  }) => {
    await workingBandcamp(page);
    await open(page);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    for (const width of [1920, 1440, 1024, 860]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(bar(page)).toHaveClass(/is-loaded/);
      await expect(embed(page)).toBeVisible();
      const outer = (await bar(page).boundingBox())!;
      const inner = (await embed(page).boundingBox())!;
      // Only the bar's own padding and border on each side, evenly
      const left = inner.x - outer.x;
      const right = outer.x + outer.width - (inner.x + inner.width);
      expect(left, `left at ${width}px`).toBeLessThanOrEqual(12);
      expect(Math.abs(left - right), `centred at ${width}px`).toBeLessThanOrEqual(1);
      expect(Math.abs(outer.x + outer.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(outer.x).toBeGreaterThanOrEqual(0);
    }
  });

  test("with Bandcamp and the relay blocked, a pick shows that song's own link", async ({
    page,
  }) => {
    await page.route("https://bandcamp.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://*.bcbits.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://player.simonlowes.com/**", (route) => route.abort("blockedbyclient"));
    await open(page);
    // Nobody asked for a particular song yet: the site player stands in with
    // its own track, which is not on the list, so nothing there is marked
    await expect(bar(page)).toHaveClass(/is-native/);
    await expect(page.locator(".releases-strip [aria-current]")).toHaveCount(0);
    await bar(page).locator('[data-native="play"]').click();
    await expect(bar(page)).toHaveClass(/is-playing/, { timeout: 10000 });

    const facade = bar(page).locator(".bc-player__facade");
    for (const { title, url } of RELEASES) {
      await pick(page, title).click();
      await expect(facade).toBeVisible();
      await expect(facade.locator(".bc-player__title")).toHaveText(title);
      await expect(facade).toHaveAttribute("href", `https://simonlowes.bandcamp.com${url}`);
      await page.waitForTimeout(300);
      await expect(bar(page)).not.toHaveClass(/is-native|is-playing|is-loaded/);
      await expectSelected(page, title);
    }
  });

  test("goes straight to the relay once it has proved to be the one that works", async ({
    page,
  }) => {
    const direct: string[] = [];
    await page.route("https://bandcamp.com/**", (route) => {
      direct.push(route.request().url());
      return stub(route, "");
    });
    await page.route("https://*.bcbits.com/**", (route) => route.abort("blockedbyclient"));
    await page.route("https://player.simonlowes.com/**", (route) =>
      route.request().url().endsWith("/health") ? health(route, true) : stub(route)
    );
    await open(page);
    await expect(embed(page)).toHaveAttribute("src", /player\.simonlowes\.com/, { timeout: 8000 });
    await expect(bar(page)).toHaveClass(/is-loaded/);
    direct.length = 0;

    await pick(page, "Stolen Moment").click();
    await expect(embed(page)).toHaveAttribute(
      "src",
      /^https:\/\/player\.simonlowes\.com\/EmbeddedPlayer\/track=4001203602\//
    );
    await expect(bar(page)).toHaveClass(/is-loaded/);
    expect(direct).toEqual([]);
  });

  test("the pick survives going to the blog and back", async ({ page }) => {
    await workingBandcamp(page);
    await open(page);
    await pick(page, "Stolen Moment").click();
    await expect(bar(page)).toHaveClass(/is-loaded/);

    await page.getByRole("link", { name: /all posts/i }).click();
    await expect(page).toHaveURL(/\/blog\/?$/);
    await expect(embed(page)).toHaveAttribute("src", /track=4001203602/);
    await expect(bar(page)).toHaveClass(/is-loaded/);

    await page.goBack();
    await expect(page.locator(".releases-strip")).toBeVisible();
    await expect(embed(page)).toHaveAttribute("src", /track=4001203602/);
    await expectSelected(page, "Stolen Moment");

    // The list still works after the swap, and only once per click
    await page.evaluate(() => {
      const w = window as unknown as { requests: number };
      w.requests = 0;
      document.addEventListener("player:song-request", () => w.requests++);
    });
    await pick(page, "Nobody Else").click();
    await expect(embed(page)).toHaveAttribute("src", /track=3343710794/);
    await expectSelected(page, "Nobody Else");
    expect(await page.evaluate(() => (window as unknown as { requests: number }).requests)).toBe(1);
  });

  test("works from the keyboard and keeps focus on the list", async ({ page }) => {
    await workingBandcamp(page);
    await open(page);
    await pick(page, "Slow Motion").focus();
    await page.keyboard.press("Tab");
    await expect(pick(page, "Nobody Else")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(embed(page)).toHaveAttribute("src", /track=3343710794/);
    await expect(pick(page, "Nobody Else")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455/);
    await expectSelected(page, "False Light");
  });

  test("on phones and small tablets the bar runs along the bottom, edge to edge", async ({
    page,
  }) => {
    await workingBandcamp(page);
    await open(page);
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [859, 1100],
      [844, 390],
      [1000, 499],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(embed(page)).toHaveAttribute("src", /size=small\//);
      await expect(bar(page)).toHaveClass(/is-loaded/);
      const outer = (await bar(page).boundingBox())!;
      const inner = (await embed(page).boundingBox())!;
      const at = `${width}x${height}`;
      expect([outer.x, outer.width], at).toEqual([0, width]);
      expect(outer.y + outer.height, at).toBeCloseTo(height, 0);
      expect(outer.height, at).toBeLessThanOrEqual(60);
      expect(inner.height, at).toBe(42);
      expect(Math.abs(inner.x + inner.width / 2 - width / 2), at).toBeLessThanOrEqual(1);
    }
  });

  test("turning a phone leaves a playing song alone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await workingBandcamp(page);
    await open(page);
    await pick(page, "Nobody Else").click();
    await expect(bar(page)).toHaveClass(/is-loaded/);
    let loads = 0;
    page.on("request", (request) => {
      if (/EmbeddedPlayer/.test(request.url())) loads++;
    });
    for (const [width, height] of [
      [844, 390],
      [390, 844],
      [932, 430],
      [430, 932],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      await expect(bar(page)).toHaveClass(/is-loaded/);
    }
    expect(loads).toBe(0);
    await expectSelected(page, "Nobody Else");
  });

  test("turning an iPad leaves a playing song alone", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 820, height: 1106 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await workingBandcamp(page);
    await open(page);
    await pick(page, "Nobody Else").click();
    await expect(bar(page)).toHaveClass(/is-loaded/);
    let loads = 0;
    page.on("request", (request) => {
      if (/EmbeddedPlayer/.test(request.url())) loads++;
    });
    for (const [width, height] of [
      [1180, 746],
      [820, 1106],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(400);
      await expect(bar(page)).toHaveClass(/is-loaded/);
      expect((await embed(page).boundingBox())!.height).toBe(42);
    }
    expect(loads).toBe(0);
    await context.close();
  });

  test("phones get the small embed, and a size change keeps the song", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await workingBandcamp(page);
    await open(page);
    for (const button of await page.locator(".releases-strip button:visible").all()) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await pick(page, "False Light").click();
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455\/size=small\//);
    await expect(bar(page)).toHaveClass(/is-loaded/);

    await page.setViewportSize({ width: 1024, height: 844 });
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455\/size=large\//);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await expectSelected(page, "False Light");
  });

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Pick before the song the page opened with has proved any source. */
  const pickAtOnce = (page: Page, slug: string) =>
    page.evaluate(
      (s) => document.querySelector<HTMLElement>(`[data-song-pick="${s}"]`)?.click(),
      slug
    );

  test("a size change while the relay is being asked does not lose the relay", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("https://bandcamp.com/**", (route) => stub(route, ""));
    // Slow to fail, so a check begun by the turn would end after the relay loads
    await page.route("https://*.bcbits.com/**", async (route) => {
      await pause(2000);
      await route.abort("blockedbyclient").catch(() => undefined);
    });
    let asked = 0;
    await page.route("https://player.simonlowes.com/**", async (route) => {
      if (!route.request().url().endsWith("/health")) return stub(route);
      asked++;
      await pause(1200);
      return health(route, true).catch(() => undefined);
    });
    await open(page);
    await pickAtOnce(page, "nobody-else");
    await expect.poll(() => asked).toBe(1);
    await page.setViewportSize({ width: 1024, height: 844 });

    const relayed =
      /^https:\/\/player\.simonlowes\.com\/EmbeddedPlayer\/track=3343710794\/size=large\//;
    await expect(embed(page)).toHaveAttribute("src", relayed);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await page.waitForTimeout(3000);
    await expect(embed(page)).toHaveAttribute("src", relayed);
    await expect(bar(page)).toHaveClass(/is-loaded/);
  });

  test("an embed that turns up in the old size is swapped for the right one, not dropped", async ({
    page,
  }) => {
    await workingBandcamp(page);
    await page.route("https://bandcamp.com/**", async (route) => {
      const url = route.request().url();
      // The phone-size check is slow and fails; the large player is merely slow
      if (route.request().method() === "HEAD" && url.includes("size=small")) {
        await pause(3500);
        return route.abort("connectionfailed").catch(() => undefined);
      }
      return stub(
        route,
        url.includes("size=large")
          ? '<script>setTimeout(() => parent.postMessage("playerinited", "*"), 2000)</script>'
          : READY
      );
    });
    await open(page);
    await pickAtOnce(page, "false-light");
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455\/size=large\//);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455\/size=small\//);
    await expect(bar(page)).toHaveClass(/is-loaded/);
    await page.waitForTimeout(3500);
    await expect(embed(page)).toHaveAttribute("src", /track=2447536455\/size=small\//);
    await expect(bar(page)).toHaveClass(/is-loaded/);
  });
});
