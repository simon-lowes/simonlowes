import { describe, it, expect, beforeEach } from "vitest";
import {
  DEFAULT_ALLOWED_RELEASES,
  DEFAULT_HEALTH_PATH,
  MAX_POST_BODY_BYTES,
  USER_AGENT,
  allowedReleases,
  egressFetch,
  handle,
  hostMap,
  isAllowedContentType,
  isAllowedPlayerPath,
  isAllowedUpstreamUrl,
  looksLikeChallenge,
  resetRateLimits,
  resolveTarget,
  rewrite,
  unrewrite,
} from "../workers/bandcamp-proxy/src/index.js";
import {
  MAX_POST_BODY_BYTES as RELAY_MAX_BODY_BYTES,
  isAllowedTargetUrl,
  relay,
} from "../workers/bandcamp-proxy/egress/relay.mjs";

const ORIGIN = "https://player.simonlowes.com";
const ALLOWED_PLAYER_PATH =
  "/EmbeddedPlayer/album=2665327263/size=large/bgcol=0a0a0f/linkcol=00d4ff/transparent=true/tracklist=false/artwork=small/";
const PLAYER_HTML =
  '<!doctype html><html><head><link rel="stylesheet" href="https://s4.bcbits.com/client-bundle/1/x.css"></head>' +
  '<body><div id="player" data-siteroot-current="&quot;https://bandcamp.com&quot;" ' +
  'data-player-data="{&quot;file&quot;:{&quot;mp3-128&quot;:&quot;https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&amp;ts=1&quot;}}">' +
  '<img src="https://f4.bcbits.com/img/a1_16.jpg"><script src="https://s4.bcbits.com/client-bundle/1/p.js"></script></div></body></html>';
const CHALLENGE_HTML =
  "<!doctype html><html><head><title>Client Challenge</title></head><body></body></html>";

/** A fake upstream: records calls and answers from a table. */
function fakeUpstream(table) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const entry = table.find((t) =>
      t.match instanceof RegExp ? t.match.test(url) : url.startsWith(t.match)
    );
    if (!entry) return new Response("not found", { status: 404 });
    return typeof entry.response === "function" ? entry.response(url, init) : entry.response();
  };
  fn.calls = calls;
  return fn;
}

/** Build a ReadableStream request body without setting Content-Length. */
function streamingPostRequest(url, totalBytes, headers = {}) {
  const chunk = new Uint8Array(8192).fill(65);
  let remaining = totalBytes;
  const stream = new ReadableStream({
    pull(controller) {
      if (remaining <= 0) {
        controller.close();
        return;
      }
      const size = Math.min(chunk.byteLength, remaining);
      controller.enqueue(chunk.subarray(0, size));
      remaining -= size;
    },
  });
  return new Request(url, {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  });
}

describe("rewrite", () => {
  it("points every upstream host at the relay, streams at the root", () => {
    const out = rewrite(PLAYER_HTML, ORIGIN);
    expect(out).toContain(`${ORIGIN}/s4/client-bundle/1/x.css`);
    expect(out).toContain(`${ORIGIN}/s4/client-bundle/1/p.js`);
    expect(out).toContain(`${ORIGIN}/f4/img/a1_16.jpg`);
    expect(out).toContain(`${ORIGIN}/stream/abc/mp3-128/1?p=0`);
    expect(out).toContain(`data-siteroot-current="&quot;${ORIGIN}&quot;`);
    expect(out).not.toMatch(/bcbits\.com|https:\/\/bandcamp\.com/);
  });

  it("unrewrite restores a stream URL exactly", () => {
    const stream = "https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&ts=1&t=x&token=y";
    expect(unrewrite(rewrite(stream, ORIGIN), ORIGIN)).toBe(stream);
    const asset = "https://s4.bcbits.com/img/bclogo.png";
    expect(unrewrite(rewrite(asset, ORIGIN), ORIGIN)).toBe(asset);
  });

  it("maps the four upstream hosts", () => {
    expect(hostMap(ORIGIN).map(([h]) => h)).toEqual([
      "https://s4.bcbits.com",
      "https://f4.bcbits.com",
      "https://t4.bcbits.com",
      "https://bandcamp.com",
      "http://bandcamp.com",
    ]);
  });
});

