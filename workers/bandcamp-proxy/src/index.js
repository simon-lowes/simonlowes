/**
 * simonlowes.com Bandcamp player proxy (Cloudflare Worker).
 *
 * Serves Bandcamp's embedded player for one artist's releases from a
 * first-party host (player.simonlowes.com) so that browsers or networks that
 * block Bandcamp's CDN (s4/f4/t4.bcbits.com) still get the real player. The
 * Worker fetches each upstream resource, rewrites the handful of absolute
 * host references so everything the player needs comes back through this
 * host, and streams the audio with Range requests passed through.
 *
 * It is a transparent relay, not a copy: nothing is stored, every request
 * goes to Bandcamp, play statistics still reach bandcamp.com, and buy/share
 * links still go to Bandcamp. Bandcamp sits behind bot protection that can
 * decide to challenge these requests at any time, so /health reports whether
 * the upstream currently answers with a real player, and the site falls back
 * to its own player when it does not.
 *
 * Routes (all relative to this host):
 *   GET  /EmbeddedPlayer/*        allowlisted release player document (rewritten)
 *   GET  /s4/*  /img/* /css/* /jslib/*   player script, styles, sprites
 *   GET  /f4/*                    artwork (raster images only)
 *   GET  /stream/*                audio (Range forwarded, body streamed)
 *   GET  /api/stream/1/refresh    renews an expired t4.bcbits.com stream URL
 *   POST /stat_record             play statistics, passed through (bounded body)
 *   GET  /health                  { ok, reason, checkedAt } with CORS for the site
 *   anything else                 403 for disallowed /EmbeddedPlayer/* or /api/*,
 *                                 302 to the same path on bandcamp.com otherwise
 */

export const UPSTREAM = {
  s4: "https://s4.bcbits.com",
  f4: "https://f4.bcbits.com",
  t4: "https://t4.bcbits.com",
  bandcamp: "https://bandcamp.com",
};

export const ALLOWED_UPSTREAM_HOSTS = new Set([
  "bandcamp.com",
  "s4.bcbits.com",
  "f4.bcbits.com",
  "t4.bcbits.com",
]);

/** Identifies this relay honestly to Bandcamp. */
export const USER_AGENT = "SimonLowesPlayerProxy/1.0 (+https://simonlowes.com)";

/** The release the health check loads; must match an allowlisted release. */
export const DEFAULT_HEALTH_PATH =
  "/EmbeddedPlayer/track=1751442335/size=small/bgcol=0a0a0f/linkcol=00d4ff/transparent=true/";

/**
 * Default Bandcamp release IDs served by this proxy (overridable via
 * ALLOWED_RELEASES): every Bandcamp song in the site's src/data/bandcamp.ts.
 */
export const DEFAULT_ALLOWED_RELEASES = [
  "track=1751442335", // Slow Motion
  "track=1822760554", // Imitate
  "track=502144356", // Time
  "track=4001203602", // Stolen Moment
  "track=3343710794", // Nobody Else
  "track=2447536455", // False Light
  "track=795372633", // Mother Earth
  "track=786727119", // For As Long As It Can Be
  "track=2244630132", // Here Right Now
  "track=2955253136", // Turn Me Off
  "track=1645855260", // Eternity
  "track=3451644367", // When It Falls
  "track=742524611", // Air
  "track=2944053869", // Nobody
];

/** Maximum accepted POST body size (64 KiB) to prevent memory exhaustion. */
export const MAX_POST_BODY_BYTES = 64 * 1024;

/** Maximum number of validated 3xx redirect hops to follow upstream. */
export const MAX_REDIRECTS = 3;

/** Upstream fetch timeout in milliseconds. */
export const UPSTREAM_TIMEOUT_MS = 15_000;

/** Isolate-local per-IP rate limiting defaults (pair with Cloudflare WAF Rate Limiting). */
export const DEFAULT_RATE_LIMIT_MAX = 120;
export const DEFAULT_STRICT_RATE_LIMIT_MAX = 30;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_RATE_LIMIT_ENTRIES = 10_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_TYPES = /text\/html|application\/json|text\/css|javascript|image\/svg\+xml/i;
const NON_PLAYER_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

