import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  BANDCAMP,
  BANDCAMP_PLAYER_HEIGHTS,
  DEFAULT_SONG,
  LINEUP_SIZE,
  SONGS,
  bandcampEmbedUrl,
  bandcampProxyEmbedUrl,
  findSong,
  playerLabel,
} from "../src/data/bandcamp";
import { PLAYER_ID, currentSongSlug, publishSong, requestSong } from "../src/lib/song-picker";
import {
  DEFAULT_ALLOWED_RELEASES,
  allowedReleases,
  isAllowedPlayerPath,
} from "../workers/bandcamp-proxy/src/index.js";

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

describe("Song list", () => {
  const key = ({ release }) => `${release.kind}=${release.id}`;

  it("is every song on Bandcamp, starting with the one for browsers without scripts", () => {
    expect(SONGS.map((song) => song.title)).toEqual([
      "Slow Motion",
      "Imitate",
      "Time",
      "Stolen Moment",
      "Nobody Else",
      "False Light",
      "Mother Earth",
      "For As Long As It Can Be",
      "Here Right Now",
      "Turn Me Off",
      "Eternity",
      "When It Falls",
      "Air",
      "Nobody",
    ]);
    expect(SONGS[0]).toBe(DEFAULT_SONG);
    expect(DEFAULT_SONG.release).toBe(BANDCAMP.release);
    // Enough for two visits in a row without a repeat
    expect(SONGS.length).toBeGreaterThanOrEqual(2 * LINEUP_SIZE);
  });

  it("holds songs only: no albums, and not Never There", () => {
    for (const { slug, title, release } of SONGS) {
      expect(release.kind).toBe("track");
      expect(release.id).toMatch(/^\d+$/);
      expect(release.title).toBe(title);
      expect(release.url).toBe(`${BANDCAMP.artistUrl}/track/${slug}`);
      expect(title).not.toBe("Never There");
      expect(title).not.toBe("Slowburner");
    }
    expect(new Set(SONGS.map((song) => song.release.id)).size).toBe(SONGS.length);
  });

  it("finds songs by their unique slug", () => {
    expect(new Set(SONGS.map((song) => song.slug)).size).toBe(SONGS.length);
    for (const song of SONGS) expect(findSong(song.slug)).toBe(song);
    expect(findSong("nope")).toBeUndefined();
    expect(findSong(undefined)).toBeUndefined();
  });

  it("names the player after the song", () => {
    expect(playerLabel(DEFAULT_SONG)).toBe("Bandcamp player: Slow Motion by Simon Lowes");
  });

  it("is allowed in full on the relay, by default and as deployed", () => {
    const wrangler = readFileSync("workers/bandcamp-proxy/wrangler.toml", "utf8");
    const ALLOWED_RELEASES = /^ALLOWED_RELEASES = "([^"]*)"$/m.exec(wrangler)?.[1];
    const keys = SONGS.map(key).sort();
    expect([...DEFAULT_ALLOWED_RELEASES].sort()).toEqual(keys);
    expect([...allowedReleases({ ALLOWED_RELEASES })].sort()).toEqual(keys);
    for (const { release } of SONGS) {
      for (const size of ["large", "small"]) {
        const { pathname } = new URL(bandcampProxyEmbedUrl(release, size));
        expect(isAllowedPlayerPath(pathname, { ALLOWED_RELEASES })).toBe(true);
      }
    }
  });
});

describe("Song picker events", () => {
  it("carries a request to the player synchronously", () => {
    const seen = [];
    const listen = (event) => seen.push(event.detail.slug);
    document.addEventListener("player:song-request", listen);
    requestSong("nobody-else");
    document.removeEventListener("player:song-request", listen);
    expect(seen).toEqual(["nobody-else"]);
  });

  it("records the song on the player and announces only real changes", () => {
    document.body.innerHTML = `<div id="${PLAYER_ID}" data-song="slow-motion"></div>`;
    const player = document.getElementById(PLAYER_ID);
    const seen = [];
    const listen = (event) => seen.push(event.detail.slug);
    document.addEventListener("player:song-change", listen);
    publishSong(player, "slow-motion");
    publishSong(player, "false-light");
    publishSong(player, "false-light");
    document.removeEventListener("player:song-change", listen);
    expect(seen).toEqual(["false-light"]);
    expect(currentSongSlug()).toBe("false-light");
    document.body.innerHTML = "";
    expect(currentSongSlug()).toBeUndefined();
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