describe("looksLikeChallenge", () => {
  it("recognises the bot challenge and anything that is not the player", () => {
    expect(looksLikeChallenge(CHALLENGE_HTML)).toBe(true);
    expect(looksLikeChallenge("")).toBe(true);
    expect(looksLikeChallenge("<html><body>maintenance</body></html>")).toBe(true);
    expect(looksLikeChallenge(PLAYER_HTML)).toBe(false);
  });
});

describe("allowlists and URL validation", () => {
  it("enforces release allowlists on EmbeddedPlayer paths", () => {
    expect(allowedReleases()).toEqual(DEFAULT_ALLOWED_RELEASES);
    expect(isAllowedPlayerPath(ALLOWED_PLAYER_PATH)).toBe(true);
    expect(isAllowedPlayerPath(DEFAULT_HEALTH_PATH)).toBe(true);
    expect(isAllowedPlayerPath("/EmbeddedPlayer/album=999999/size=large/")).toBe(false);
    expect(isAllowedPlayerPath("/EmbeddedPlayer/album=2665327263/track=999999/")).toBe(false);
    expect(isAllowedPlayerPath("/EmbeddedPlayer/size=large/")).toBe(false);
    expect(isAllowedPlayerPath("/EmbeddedPlayer/album=2665327263/../album=999999/")).toBe(false);
    expect(
      isAllowedPlayerPath("/EmbeddedPlayer/track=456/size=small/", {
        ALLOWED_RELEASES: "album=2665327263,track=456",
      })
    ).toBe(true);
  });

  it("allows each of the artist's Bandcamp releases, as the kind it is", () => {
    const releases = [
      "album=2665327263",
      "album=3460261596",
      "track=2447536455",
      "track=4001203602",
    ];
    expect(DEFAULT_ALLOWED_RELEASES).toEqual(releases);
    for (const release of releases) {
      expect(isAllowedPlayerPath(`/EmbeddedPlayer/${release}/size=small/`)).toBe(true);
      const swapped = release.startsWith("album")
        ? release.replace("album", "track")
        : release.replace("track", "album");
      expect(isAllowedPlayerPath(`/EmbeddedPlayer/${swapped}/size=small/`)).toBe(false);
    }
  });

  it("validates upstream URLs against scheme, host, port, and userinfo", () => {
    for (const check of [isAllowedUpstreamUrl, isAllowedTargetUrl]) {
      expect(check(new URL("https://bandcamp.com/EmbeddedPlayer/album=2665327263/"))).toBe(true);
      expect(check(new URL("https://t4.bcbits.com/stream/a/mp3-128/1"))).toBe(true);
      expect(check(new URL("http://bandcamp.com/EmbeddedPlayer/album=2665327263/"))).toBe(false);
      expect(check(new URL("https://bandcamp.com:8443/EmbeddedPlayer/album=2665327263/"))).toBe(
        false
      );
      expect(
        check(new URL("https://user:pass@bandcamp.com/EmbeddedPlayer/album=2665327263/"))
      ).toBe(false);
      expect(check(new URL("https://user@t4.bcbits.com/stream/a/mp3-128/1"))).toBe(false);
      expect(check(new URL("https://evil.example/x"))).toBe(false);
      expect(check(new URL("https://127.0.0.1/admin"))).toBe(false);
    }
  });

  it("enforces Content-Type allowlists per route class", () => {
    expect(isAllowedContentType("player", ALLOWED_PLAYER_PATH, "text/html; charset=UTF-8")).toBe(
      true
    );
    expect(isAllowedContentType("player", ALLOWED_PLAYER_PATH, "application/javascript")).toBe(
      false
    );
    expect(isAllowedContentType("asset", "/f4/img/a1_16.jpg", "image/jpeg")).toBe(true);
    expect(isAllowedContentType("asset", "/f4/img/a1_16.svg", "image/svg+xml")).toBe(false);
    expect(isAllowedContentType("asset", "/f4/img/a1_16.html", "text/html")).toBe(false);
    expect(isAllowedContentType("asset", "/s4/client-bundle/1/p.js", "text/javascript")).toBe(true);
    expect(isAllowedContentType("asset", "/img/sprite.svg", "image/svg+xml")).toBe(true);
    expect(isAllowedContentType("asset", "/s4/page.html", "text/html")).toBe(false);
    expect(isAllowedContentType("stream", "/stream/a/mp3-128/1", "audio/mpeg")).toBe(true);
    expect(isAllowedContentType("stream", "/stream/a/mp3-128/1", "text/html")).toBe(false);
    expect(isAllowedContentType("refresh", "/api/stream/1/refresh", "application/json")).toBe(true);
    expect(isAllowedContentType("refresh", "/api/stream/1/refresh", "text/html")).toBe(false);
    expect(isAllowedContentType("api", "/stat_record", "text/plain")).toBe(true);
    expect(isAllowedContentType("api", "/stat_record", "text/html")).toBe(false);
  });
});