const MEDIA_TYPE_ALLOWLISTS = {
  player: new Set(["text/html"]),
  artwork: new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]),
  asset: new Set([
    "text/javascript",
    "application/javascript",
    "application/x-javascript",
    "text/css",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/x-icon",
    "image/vnd.microsoft.icon",
    "image/svg+xml",
    "font/woff",
    "font/woff2",
    "font/ttf",
    "font/otf",
    "application/font-woff",
    "application/font-woff2",
    "application/json",
  ]),
  refresh: new Set(["application/json"]),
  api: new Set(["application/json", "text/plain", ""]),
};

const rateLimitStore = new Map();

/** Clear isolate-local rate limit state (primarily for unit tests). */
export function resetRateLimits() {
  rateLimitStore.clear();
}

function hasControlChars(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasUnsafePath(pathname) {
  return (
    pathname.includes("..") ||
    pathname.includes("\\") ||
    /%2e|%2f|%5c/i.test(pathname) ||
    hasControlChars(pathname)
  );
}

/**
 * True only for HTTPS URLs on an allowlisted Bandcamp host with default port
 * and no embedded credentials (userinfo).
 */
export function isAllowedUpstreamUrl(url) {
  if (!(url instanceof URL)) return false;
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    ALLOWED_UPSTREAM_HOSTS.has(url.hostname)
  );
}

/** Parse configured ALLOWED_RELEASES (comma-separated `album=<id>` / `track=<id>`). */
export function allowedReleases(env = {}) {
  const raw = env.ALLOWED_RELEASES;
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_ALLOWED_RELEASES;
  const parsed = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^(album|track)=\d+$/.test(s));
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_RELEASES;
}

/**
 * True only when `pathname` is a well-formed `/EmbeddedPlayer/...` path whose
 * release segment(s) (`album=<id>` / `track=<id>`) are all on the allowlist.
 */
export function isAllowedPlayerPath(pathname, env = {}) {
  if (!pathname.startsWith("/EmbeddedPlayer/") || hasUnsafePath(pathname)) return false;
  const segments = pathname.slice("/EmbeddedPlayer/".length).split("/").filter(Boolean);
  if (segments.length === 0) return false;

  const allowlist = new Set(allowedReleases(env));
  let releaseCount = 0;
  for (const segment of segments) {
    if (!/^[a-z0-9_]+=[a-z0-9_-]+$/i.test(segment)) return false;
    const lower = segment.toLowerCase();
    if (lower.startsWith("album=") || lower.startsWith("track=")) {
      if (!allowlist.has(lower)) return false;
      releaseCount++;
    }
  }
  return releaseCount > 0;
}

/** Check whether an upstream response Content-Type is permitted for this route class. */
export function isAllowedContentType(kind, pathname, contentType) {
  const mediaType = (contentType || "").split(";")[0].trim().toLowerCase();
  if (kind === "stream") {
    return mediaType.startsWith("audio/") || mediaType === "application/octet-stream";
  }
  if (kind === "asset" && pathname.startsWith("/f4/")) {
    return MEDIA_TYPE_ALLOWLISTS.artwork.has(mediaType);
  }
  const allowed = MEDIA_TYPE_ALLOWLISTS[kind];
  return allowed ? allowed.has(mediaType) : false;
}

/** Upstream host -> path prefix on this origin. Order matters for rewrite. */
export function hostMap(origin) {
  return [
    [UPSTREAM.s4, `${origin}/s4`],
    [UPSTREAM.f4, `${origin}/f4`],
    // Streams must live at the proxy root: the player recognises
    // /stream/<hash>/<format>/<id> paths when it decides to refresh a URL.
    [UPSTREAM.t4, origin],
    [UPSTREAM.bandcamp, origin],
    ["http://bandcamp.com", origin],
  ];
}

/** Point every absolute upstream reference in a text body at this origin. */
export function rewrite(text, origin) {
  let out = text;
  for (const [host, prefix] of hostMap(origin)) out = out.split(host).join(prefix);
  return out;
}

/** Undo rewrite() for a URL the player sends back to us (stream refresh). */
export function unrewrite(text, origin) {
  let out = text;
  // Longest prefixes first so "/s4" is not swallowed by the bare origin.
  for (const [host, prefix] of hostMap(origin)
    .filter(([h]) => h !== "http://bandcamp.com")
    .sort((a, b) => b[1].length - a[1].length)) {
    out = out.split(prefix).join(host);
  }
  return out;
}

