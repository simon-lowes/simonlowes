import { describe, it, expect } from "vitest";
import { BANDCAMP, BANDCAMP_PLAYER_HEIGHTS, bandcampEmbedUrl } from "../src/data/bandcamp";

describe("Bandcamp embed URL", () => {
  const album = {
    title: "Test",
    url: "https://x.bandcamp.com/album/test",
    kind: "album",
    id: "123",
  };

  it("builds the large player with a small artwork thumbnail", () => {
    const url = bandcampEmbedUrl(album, "large");
    expect(url).toBe(
      "https://bandcamp.com/EmbeddedPlayer/album=123/size=large/bgcol=0a0a0f/linkcol=00d4ff/transparent=true/tracklist=false/artwork=small/"
    );
  });

  it("builds the small strip player", () => {
    const url = bandcampEmbedUrl(album, "small");
    expect(url).toBe(
      "https://bandcamp.com/EmbeddedPlayer/album=123/size=small/bgcol=0a0a0f/linkcol=00d4ff/transparent=true/"
    );
  });

  it("uses track= for a single", () => {
    const url = bandcampEmbedUrl({ ...album, kind: "track", id: "456" }, "small");
    expect(url).toContain("/EmbeddedPlayer/track=456/");
  });

  it("uses the site's ground and cyan colours and a transparent background", () => {
    const url = bandcampEmbedUrl(album, "large");
    expect(url).toContain("bgcol=0a0a0f");
    expect(url).toContain("linkcol=00d4ff");
    expect(url).toContain("transparent=true");
  });

  it("knows Bandcamp's fixed player heights", () => {
    expect(BANDCAMP_PLAYER_HEIGHTS.large).toBe(120);
    expect(BANDCAMP_PLAYER_HEIGHTS.small).toBe(42);
  });

  it("configures a release with a Bandcamp URL", () => {
    expect(BANDCAMP.release.url).toMatch(/^https:\/\/simonlowes\.bandcamp\.com\//);
    expect(["album", "track"]).toContain(BANDCAMP.release.kind);
    expect(BANDCAMP.release.id).toMatch(/^\d+$/);
  });
});

describe("Bandcamp relay URLs", () => {
  it("serve the same player path from player.simonlowes.com", async () => {
    const { BANDCAMP_PROXY_ORIGIN, bandcampProxyEmbedUrl, bandcampProxyHealthUrl } =
      await import("../src/data/bandcamp");
    expect(BANDCAMP_PROXY_ORIGIN).toBe("https://player.simonlowes.com");
    const proxied = bandcampProxyEmbedUrl(BANDCAMP.release, "large");
    expect(proxied.startsWith("https://player.simonlowes.com/EmbeddedPlayer/")).toBe(true);
    expect(proxied.replace("https://player.simonlowes.com", "https://bandcamp.com")).toBe(
      bandcampEmbedUrl(BANDCAMP.release, "large")
    );
    expect(bandcampProxyHealthUrl()).toBe("https://player.simonlowes.com/health");
  });
});

describe("fetchWithTimeout", () => {
  it("attaches an AbortSignal and resolves before the timeout", async () => {
    const { PROBE_TIMEOUT_MS, fetchWithTimeout } = await import("../src/data/bandcamp");
    expect(PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(2000);
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(10000);

    let capturedSignal;
    const mockFetch = (_url, init) => {
      capturedSignal = init?.signal;
      return Promise.resolve(new Response("ok", { status: 200 }));
    };

    const res = await fetchWithTimeout(
      "https://bandcamp.com/test",
      { method: "HEAD" },
      500,
      mockFetch
    );
    expect(res.ok).toBe(true);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal.aborted).toBe(false);
  });

  it("aborts stalled requests via AbortController fallback when AbortSignal.timeout is absent", async () => {
    const { fetchWithTimeout } = await import("../src/data/bandcamp");
    const originalTimeout = AbortSignal.timeout;
    // Simulate older browsers without AbortSignal.timeout
    Object.defineProperty(AbortSignal, "timeout", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    try {
      const stalledFetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });

      await expect(
        fetchWithTimeout(
          "https://s4.bcbits.com/img/bclogo.png",
          { method: "HEAD" },
          25,
          stalledFetch
        )
      ).rejects.toThrow("Aborted");
    } finally {
      Object.defineProperty(AbortSignal, "timeout", {
        value: originalTimeout,
        configurable: true,
        writable: true,
      });
    }
  });
});