describe("resolveTarget", () => {
  it("routes each allowed path family to its upstream", () => {
    expect(resolveTarget("/s4/client-bundle/1/p.js", "", ORIGIN)).toEqual({
      url: "https://s4.bcbits.com/client-bundle/1/p.js",
      kind: "asset",
    });
    expect(resolveTarget("/f4/img/a.jpg", "?x=1", ORIGIN).url).toBe(
      "https://f4.bcbits.com/img/a.jpg?x=1"
    );
    expect(resolveTarget("/img/sprite.svg", "", ORIGIN).url).toBe(
      "https://s4.bcbits.com/img/sprite.svg"
    );
    expect(resolveTarget("/stream/abc/mp3-128/1", "?p=0", ORIGIN)).toEqual({
      url: "https://t4.bcbits.com/stream/abc/mp3-128/1?p=0",
      kind: "stream",
    });
    expect(resolveTarget(ALLOWED_PLAYER_PATH, "", ORIGIN).kind).toBe("player");
    expect(resolveTarget("/EmbeddedPlayer/album=999999/size=large/", "", ORIGIN)).toBeNull();
    expect(resolveTarget("/stat_record", "", ORIGIN).kind).toBe("api");
    expect(resolveTarget("/api/album/1/info", "", ORIGIN)).toBeNull();
    expect(resolveTarget("/", "", ORIGIN)).toBeNull();
    expect(resolveTarget("/album/slow-motion", "", ORIGIN)).toBeNull();
  });

  it("un-rewrites valid stream URLs on refresh and rejects non-stream targets", () => {
    const search = `?url=${encodeURIComponent(`${ORIGIN}/stream/abc/mp3-128/1?p=0&ts=1`)}`;
    const target = resolveTarget("/api/stream/1/refresh", search, ORIGIN);
    expect(target.kind).toBe("refresh");
    const forwarded = new URL(target.url);
    expect(forwarded.origin + forwarded.pathname).toBe("https://bandcamp.com/api/stream/1/refresh");
    expect(forwarded.searchParams.get("url")).toBe(
      "https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&ts=1"
    );

    const evilSearch = `?url=${encodeURIComponent("https://evil.example/stream/abc")}`;
    expect(resolveTarget("/api/stream/1/refresh", evilSearch, ORIGIN)).toBeNull();
    expect(resolveTarget("/api/stream/1/refresh", "", ORIGIN)).toBeNull();
  });
});