/** True when the upstream answered with a bot challenge or not the player. */
export function looksLikeChallenge(html) {
  if (!html) return true;
  // Plain substring checks only: this runs on uncontrolled upstream bodies.
  // The real player always carries its data attribute; a bot challenge or
  // any other page never does.
  if (!html.includes("data-player-data")) return true;
  return html.includes("<title>Client Challenge");
}

/**
 * Map a request path on this host to its upstream URL.
 * Returns null for paths this proxy does not serve.
 */
export function resolveTarget(pathname, search, origin, env = {}) {
  if (hasUnsafePath(pathname)) return null;
  const s = search || "";
  if (pathname.startsWith("/s4/"))
    return { url: UPSTREAM.s4 + pathname.slice(3) + s, kind: "asset" };
  if (pathname.startsWith("/f4/"))
    return { url: UPSTREAM.f4 + pathname.slice(3) + s, kind: "asset" };
  if (/^\/(img|css|jslib)\//.test(pathname))
    return { url: UPSTREAM.s4 + pathname + s, kind: "asset" };
  if (pathname.startsWith("/stream/")) return { url: UPSTREAM.t4 + pathname + s, kind: "stream" };
  if (pathname.startsWith("/EmbeddedPlayer/")) {
    if (!isAllowedPlayerPath(pathname, env)) return null;
    return { url: UPSTREAM.bandcamp + pathname + s, kind: "player" };
  }
  if (pathname === "/api/stream/1/refresh") {
    const params = new URLSearchParams(s);
    const restored = unrewrite(params.get("url") || "", origin);
    let parsedStream;
    try {
      parsedStream = new URL(restored);
    } catch {
      return null;
    }
    if (
      parsedStream.protocol !== "https:" ||
      parsedStream.hostname !== "t4.bcbits.com" ||
      parsedStream.port !== "" ||
      parsedStream.username !== "" ||
      parsedStream.password !== "" ||
      !parsedStream.pathname.startsWith("/stream/") ||
      hasUnsafePath(parsedStream.pathname)
    ) {
      return null;
    }
    params.set("url", restored);
    return { url: `${UPSTREAM.bandcamp}${pathname}?${params.toString()}`, kind: "refresh" };
  }
  if (pathname === "/stat_record") {
    return { url: UPSTREAM.bandcamp + pathname + s, kind: "api" };
  }
  return null;
}

const DROP_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-security-policy",
  "content-security-policy-report-only",
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "strict-transport-security",
  "alt-svc",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
]);

const FORWARD_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "range",
  "content-type",
  "referer",
  "if-none-match",
  "if-modified-since",
];

function upstreamHeaders(request) {
  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("user-agent", USER_AGENT);
  return headers;
}

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "https://simonlowes.com,https://www.simonlowes.com")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function allowLocalhost(env = {}) {
  return String(env.ALLOW_LOCALHOST || "").toLowerCase() === "true";
}

function corsHeaders(request, env = {}) {
  const origin = request.headers.get("origin") || "";
  const allowed = allowedOrigins(env);
  const ok =
    allowed.includes(origin) ||
    (allowLocalhost(env) && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
  const headers = new Headers({ vary: "origin" });
  if (ok) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, OPTIONS");
    headers.set("access-control-max-age", "600");
  }
  return headers;
}

function frameAncestors(env = {}) {
  const list = allowLocalhost(env)
    ? allowedOrigins(env).concat(["http://localhost:*", "http://127.0.0.1:*"])
    : allowedOrigins(env);
  return `frame-ancestors ${list.join(" ")}`;
}

function applySecurityHeaders(headers, { isPlayer = false, env = {} } = {}) {
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-robots-tag", "noindex");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  if (isPlayer) {
    headers.set("content-security-policy", frameAncestors(env));
  } else {
    headers.set("content-security-policy", NON_PLAYER_CSP);
    headers.set("x-frame-options", "DENY");
  }
  return headers;
}

