/**
 * The songs the site player can hold (src/components/BandcampPlayer.astro).
 *
 * `SONGS` is every song on Bandcamp: tracks, never albums. Each visit draws a few of
 * them at random for the homepage list (src/components/SongLineup.astro), and the player
 * opens with the first of those. `BANDCAMP.release` is only for browsers without scripts.
 * A release added here must also be allowed on the relay: ALLOWED_RELEASES in
 * workers/bandcamp-proxy/wrangler.toml and DEFAULT_ALLOWED_RELEASES in its
 * src/index.js (tests/bandcamp.test.js checks that they agree).
 *
 * `id` is the numeric Bandcamp ID the embedded player needs. To find it, open
 * the release on Bandcamp while logged in, click "Share / Embed", pick any
 * player size and copy the number after `album=` (or `track=` for a single)
 * in the generated iframe URL:
 *   https://bandcamp.com/EmbeddedPlayer/album=NNNNNNNNNN/...
 * Set `kind` to match ("album" or "track").
 *
 * While `id` is empty the player still renders: the glass bar shows the
 * release title and links to Bandcamp, and nothing is loaded from bandcamp.com.
 */
export type BandcampKind = "album" | "track";

export interface BandcampRelease {
  title: string;
  url: string;
  kind: BandcampKind;
  id: string;
}

export const BANDCAMP = {
  artistName: "Simon Lowes",
  artistUrl: "https://simonlowes.bandcamp.com",
  release: {
    title: "Slow Motion",
    url: "https://simonlowes.bandcamp.com/track/slow-motion",
    kind: "track",
    id: "1751442335",
  } as BandcampRelease,
} as const;

/** A song the player can hold. */
export interface Song {
  /** Stable key shared by the homepage list and the player. */
  slug: string;
  title: string;
  release: BandcampRelease;
}

const toSong = (release: BandcampRelease): Song => ({
  slug: release.url.slice(release.url.lastIndexOf("/") + 1),
  title: release.title,
  release,
});

/** What the player holds without scripts. */
export const DEFAULT_SONG: Song = toSong(BANDCAMP.release);

/** Title, last part of the Bandcamp address, track ID. "Never There" stays out: Simon's choice. */
const TRACKS = [
  ["Imitate", "imitate-2", "1822760554"],
  ["Time", "time", "502144356"],
  ["Stolen Moment", "stolen-moment", "4001203602"],
  ["Nobody Else", "nobody-else", "3343710794"],
  ["False Light", "false-light", "2447536455"],
  ["Mother Earth", "mother-earth", "795372633"],
  ["For As Long As It Can Be", "for-as-long-as-it-can-be", "786727119"],
  ["Here Right Now", "here-right-now", "2244630132"],
  ["Turn Me Off", "turn-me-off", "2955253136"],
  ["Eternity", "eternity", "1645855260"],
  ["When It Falls", "when-it-falls", "3451644367"],
  ["Air", "air", "742524611"],
  ["Nobody", "nobody", "2944053869"],
] as const;

/** Every song a visitor may be offered. */
export const SONGS: readonly Song[] = [
  DEFAULT_SONG,
  ...TRACKS.map(([title, page, id]) =>
    toSong({ title, url: `https://simonlowes.bandcamp.com/track/${page}`, kind: "track", id })
  ),
];

/** How many of them the homepage offers at a time. */
export const LINEUP_SIZE = 4;

export function findSong(slug: string | undefined): Song | undefined {
  return SONGS.find((song) => song.slug === slug);
}

/** Accessible name of the player bar (and of the embed) while it holds a song. */
export function playerLabel(song: Song): string {
  return `Bandcamp player: ${song.title} by ${BANDCAMP.artistName}`;
}

/** Bandcamp's two full-width embed sizes and their fixed heights in px. */
export const BANDCAMP_PLAYER_HEIGHTS = {
  /** Artwork thumbnail, title, play button and seek bar. Used on desktop. */
  large: 120,
  /** A single strip: play button, title and seek bar. Used on phones and small tablets. */
  small: 42,
} as const;

export type BandcampSize = keyof typeof BANDCAMP_PLAYER_HEIGHTS;

/**
 * Build the embed URL for a release at one of Bandcamp's full-width sizes.
 * bgcol/linkcol take hex without '#': the site's ground and cyan tokens.
 * transparent=true lets the glass bar show through the player.
 */
export function bandcampEmbedUrl(release: BandcampRelease, size: BandcampSize): string {
  const base = `https://bandcamp.com/EmbeddedPlayer/${release.kind}=${release.id}`;
  const colours = "bgcol=0a0a0f/linkcol=00d4ff/transparent=true";
  if (size === "large") {
    return `${base}/size=large/${colours}/tracklist=false/artwork=small/`;
  }
  return `${base}/size=small/${colours}/`;
}

/**
 * First-party relay of the same player (workers/bandcamp-proxy), used only
 * when the visitor's browser or network blocks Bandcamp's CDN. Empty string
 * disables it.
 */
export const BANDCAMP_PROXY_ORIGIN = "https://player.simonlowes.com";

/** The embed URL served through the relay instead of bandcamp.com. */
export function bandcampProxyEmbedUrl(release: BandcampRelease, size: BandcampSize): string {
  return bandcampEmbedUrl(release, size).replace("https://bandcamp.com", BANDCAMP_PROXY_ORIGIN);
}

/** Answers { ok: boolean } when the relay can reach a real player upstream. */
export function bandcampProxyHealthUrl(): string {
  return `${BANDCAMP_PROXY_ORIGIN}/health`;
}

/**
 * Maximum time to wait for a Bandcamp probe or relay /health response before
 * falling back, so silent packet-dropping firewalls or Pi-hole rules cannot
 * stall playback for OS TCP timeouts (60-120s).
 */
export const PROBE_TIMEOUT_MS = 4000;

/**
 * Issue a fetch request bounded by a timeout, preferring AbortSignal.timeout()
 * with a safe AbortController fallback for older runtimes.
 */
export function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = PROBE_TIMEOUT_MS,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }
  if (typeof AbortController === "undefined") {
    return fetchFn(url, init);
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  return fetchFn(url, { ...init, signal: controller.signal }).finally(() => {
    globalThis.clearTimeout(timer);
  });
}
