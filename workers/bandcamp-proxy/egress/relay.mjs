/**
 * Egress helper for the Bandcamp relay Worker.
 *
 * Bandcamp sits behind Fastly's bot protection, which answers every dynamic
 * request from Cloudflare's own network with a JavaScript challenge, whatever
 * the headers; the same request from an ordinary server gets the player. So
 * the Worker does not fetch Bandcamp itself: it asks this helper, running on
 * the site's VPS, to fetch on its behalf. The helper accepts only requests
 * carrying the shared token, only for Bandcamp's hosts, and forwards the same
 * small set of headers the Worker would have sent.
 *
 * Runs on Node 22 with no dependencies. `relay()` is the whole logic, on Web
 * Request/Response objects so it can be unit-tested; server.mjs wraps it in
 * an HTTP server.
 */

import { timingSafeEqual } from "node:crypto";

export const USER_AGENT = "SimonLowesPlayerProxy/1.0 (+https://simonlowes.com)";

export const ALLOWED_HOSTS = new Set([
  "bandcamp.com",
  "s4.bcbits.com",
  "f4.bcbits.com",
  "t4.bcbits.com",
]);

/** Maximum accepted POST body size (64 KiB) to prevent memory exhaustion. */
export const MAX_POST_BODY_BYTES = 64 * 1024;

/** Maximum number of validated 3xx redirect hops to follow upstream. */
export const MAX_REDIRECTS = 3;

/** Upstream fetch timeout in milliseconds. */
export const UPSTREAM_TIMEOUT_MS = 15_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const FORWARD_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "range",
  "content-type",
  "referer",
  "if-none-match",
  "if-modified-since",
];

// Node's fetch has already decoded the body, so the encoding headers would lie;
// the rest are hop-by-hop.
const DROP_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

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
export function isAllowedTargetUrl(url) {
  if (!(url instanceof URL)) return false;
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    ALLOWED_HOSTS.has(url.hostname)
  );
}

/**
 * Allowed HTTP methods for an initial target URL. Returns null if the path is
 * not an endpoint the relay should ever serve on that host.
 */
function allowedMethodsForTarget(url) {
  if (hasUnsafePath(url.pathname)) return null;
  if (url.hostname === "bandcamp.com") {
    if (url.pathname === "/stat_record") return new Set(["POST"]);
    if (url.pathname.startsWith("/EmbeddedPlayer/") || url.pathname === "/api/stream/1/refresh") {
      return new Set(["GET", "HEAD"]);
    }
    return null;
  }
  if (url.hostname === "t4.bcbits.com") {
    return url.pathname.startsWith("/stream/") ? new Set(["GET", "HEAD"]) : null;
  }
  if (url.hostname === "s4.bcbits.com" || url.hostname === "f4.bcbits.com") {
    return new Set(["GET", "HEAD"]);
  }
  return null;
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

function tokenMatches(given, expected) {
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function text(body, status) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

async function fetchWithValidatedRedirects(initialUrl, init, upstreamFetch, timeoutMs) {
  let currentUrl = initialUrl;
  let method = init.method || "GET";
  let body = init.body;
  let headers = new Headers(init.headers);

  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    const response = await upstreamFetch(currentUrl.href, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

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

    if (!isAllowedTargetUrl(nextUrl) || hasUnsafePath(nextUrl.pathname)) {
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
 * Handle one request. `env` carries EGRESS_TOKEN; `upstreamFetch` is
 * injectable for tests.
 */
export async function relay(request, env = process.env, upstreamFetch = fetch) {
  const url = new URL(request.url);

  if (url.pathname === "/healthz") return text("ok", 200);
  if (url.pathname !== "/fetch") return text("not found", 404);

  if (!tokenMatches(request.headers.get("x-relay-token"), env.EGRESS_TOKEN)) {
    return text("unauthorized", 401);
  }

  let target;
  try {
    target = new URL(url.searchParams.get("url") || "");
  } catch {
    return text("bad url", 400);
  }
  if (!isAllowedTargetUrl(target)) {
    return text("host not allowed", 403);
  }
  if (!["GET", "HEAD", "POST"].includes(request.method)) {
    return text("method not allowed", 405);
  }
  const allowedMethods = allowedMethodsForTarget(target);
  if (!allowedMethods) {
    return text("path not allowed", 403);
  }
  if (!allowedMethods.has(request.method)) {
    return text("method not allowed", 405);
  }

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("user-agent", USER_AGENT);

  const init = { method: request.method, headers };
  if (request.method === "POST") {
    const parsedBody = await readBoundedBody(request, MAX_POST_BODY_BYTES);
    if (parsedBody.tooLarge) return text("payload too large", 413);
    init.body = parsedBody.body;
  }

  const timeoutMs = Number(env.UPSTREAM_TIMEOUT_MS) || UPSTREAM_TIMEOUT_MS;
  let result;
  try {
    result = await fetchWithValidatedRedirects(target, init, upstreamFetch, timeoutMs);
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return text("upstream timeout", 504);
    }
    return text("upstream unreachable", 502);
  }
  if (!result.ok) {
    return text(result.reason, result.status);
  }

  const upstream = result.response;
  const out = new Headers();
  for (const [name, value] of upstream.headers) {
    if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) out.set(name, value);
  }
  out.set("x-content-type-options", "nosniff");
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: out,
  });
}