function json(body, status, extra) {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json; charset=utf-8");
  applySecurityHeaders(headers, { isPlayer: false });
  return new Response(JSON.stringify(body), { status, headers });
}

function checkRateLimit(request, bucket, env = {}) {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return { allowed: true };

  const windowMs = Number(env.RATE_LIMIT_WINDOW_MS) || DEFAULT_RATE_LIMIT_WINDOW_MS;
  const max =
    bucket === "strict"
      ? Number(env.STRICT_RATE_LIMIT_MAX) || DEFAULT_STRICT_RATE_LIMIT_MAX
      : Number(env.RATE_LIMIT_MAX) || DEFAULT_RATE_LIMIT_MAX;

  const now = Date.now();
  const key = `${bucket}:${ip}`;
  let entry = rateLimitStore.get(key);
  if (!entry || entry.resetAt <= now) {
    if (rateLimitStore.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [k, v] of rateLimitStore) {
        if (v.resetAt <= now) rateLimitStore.delete(k);
      }
      if (rateLimitStore.size >= MAX_RATE_LIMIT_ENTRIES) {
        const oldestKey = rateLimitStore.keys().next().value;
        if (oldestKey !== undefined) rateLimitStore.delete(oldestKey);
      }
    }
    entry = { count: 0, resetAt: now + windowMs };
    rateLimitStore.set(key, entry);
  }
  entry.count++;
  if (entry.count > max) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, retryAfter };
  }
  return { allowed: true };
}

async function readBoundedBody(request, maxBytes = MAX_POST_BODY_BYTES) {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxBytes) {
      return { tooLarge: true, body: null };
    }
  }
  if (!request.body) {
    return { tooLarge: false, body: new Uint8Array(0) };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, body: null };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, body: out };
}

async function fetchUpstreamSafely(initialUrl, init, upstreamFetch, timeoutMs) {
  let currentUrl = initialUrl;
  let method = init.method || "GET";
  let body = init.body;
  let headers = new Headers(init.headers);

  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const reqInit = {
      method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== undefined) reqInit.body = body;
    if (init.cf) reqInit.cf = init.cf;

    const response = await upstreamFetch(currentUrl.href, reqInit);

    if (!REDIRECT_STATUSES.has(response.status)) {
      return { ok: true, response };
    }

    const location = response.headers.get("location");
    if (!location) {
      return { ok: true, response };
    }

    await response.body?.cancel().catch(() => {});

    if (hops === MAX_REDIRECTS) {
      return { ok: false, status: 502, reason: "too many redirects" };
    }

    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      return { ok: false, status: 502, reason: "invalid redirect" };
    }

    if (!isAllowedUpstreamUrl(nextUrl) || hasUnsafePath(nextUrl.pathname)) {
      return { ok: false, status: 403, reason: "redirect target not allowed" };
    }

    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST")
    ) {
      method = "GET";
      body = undefined;
      headers = new Headers(headers);
      headers.delete("content-type");
      headers.delete("content-length");
    }

    currentUrl = nextUrl;
  }

  return { ok: false, status: 502, reason: "too many redirects" };
}

/**
 * Fetch the player document upstream and say whether it is really the
 * player (not a bot challenge). Shared by /health and /EmbeddedPlayer.
 */
async function checkUpstream(path, env, upstreamFetch) {
  if (!isAllowedPlayerPath(path, env)) {
    return { ok: false, reason: "invalid health path", html: "", upstream: null };
  }
  const targetUrl = new URL(path, UPSTREAM.bandcamp);
  if (!isAllowedUpstreamUrl(targetUrl)) {
    return { ok: false, reason: "invalid health target", html: "", upstream: null };
  }
  const timeoutMs = Number(env.UPSTREAM_TIMEOUT_MS) || UPSTREAM_TIMEOUT_MS;
  const result = await fetchUpstreamSafely(
    targetUrl,
    { headers: { "user-agent": USER_AGENT, accept: "text/html" } },
    upstreamFetch,
    timeoutMs
  );
  if (!result.ok) {
    return { ok: false, reason: result.reason, html: "", upstream: null };
  }
  const response = result.response;
  const html = await response.text();
  // What the upstream answered, for /health: enough to tell a bot challenge
  // from an outage without exposing the page itself.
  const titleMatch = html.match(/<title>([^<]{0,80})/);
  const upstream = {
    status: response.status,
    title: titleMatch ? titleMatch[1] : "",
    server: response.headers.get("server") || "",
    servedBy: response.headers.get("x-served-by") || "",
    length: html.length,
    snippet: html.slice(0, 160).replace(/\s+/g, " "),
  };
  if (!response.ok) return { ok: false, reason: `upstream ${response.status}`, html: "", upstream };
  if (looksLikeChallenge(html)) return { ok: false, reason: "challenge", html: "", upstream };
  return { ok: true, reason: "ok", html, upstream };
}

