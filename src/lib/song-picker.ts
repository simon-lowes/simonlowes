/**
 * The link between the homepage song list and the player bar.
 *
 * The two never touch each other's markup. A list asks for a song with
 * `requestSong()`; the player answers by writing the slug of the song it now
 * holds to `data-song` on its own element and announcing it with
 * `publishSong()`. The bar is `transition:persist`ed, so that attribute is
 * what survives in-site navigation, and a list that has just been swapped in
 * reads it with `currentSongSlug()`.
 */
export const PLAYER_ID = "bandcamp-player";
export const SONG_REQUEST = "player:song-request";
export const SONG_CHANGE = "player:song-change";

export interface SongEventDetail {
  slug: string;
}

/** A song drawn for this visit (src/components/SongLineup.astro). */
export interface LineupSong {
  slug: string;
  title: string;
  url: string;
}

declare global {
  // eslint-disable-next-line no-unused-vars -- set by SongLineup.astro before the page paints
  interface Window {
    songLineup?: LineupSong[];
    /** Puts the homepage's list and a player that has not started yet in step with it */
    showSongLineup?: () => void;
  }

  // eslint-disable-next-line no-unused-vars -- augments the DOM's own map
  interface DocumentEventMap {
    [SONG_REQUEST]: CustomEvent<SongEventDetail>;
    [SONG_CHANGE]: CustomEvent<SongEventDetail>;
  }
}

/**
 * Ask the player to hold a song. Synchronous, so a call made from a click
 * handler keeps the user gesture that lets self-hosted audio start.
 */
export function requestSong(slug: string): void {
  document.dispatchEvent(new CustomEvent(SONG_REQUEST, { detail: { slug } }));
}

/** Player only: record the song the bar now holds and tell the page. */
export function publishSong(player: HTMLElement, slug: string): void {
  if (player.dataset.song === slug) return;
  player.dataset.song = slug;
  document.dispatchEvent(new CustomEvent(SONG_CHANGE, { detail: { slug } }));
}

/** The song the bar holds now, or undefined when there is no bar. */
export function currentSongSlug(): string | undefined {
  return document.getElementById(PLAYER_ID)?.dataset.song;
}