describe("handle", () => {
  const env = { ALLOWED_ORIGINS: "https://simonlowes.com" };

  beforeEach(() => {
    resetRateLimits();
  });

  it("serves the rewritten allowlisted player with frame-ancestors, nosniff, and no upstream cookies", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () =>
          new Response(PLAYER_HTML, {
            status: 200,
            headers: {
              "content-type": "text/html; charset=UTF-8",
              "set-cookie": "cart_client_id=x; domain=.bandcamp.com",
              "content-security-policy": "script-src 'nonce-a'",
            },
          }),
      },
    ]);
    const res = await handle(
      new Request(`${ORIGIN}${ALLOWED_PLAYER_PATH}`, {
        headers: { referer: "https://simonlowes.com/" },
      }),
      env,
      upstream
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`${ORIGIN}/s4/`);
    expect(body).not.toContain("bcbits.com");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors https://simonlowes.com"
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    // Upstream got our identity, manual redirect mode, timeout signal, and referer, no cookies
    expect(upstream.calls[0].init.headers.get("user-agent")).toBe(USER_AGENT);
    expect(upstream.calls[0].init.headers.get("referer")).toBe("https://simonlowes.com/");
    expect(upstream.calls[0].init.headers.get("cookie")).toBeNull();
    expect(upstream.calls[0].init.redirect).toBe("manual");
    expect(upstream.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("gates localhost frame-ancestors and CORS behind ALLOW_LOCALHOST=true", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () =>
          new Response(PLAYER_HTML, { status: 200, headers: { "content-type": "text/html" } }),
      },
    ]);

    let res = await handle(
      new Request(`${ORIGIN}/health`, { headers: { origin: "http://localhost:4321" } }),
      env,
      upstream
    );
    expect(res.headers.get("access-control-allow-origin")).toBeNull();

    const devEnv = { ...env, ALLOW_LOCALHOST: "true" };
    res = await handle(
      new Request(`${ORIGIN}/health`, { headers: { origin: "http://localhost:4321" } }),
      devEnv,
      upstream
    );
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:4321");

    res = await handle(new Request(`${ORIGIN}${ALLOWED_PLAYER_PATH}`), devEnv, upstream);
    expect(res.headers.get("content-security-policy")).toContain("http://localhost:*");
  });

  it("serves every allowlisted release, and the streams its player asks for", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () => new Response(PLAYER_HTML, { headers: { "content-type": "text/html" } }),
      },
      {
        match: "https://t4.bcbits.com/stream/",
        response: () => new Response("audio", { headers: { "content-type": "audio/mpeg" } }),
      },
    ]);
    for (const release of DEFAULT_ALLOWED_RELEASES) {
      const path = `/EmbeddedPlayer/${release}/size=large/transparent=true/`;
      const res = await handle(new Request(`${ORIGIN}${path}`), env, upstream);
      expect(res.status).toBe(200);
      expect(upstream.calls.at(-1).url).toBe(`https://bandcamp.com${path}`);
      // Streams carry a file hash and token, not the release, so no list applies
      const stream = /https:\/\/player\.simonlowes\.com(\/stream\/[^&]+)/.exec(
        await res.text()
      )?.[1];
      expect(stream).toBeTruthy();
      expect((await handle(new Request(`${ORIGIN}${stream}`), env, upstream)).status).toBe(200);
    }
  });

  it("rejects unallowlisted releases and arbitrary /api/* routes with 403", async () => {
    const upstream = fakeUpstream([]);

    let res = await handle(
      new Request(`${ORIGIN}/EmbeddedPlayer/album=999999/size=large/`),
      env,
      upstream
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");

    res = await handle(
      new Request(`${ORIGIN}/api/album/1/info`, { method: "POST", body: "{}" }),
      env,
      upstream
    );
    expect(res.status).toBe(403);

    res = await handle(new Request(`${ORIGIN}/api/other/endpoint`), env, upstream);
    expect(res.status).toBe(403);
    expect(upstream.calls).toHaveLength(0);
  });

  it("enforces HTTP methods per route class", async () => {
    const upstream = fakeUpstream([]);

    expect(
      (
        await handle(
          new Request(`${ORIGIN}${ALLOWED_PLAYER_PATH}`, { method: "POST" }),
          env,
          upstream
        )
      ).status
    ).toBe(405);
    expect(
      (await handle(new Request(`${ORIGIN}/stat_record`, { method: "GET" }), env, upstream)).status
    ).toBe(405);
    expect(
      (await handle(new Request(`${ORIGIN}/health`, { method: "POST" }), env, upstream)).status
    ).toBe(405);
    expect(upstream.calls).toHaveLength(0);
  });

  it("answers 503 instead of a challenge page", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () =>
          new Response(CHALLENGE_HTML, { status: 200, headers: { "content-type": "text/html" } }),
      },
    ]);
    const res = await handle(new Request(`${ORIGIN}${ALLOWED_PLAYER_PATH}`), env, upstream);
    expect(res.status).toBe(503);
    expect((await res.json()).reason).toBe("challenge");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("reports health with CORS for the site, ok only for a real player", async () => {
    const ok = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () =>
          new Response(PLAYER_HTML, { status: 200, headers: { "content-type": "text/html" } }),
      },
    ]);
    let res = await handle(
      new Request(`${ORIGIN}/health`, { headers: { origin: "https://simonlowes.com" } }),
      env,
      ok
    );
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://simonlowes.com");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(ok.calls[0].url).toBe(`https://bandcamp.com${DEFAULT_HEALTH_PATH}`);

    const challenged = fakeUpstream([
      {
        match: "https://bandcamp.com/EmbeddedPlayer/",
        response: () =>
          new Response(CHALLENGE_HTML, { status: 200, headers: { "content-type": "text/html" } }),
      },
    ]);
    res = await handle(
      new Request(`${ORIGIN}/health`, { headers: { origin: "https://evil.example" } }),
      env,
      challenged
    );
    expect(res.status).toBe(503);
    expect((await res.json()).ok).toBe(false);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();

    const down = fakeUpstream([]);
    res = await handle(new Request(`${ORIGIN}/health`), env, down);
    expect(res.status).toBe(503);
  });

  it("streams audio through with Range, no caching, nosniff, and restrictive CSP", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://t4.bcbits.com/stream/",
        response: (url, init) =>
          new Response("MP3BYTES", {
            status: 206,
            headers: {
              "content-type": "audio/mpeg",
              "content-range": `bytes ${init.headers.get("range")?.slice(6) ?? "0-7"}/8`,
            },
          }),
      },
    ]);
    const res = await handle(
      new Request(`${ORIGIN}/stream/abc/mp3-128/1?p=0&ts=1`, { headers: { range: "bytes=0-3" } }),
      env,
      upstream
    );
    expect(res.status).toBe(206);
    expect(upstream.calls[0].init.headers.get("range")).toBe("bytes=0-3");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'; sandbox"
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(await res.text()).toBe("MP3BYTES");
  });

  it("blocks HTML and unexpected Content-Types on non-player routes", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://s4.bcbits.com/",
        response: () =>
          new Response("<script>alert(1)</script>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
      },
      {
        match: "https://f4.bcbits.com/",
        response: () =>
          new Response("<svg onload=alert(1)></svg>", {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          }),
      },
    ]);

    let res = await handle(new Request(`${ORIGIN}/s4/evil.html`), env, upstream);
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");

    res = await handle(new Request(`${ORIGIN}/f4/img/evil.svg`), env, upstream);
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("rewrites JSON from a stream refresh back to the relay", async () => {
    const upstream = fakeUpstream([
      {
        match:
          /^https:\/\/bandcamp\.com\/api\/stream\/1\/refresh\?url=https%3A%2F%2Ft4\.bcbits\.com/,
        response: () =>
          new Response(
            JSON.stringify({
              url: "https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&ts=2&token=new",
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          ),
      },
    ]);
    const search = `?url=${encodeURIComponent(`${ORIGIN}/stream/abc/mp3-128/1?p=0&ts=1&token=old`)}`;
    const res = await handle(new Request(`${ORIGIN}/api/stream/1/refresh${search}`), env, upstream);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect((await res.json()).url).toBe(`${ORIGIN}/stream/abc/mp3-128/1?p=0&ts=2&token=new`);
  });

  it("passes play statistics through as POST and enforces 64 KiB body cap", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://bandcamp.com/stat_record",
        response: (url, init) =>
          new Response(init.method === "POST" ? "ok" : "bad", {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
      },
    ]);
    let res = await handle(
      new Request(`${ORIGIN}/stat_record`, {
        method: "POST",
        body: "x=1",
        headers: { "content-type": "text/plain" },
      }),
      env,
      upstream
    );
    expect(res.status).toBe(200);
    expect(upstream.calls[0].init.method).toBe("POST");

    // Oversized Content-Length
    res = await handle(
      new Request(`${ORIGIN}/stat_record`, {
        method: "POST",
        body: "a".repeat(MAX_POST_BODY_BYTES + 1),
        headers: {
          "content-type": "text/plain",
          "content-length": String(MAX_POST_BODY_BYTES + 1),
        },
      }),
      env,
      upstream
    );
    expect(res.status).toBe(413);

    // Oversized streamed body without Content-Length
    res = await handle(
      streamingPostRequest(`${ORIGIN}/stat_record`, MAX_POST_BODY_BYTES + 1024, {
        "content-type": "text/plain",
      }),
      env,
      upstream
    );
    expect(res.status).toBe(413);
    expect(upstream.calls).toHaveLength(1);
  });

  it("blocks SSRF redirects on upstream responses and bounds valid redirect hops", async () => {
    const evilRedirect = fakeUpstream([
      {
        match: "https://t4.bcbits.com/stream/evil",
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:8080/internal" },
          }),
      },
      {
        match: "https://t4.bcbits.com/stream/port",
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://t4.bcbits.com:8443/stream/other" },
          }),
      },
      {
        match: "https://t4.bcbits.com/stream/userinfo",
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://user:pass@t4.bcbits.com/stream/other" },
          }),
      },
    ]);

    for (const p of ["/stream/evil", "/stream/port", "/stream/userinfo"]) {
      const res = await handle(new Request(`${ORIGIN}${p}`), env, evilRedirect);
      expect(res.status).toBe(403);
    }
    expect(evilRedirect.calls).toHaveLength(3);

    // Valid allowlisted redirect hop succeeds
    const validHop = fakeUpstream([
      {
        match: "https://t4.bcbits.com/stream/hop1",
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://t4.bcbits.com/stream/final" },
          }),
      },
      {
        match: "https://t4.bcbits.com/stream/final",
        response: () =>
          new Response("AUDIO", { status: 200, headers: { "content-type": "audio/mpeg" } }),
      },
    ]);
    let res = await handle(new Request(`${ORIGIN}/stream/hop1`), env, validHop);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("AUDIO");
    expect(validHop.calls).toHaveLength(2);

    // Infinite redirect loop is bounded to max 3 hops
    const loopUpstream = fakeUpstream([
      {
        match: "https://t4.bcbits.com/stream/loop",
        response: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://t4.bcbits.com/stream/loop" },
          }),
      },
    ]);
    res = await handle(new Request(`${ORIGIN}/stream/loop`), env, loopUpstream);
    expect(res.status).toBe(502);
    expect(loopUpstream.calls).toHaveLength(4);
  });

  it("enforces per-IP rate limits with 429 and Retry-After", async () => {
    const upstream = fakeUpstream([
      {
        match: "https://s4.bcbits.com/",
        response: () =>
          new Response("body{}", { status: 200, headers: { "content-type": "text/css" } }),
      },
    ]);
    const rlEnv = { ...env, RATE_LIMIT_MAX: "2", RATE_LIMIT_WINDOW_MS: "60000" };

    for (let i = 0; i < 2; i++) {
      const res = await handle(
        new Request(`${ORIGIN}/s4/a.css`, { headers: { "cf-connecting-ip": "198.51.100.10" } }),
        rlEnv,
        upstream
      );
      expect(res.status).toBe(200);
    }

    const blocked = await handle(
      new Request(`${ORIGIN}/s4/a.css`, { headers: { "cf-connecting-ip": "198.51.100.10" } }),
      rlEnv,
      upstream
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // Different IP is unaffected
    const otherIp = await handle(
      new Request(`${ORIGIN}/s4/a.css`, { headers: { "cf-connecting-ip": "198.51.100.11" } }),
      rlEnv,
      upstream
    );
    expect(otherIp.status).toBe(200);
  });

  it("returns 504 on upstream timeout", async () => {
    const timeoutUpstream = async () => {
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    };
    const res = await handle(new Request(`${ORIGIN}/s4/a.css`), env, timeoutUpstream);
    expect(res.status).toBe(504);
    expect((await res.json()).reason).toBe("upstream timeout");
  });

  it("redirects everything else to Bandcamp and answers CORS preflight", async () => {
    const upstream = fakeUpstream([]);
    let res = await handle(new Request(`${ORIGIN}/album/slow-motion`), env, upstream);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://bandcamp.com/album/slow-motion");
    res = await handle(
      new Request(`${ORIGIN}/health`, {
        method: "OPTIONS",
        headers: { origin: "https://simonlowes.com" },
      }),
      env,
      upstream
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://simonlowes.com");
    expect(upstream.calls).toHaveLength(0);
  });
});