/**
 * Handle one request. `upstreamFetch` is injectable so the Worker can be
 * exercised in Node without network.
 */
export async function handle(request, env = {}, upstreamFetch = fetch) {
  const url = new URL(request.url);
  const origin = url.origin;
  const path = url.pathname;

  if (request.method === "OPTIONS") {
    const headers = corsHeaders(request, env);
    headers.set("x-content-type-options", "nosniff");
    return new Response(null, { status: 204, headers });
  }

  const rateBucket = path === "/health" || path === "/stat_record" ? "strict" : "general";
  const rate = checkRateLimit(request, rateBucket, env);
  if (!rate.allowed) {
    return json({ ok: false, reason: "rate limit exceeded" }, 429, {
      "retry-after": String(rate.retryAfter),
      "cache-control": "no-store",
    });
  }

  if (path === "/health") {
    if (!["GET", "HEAD"].includes(request.method)) {
      return json({ ok: false, reason: "method not allowed" }, 405, {
        "cache-control": "no-store",
      });
    }
    const cors = corsHeaders(request, env);
    cors.set("cache-control", "public, max-age=60");
    try {
      const result = await checkUpstream(
        env.HEALTH_PATH || DEFAULT_HEALTH_PATH,
        env,
        upstreamFetch
      );
      return json(
        {
          ok: result.ok,
          reason: result.reason,
          checkedAt: new Date().toISOString(),
          upstream: result.upstream,
        },
        result.ok ? 200 : 503,
        cors
      );
    } catch (error) {
      const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      return json(
        {
          ok: false,
          reason: isTimeout ? "upstream timeout" : "upstream error",
          checkedAt: new Date().toISOString(),
        },
        503,
        cors
      );
    }
  }

  const target = resolveTarget(path, url.search, origin, env);
  if (!target) {
    if (path.startsWith("/EmbeddedPlayer/")) {
      return json({ ok: false, reason: "release not allowed" }, 403, {
        "cache-control": "no-store",
      });
    }
    if (path.startsWith("/api/")) {
      return json({ ok: false, reason: "endpoint not allowed" }, 403, {
        "cache-control": "no-store",
      });
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      return json({ ok: false, reason: "method not allowed" }, 405, {
        "cache-control": "no-store",
      });
    }
    if (hasUnsafePath(path) || path.startsWith("//")) {
      return json({ ok: false, reason: "bad path" }, 400, { "cache-control": "no-store" });
    }
    // Buy / share / logo links land on the real Bandcamp
    const redirectHeaders = new Headers({
      location: UPSTREAM.bandcamp + path + url.search,
    });
    applySecurityHeaders(redirectHeaders, { isPlayer: false });
    return new Response(null, { status: 302, headers: redirectHeaders });
  }

  const allowedMethods = target.kind === "api" ? ["POST"] : ["GET", "HEAD"];
  if (!allowedMethods.includes(request.method)) {
    return json({ ok: false, reason: "method not allowed" }, 405, {
      "cache-control": "no-store",
    });
  }

  let targetUrl;
  try {
    targetUrl = new URL(target.url);
  } catch {
    return json({ ok: false, reason: "bad target" }, 400, { "cache-control": "no-store" });
  }
  if (!isAllowedUpstreamUrl(targetUrl)) {
    return json({ ok: false, reason: "host not allowed" }, 403, { "cache-control": "no-store" });
  }

  const init = {
    method: request.method,
    headers: upstreamHeaders(request),
  };
  if (request.method === "POST") {
    const parsedBody = await readBoundedBody(request, MAX_POST_BODY_BYTES);
    if (parsedBody.tooLarge) {
      return json({ ok: false, reason: "payload too large" }, 413, {
        "cache-control": "no-store",
      });
    }
    init.body = parsedBody.body;
  }
  if (target.kind === "asset") {
    // Hashed bundles and artwork: let Cloudflare's edge keep them for a day
    init.cf = { cacheEverything: true, cacheTtl: 86400 };
  }

  const timeoutMs = Number(env.UPSTREAM_TIMEOUT_MS) || UPSTREAM_TIMEOUT_MS;
  let fetchResult;
  try {
    fetchResult = await fetchUpstreamSafely(targetUrl, init, upstreamFetch, timeoutMs);
  } catch (error) {
    const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return json(
      { ok: false, reason: isTimeout ? "upstream timeout" : "upstream unreachable" },
      isTimeout ? 504 : 502,
      { "cache-control": "no-store" }
    );
  }
  if (!fetchResult.ok) {
    return json({ ok: false, reason: fetchResult.reason }, fetchResult.status, {
      "cache-control": "no-store",
    });
  }

  const upstream = fetchResult.response;
  const headers = new Headers();
  for (const [name, value] of upstream.headers) {
    if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  }
  applySecurityHeaders(headers, { isPlayer: target.kind === "player", env });

  if (upstream.status === 204 || upstream.status === 304) {
    await upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: upstream.status, headers });
  }

  const contentType = upstream.headers.get("content-type") || "";

  if (target.kind === "player") {
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      return json({ ok: false, reason: `upstream ${upstream.status}` }, 503, {
        "cache-control": "no-store",
      });
    }
    if (!isAllowedContentType("player", path, contentType)) {
      await upstream.body?.cancel().catch(() => {});
      return json({ ok: false, reason: "unexpected content-type" }, 502, {
        "cache-control": "no-store",
      });
    }
    headers.set("cache-control", "private, no-store");
    if (request.method === "HEAD") {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, { status: upstream.status, headers });
    }
    const html = await upstream.text();
    if (looksLikeChallenge(html)) {
      return json({ ok: false, reason: "challenge" }, 503, {
        "cache-control": "no-store",
      });
    }
    return new Response(rewrite(html, origin), { status: upstream.status, headers });
  }

  // Non-player routes: enforce strict Content-Type allowlist so HTML or
  // unexpected document types are never served on player.simonlowes.com.
  if (!isAllowedContentType(target.kind, path, contentType)) {
    await upstream.body?.cancel().catch(() => {});
    if (!upstream.ok) {
      return json({ ok: false, reason: `upstream ${upstream.status}` }, upstream.status, {
        "cache-control": "no-store",
      });
    }
    return json({ ok: false, reason: "unexpected content-type" }, 502, {
      "cache-control": "no-store",
    });
  }

  if (target.kind === "stream") {
    // Audio: stream the body straight through, Range semantics intact
    headers.set("cache-control", "private, no-store");
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  }

  if (!TEXT_TYPES.test(contentType)) {
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  }

  if (request.method === "HEAD") {
    await upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: upstream.status, headers });
  }

  let text = await upstream.text();
  text = rewrite(text, origin);
  return new Response(text, { status: upstream.status, headers });
}

/**
 * A fetch that goes through the egress helper (egress/relay.mjs on the VPS)
 * instead of leaving Cloudflare's network directly. Bandcamp's bot
 * protection challenges every dynamic request from Cloudflare's own
 * addresses, whatever the headers; from the VPS it answers with the player.
 * The upstream URL travels in the query string, the shared token in a
 * header; method, headers, body and the edge-cache hint pass through.
 */
export function egressFetch(env, baseFetch = fetch) {
  // Strip trailing slashes without a regex (CodeQL: the value is configuration)
  let base = String(env.EGRESS_URL);
  while (base.endsWith("/")) base = base.slice(0, -1);
  return (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("x-relay-token", env.EGRESS_TOKEN || "");
    return baseFetch(`${base}/fetch?url=${encodeURIComponent(url)}`, { ...init, headers });
  };
}

export default {
  fetch(request, env, _ctx) {
    const upstreamFetch = env.EGRESS_URL ? egressFetch(env) : fetch;
    return handle(request, env, upstreamFetch);
  },
};