describe("egress helper", () => {
  const env = { EGRESS_URL: "https://upstream.example/", EGRESS_TOKEN: "s3cret" };

  it("egressFetch sends the upstream URL and the token to the helper", async () => {
    const calls = [];
    const fetchViaHelper = egressFetch(env, async (url, init) => {
      calls.push({ url, init });
      return new Response("ok");
    });
    await fetchViaHelper("https://t4.bcbits.com/stream/a/mp3-128/1?x=1", {
      method: "GET",
      headers: { range: "bytes=0-9" },
      cf: { cacheEverything: true },
    });
    expect(calls[0].url).toBe(
      "https://upstream.example/fetch?url=" +
        encodeURIComponent("https://t4.bcbits.com/stream/a/mp3-128/1?x=1")
    );
    expect(calls[0].init.headers.get("x-relay-token")).toBe("s3cret");
    expect(calls[0].init.headers.get("range")).toBe("bytes=0-9");
    expect(calls[0].init.cf).toEqual({ cacheEverything: true });
  });

  it("relay refuses missing/wrong token, disallowed hosts, schemes, ports, userinfo, and paths", async () => {
    const upstream = async () => new Response("never");
    const authHeaders = { "x-relay-token": "s3cret" };

    // Missing token
    let res = await relay(
      new Request("http://helper/fetch?url=https://bandcamp.com/x"),
      env,
      upstream
    );
    expect(res.status).toBe(401);

    // Disallowed host, scheme, non-default port, userinfo, arbitrary bandcamp path
    const blockedUrls = [
      "https://evil.example/x",
      "http://bandcamp.com/EmbeddedPlayer/album=2665327263/",
      "https://bandcamp.com:8443/EmbeddedPlayer/album=2665327263/",
      "https://user:pass@bandcamp.com/EmbeddedPlayer/album=2665327263/",
      "https://user@t4.bcbits.com/stream/a/mp3-128/1",
      "https://bandcamp.com/api/other/endpoint",
      "https://t4.bcbits.com/not-a-stream",
    ];
    for (const targetUrl of blockedUrls) {
      res = await relay(
        new Request("http://helper/fetch?url=" + encodeURIComponent(targetUrl), {
          headers: authHeaders,
        }),
        env,
        upstream
      );
      expect(res.status).toBe(403);
    }

    // Disallowed method on allowed path
    res = await relay(
      new Request(
        "http://helper/fetch?url=" +
          encodeURIComponent("https://bandcamp.com/EmbeddedPlayer/album=2665327263/"),
        { method: "POST", headers: authHeaders, body: "x=1" }
      ),
      env,
      upstream
    );
    expect(res.status).toBe(405);

    expect((await relay(new Request("http://helper/healthz"), env, upstream)).status).toBe(200);
  });

  it("relay blocks SSRF redirects and bounds valid redirect hops", async () => {
    const authHeaders = { "x-relay-token": "s3cret" };
    const calls = [];
    const evilUpstream = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/evil")) {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      if (url.endsWith("/port")) {
        return new Response(null, {
          status: 301,
          headers: { location: "https://t4.bcbits.com:9000/stream/a" },
        });
      }
      if (url.endsWith("/userinfo")) {
        return new Response(null, {
          status: 307,
          headers: { location: "https://admin:secret@t4.bcbits.com/stream/a" },
        });
      }
      return new Response("never", { status: 200 });
    };

    for (const suffix of ["evil", "port", "userinfo"]) {
      const res = await relay(
        new Request(
          "http://helper/fetch?url=" + encodeURIComponent(`https://t4.bcbits.com/stream/${suffix}`),
          { headers: authHeaders }
        ),
        env,
        evilUpstream
      );
      expect(res.status).toBe(403);
    }
    expect(calls).toHaveLength(3);
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);

    // Valid allowlisted redirect hop works
    const hopCalls = [];
    const validRedirectUpstream = async (url) => {
      hopCalls.push(url);
      if (url === "https://t4.bcbits.com/stream/start") {
        return new Response(null, {
          status: 302,
          headers: { location: "/stream/dest" },
        });
      }
      return new Response("stream-data", {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    };
    const okRes = await relay(
      new Request(
        "http://helper/fetch?url=" + encodeURIComponent("https://t4.bcbits.com/stream/start"),
        { headers: authHeaders }
      ),
      env,
      validRedirectUpstream
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("stream-data");
    expect(hopCalls).toEqual([
      "https://t4.bcbits.com/stream/start",
      "https://t4.bcbits.com/stream/dest",
    ]);

    // Too many redirects returns 502
    let loopCount = 0;
    const loopUpstream = async () => {
      loopCount++;
      return new Response(null, {
        status: 302,
        headers: { location: "https://t4.bcbits.com/stream/loop" },
      });
    };
    const loopRes = await relay(
      new Request(
        "http://helper/fetch?url=" + encodeURIComponent("https://t4.bcbits.com/stream/loop"),
        { headers: authHeaders }
      ),
      env,
      loopUpstream
    );
    expect(loopRes.status).toBe(502);
    expect(loopCount).toBe(4);
  });

  it("relay forwards the request to Bandcamp and strips encoding headers", async () => {
    const seen = [];
    const upstream = async (url, init) => {
      seen.push({ url, init });
      return new Response("body", {
        status: 206,
        headers: {
          "content-type": "audio/mpeg",
          "content-encoding": "gzip",
          "content-range": "bytes 0-3/4",
        },
      });
    };
    const res = await relay(
      new Request(
        "http://helper/fetch?url=" + encodeURIComponent("https://t4.bcbits.com/stream/a/mp3-128/1"),
        { headers: { "x-relay-token": "s3cret", range: "bytes=0-3", cookie: "no=thanks" } }
      ),
      env,
      upstream
    );
    expect(seen[0].url).toBe("https://t4.bcbits.com/stream/a/mp3-128/1");
    expect(seen[0].init.headers.get("range")).toBe("bytes=0-3");
    expect(seen[0].init.headers.get("cookie")).toBeNull();
    expect(seen[0].init.headers.get("user-agent")).toContain("SimonLowesPlayerProxy");
    expect(seen[0].init.redirect).toBe("manual");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-3/4");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("body");
  });

  it("relay passes a bounded POST body through and rejects oversized bodies", async () => {
    let got;
    const upstream = async (url, init) => {
      got = {
        url,
        body: new TextDecoder().decode(init.body),
        type: init.headers.get("content-type"),
      };
      return new Response("ok");
    };
    const res = await relay(
      new Request(
        "http://helper/fetch?url=" + encodeURIComponent("https://bandcamp.com/stat_record"),
        {
          method: "POST",
          headers: { "x-relay-token": "s3cret", "content-type": "text/plain" },
          body: "played",
        }
      ),
      env,
      upstream
    );
    expect(res.status).toBe(200);
    expect(got).toEqual({
      url: "https://bandcamp.com/stat_record",
      body: "played",
      type: "text/plain",
    });

    const tooBig = await relay(
      streamingPostRequest(
        "http://helper/fetch?url=" + encodeURIComponent("https://bandcamp.com/stat_record"),
        RELAY_MAX_BODY_BYTES + 1024,
        { "x-relay-token": "s3cret", "content-type": "text/plain" }
      ),
      env,
      upstream
    );
    expect(tooBig.status).toBe(413);
  });
});
