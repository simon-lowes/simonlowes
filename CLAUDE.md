# Simon Lowes Website - CLAUDE.md

## Project Overview

Official website for Simon Lowes, an alternative rock musician, singer-songwriter, and guitarist.

**Live site:** https://simonlowes.com
**Repo:** https://github.com/simon-lowes/simonlowes

## Tech Stack

- **Framework:** Astro (static site generator)
- **Content:** Markdown / MDX posts in the repo, written with Claude (see "Blog posts" below); no CMS
- **3D Graphics:** Three.js (the live sky behind every page)
- **Animations:** GSAP
- **Unit Testing:** Vitest
- **E2E Testing:** Playwright
- **Accessibility Testing:** axe-core + vitest-axe
- **Linting:** ESLint + Stylelint
- **Formatting:** Prettier (with prettier-plugin-astro)
- **Pre-commit:** Husky + lint-staged
- **Hosting:** Dokploy on VPS (self-hosted, `<VPS_ORIGIN_IP>`)
- **Domain:** Cloudflare (DNS managed there)
- **Internal domain:** simonlowes.simonlowes.cloud

## Hosting & Deployment

- Self-hosted on Dokploy VPS (`<VPS_ORIGIN_IP>`)
- Domains: `simonlowes.com` and `www.simonlowes.com`
- DNS managed via Cloudflare (A record + CNAME, proxied)
- Email forwarding via SimpleLogin (MX records)
- AEO: `/public/llms.txt` for AI crawlers, OpenAI domain verification in place

## Site Features

- Live photographic sky: the Lagoon Nebula, built from a Hubble image and moving in real time (see "The sky" below), credited in the footer of every page
- Four songs on the homepage, drawn at random on every visit
- Glass-morphism UI design with cyan accent (#00d4ff)
- Bandcamp player in the top glass bar (see "Bandcamp Player" below)
- Blog using Astro content collections
- Mobile responsive with reduced motion support
- Social links: Spotify, Apple Music, YouTube Music, Bandcamp, YouTube, Instagram

## Music Platforms

Spotify, Apple Music, YouTube Music, Bandcamp, YouTube, Instagram (links in site footer and `/public/llms.txt`)

## Key Commands

```bash
# Development
npm run dev           # astro dev (drafts are visible here)
npm run build         # astro build
npm run preview       # Preview production build

# Testing
npm test              # Run unit tests (vitest run)
npm run test:watch    # Run unit tests in watch mode
npm run test:coverage # Run unit tests with coverage
npm run test:e2e      # Run Playwright E2E tests
npm run test:e2e:ui   # Run E2E tests with Playwright UI

# Linting & Formatting
npm run lint          # ESLint check
npm run lint:fix      # ESLint auto-fix
npm run lint:css      # Stylelint CSS check
npm run lint:css:fix  # Stylelint auto-fix
npm run format        # Prettier format all files
npm run format:check  # Prettier check (no write)
```

## Pre-commit Pipeline

Husky runs `lint-staged` on every commit. lint-staged config (from package.json):

- `*.{js,ts,astro}` -- ESLint fix + Prettier
- `*.css` -- Stylelint fix + Prettier
- `*.{md,json}` -- Prettier

## GitHub Repository Configuration

**Branch protection on `main`** (configured Jan 2026):

- Required status checks: Lint & Format, Unit Tests, Build, E2E Tests
- Strict mode: branches must be up-to-date before merging
- No required PR reviews (solo project - automated checks are the safety net)

**Dependabot auto-merge**: Enabled. Patch and minor version PRs auto-approve and auto-merge after CI passes. Major version bumps still require manual review. There is no AI review step (see "Claude GitHub Actions" below).

**Security rationale**: CI runs full test suite including Lighthouse audits. Automated checks gate all merges.

## Directory Structure

```
src/
  components/       # Astro components (SpaceBackground, SkyCredit, MotionPermissionPrompt, BandcampPlayer, SongLineup, SocialLinks, Favicons)
  components/post/  # Building blocks for designed MDX posts (Lead, Callout, Reveal, Figure, Track, Embed)
  data/             # Site data (bandcamp.ts: the songs and the relay; tracks.ts: self-hosted files)
  lib/              # song-picker.ts: the events between the homepage song list and the player
  content/          # Content collections (blog posts in Markdown or MDX)
  content.config.ts # Content collection schemas
  layouts/          # Page layouts (BlogLayout)
  pages/            # Route pages (index, blog, 404)
  scripts/          # Client-side TypeScript (main, parallax, quality, utils)
  scripts/sky/      # The live sky (sky: lifecycle, nebula: renderer, shaders, motion, layout, stars, clock)
tests/
  *.test.js         # Unit tests (a11y, animation, bandcamp, bandcamp-proxy, dom, icons, quality, sky, tracks, utils)
  e2e/              # Playwright E2E tests (bandcamp-player, blog, homepage, sky, visual)
public/
  css/              # Global stylesheet (style.css: layout and the colour tokens, see below)
  icons/            # Platform icons
  images/           # Site images
  sky/              # Pictures the sky is made from, and its still frames
  llms.txt          # AEO file for AI crawlers
```

## Colour tokens

`public/css/style.css` is the one source of truth for colour. Its `:root` defines the cosmic palette and every component's `<style>` uses those tokens, never literals: `--color-bg-primary` (#0a0a0f), `--color-bg-nebula`, `--color-text-primary` (#e0e0e0) with `-secondary` and `-muted` tints, `--color-accent` (#00d4ff, the site cyan), `--color-accent-light` (small accent text straight on the sky, where the cyan is too dark), `--color-magenta`, `--color-border`, `--color-interactive-bg` and `-hover`. Each base colour also has an `--color-*-rgb` channel triple (`--color-accent-rgb: 0 212 255`, plus `--color-surface-rgb` for the neutral glass-panel grey), so a tint or glow with its own alpha is written `rgb(var(--color-accent-rgb) / 20%)`. Adding a colour means adding a token here first.

The file keeps its name, and Cloudflare and browsers keep it for four hours, so pages link it through `stylesheetHref()` (`src/lib/stylesheet.ts`), which adds a fingerprint of its contents. Never link `/css/style.css` directly.

The earlier second token set (`src/styles/space-theme.css`, never loaded) and the unused `src/styles/glass-effects.css` utility classes were removed in October 2026. The same values are repeated as numbers where CSS cannot reach: the Bandcamp embed colours in `src/data/bandcamp.ts`, and the `theme-color` metas (#0a0a0f) in the layouts and homepage.

## Phones and tablets: the compact shell

Windows under 860px wide or 500px tall get the compact shell (December 2026, after Simon called the old mobile design awful); everything larger gets the desktop design. The media query `(width < 860px), (height < 500px)` is repeated where a comment at its block in `style.css` says; change them all together.

- **The page scrolls normally.** Only the player is fixed: a full-width bar along the bottom, `--bar-h` tall. Nothing else may float over the page: the footer is in the flow, and the cookie notice and tilt prompt stand in the page at the top (on the homepage they take open sky, so nothing moves).
- **No glass cards.** Type and hairlines on the sky, over `--scrim`, which travels with the text. `.cosmic-glass` is switched off for the whole shell in `style.css` (the build drops half of a component's own `backdrop-filter: none`).
- **The homepage is a poster on one screen**: open sky takes the spare height, then the name on one line across the width, the songs (2 x 2, four across on tablets), the latest post, the platform links and the credit. On its side it is two columns. `tests/e2e/homepage.spec.ts` checks that all of it shows at once on current phones with the browser's bars open.
- **`--gutter`** is the one side margin; on wider windows it lines everything up with Bandcamp's 700px strip.
- **Full-width bars are never quite solid** (`--color-bar`, 99%): Chromium skips what a solid strip hides of the sky's canvas, but at the opposite edge, and leaves a black band. `tests/e2e/sky.spec.ts` looks for it.
- Titles and text sizes vary: long blog titles are cut with an ellipsis, and much larger text must wrap, not run off the side (both tested).

## The desktop footer

No box (December 2026, after Simon said the old pill of icons sucked): the platform links carry their names, stand on the page's own left edge (`--page-w`) over a gradient scrim, and the sky credit sits opposite, or under them below 1120px. The cookie notice is one slim line above the links, so that it never covers the songs.

## Bandcamp Player

`src/components/BandcampPlayer.astro` is the site player: a fixed bar on the homepage and every blog page (at the top on desktop, along the bottom on the compact shell) holds Bandcamp's embedded player for one song from `src/data/bandcamp.ts` (how to find a release ID is in that file): the first of the visit's four until the visitor picks another. Computers, and touch screens at least 860px both ways, get the 120px size with artwork; phones and tablets the 42px strip whichever way up they are, so turning one never reloads a playing song. The same media query chooses in CSS and script. On desktop the bar is only as wide as Bandcamp's player, which stops at 700px. The bar is `transition:persist`ed so playback survives in-site navigation.

**The line-up.** `SONGS` is every song of Simon's own on Bandcamp: tracks only, never an album title (Slowburner is an album, not a song). `SongLineup.astro` draws `LINEUP_SIZE` (4) of them in the browser on every page load, never one that the previous load showed, and keeps them while the visitor moves around the site. Tests pin the draw by setting `window.songLineup` first.

**Picking a song.** `SONGS` in `src/data/bandcamp.ts` drives both the homepage strip (buttons, never links to Bandcamp) and the player. The strip and the bar talk only through `src/lib/song-picker.ts`: the strip requests a slug, the bar writes the song it holds to its own `data-song`, which survives view transitions, and the strip marks it with `aria-current`. Every load uses a fresh iframe, so the old song's audio and late messages go with it and Back does not step through picks; a counter that every pick, size switch, load and ready message moves on discards stale probes and relay checks. Bandcamp's embed has no autoplay and takes no commands, so a picked song loads ready to play. It always takes the bar, even from playing native audio, and if neither Bandcamp nor the relay can play it the facade links to that song rather than playing a different one. A new Bandcamp song must also go in the relay's allowlist (`ALLOWED_RELEASES` in `workers/bandcamp-proxy/wrangler.toml` and `DEFAULT_ALLOWED_RELEASES` in its `src/index.js`); a unit test fails if they differ.

Bandcamp's player is HTML from bandcamp.com whose script, styles, artwork and audio come from `*.bcbits.com`; content blockers, Pi-hole lists and strict browsers sometimes allow the first and block the second, which leaves an empty iframe that still fires `load`. So the bar proves the player before showing it, in this order:

1. **Bandcamp's own embed.** bandcamp.com and s4.bcbits.com are probed (HEAD, no-cors), and the facade is hidden only when the player posts its `playerinited` message (origin- and source-checked). t4.bcbits.com (the audio: with only that blocked, the player looks fine and stays silent) is probed only once the visitor reaches into the player, detected by focus moving into the iframe; if it is blocked the relay takes over. It is never probed on page load because every unsigned t4 URL answers 403, which browsers log as a console error on every visit and which tripped the visual uptime check. A slow embed is never lost: after a 10 s grace the next stage shows while the iframe keeps loading, and Bandcamp takes the bar back once ready if nothing is playing.
2. **The first-party relay** at `player.simonlowes.com` (`workers/bandcamp-proxy`, a Cloudflare Worker): the same player served through the site's own host, so a blocked CDN does not matter. Used only if its `/health` says Bandcamp is answering it with a real player (Bandcamp's bot protection can challenge the relay at any time). Deployed by `.github/workflows/deploy-bandcamp-proxy.yml` on merges that touch the worker, or by hand from the Actions tab; it needs the `CLOUDFLARE_API_TOKEN` repository secret (how to make it is in the worker's README, with the checks). Bandcamp's bot protection challenges every request from Cloudflare's own network, so the Worker fetches Bandcamp through the egress helper in `workers/bandcamp-proxy/egress` (a Node container on the Dokploy VPS, reached with a shared token; set-up in the README, `RELAY_EGRESS_URL` variable and `RELAY_EGRESS_TOKEN` secret in GitHub); without it `/health` reports `challenge` and the site uses the native fallback; `BANDCAMP_PROXY_ORIGIN` in `src/data/bandcamp.ts` names it, empty disables it.
3. **The native fallback** (page load only, when nobody has picked a song): a glass player streaming the self-hosted files in `src/data/tracks.ts` (currently the archived "Never There" excerpt, a placeholder: the released tracks are not self-hosted). With no tracks listed the facade stays, linking to Bandcamp.

The CSP reference in `public/_headers` allows the frame and the probes. The live site (checked September 2026) sends only `content-security-policy: frame-ancestors 'none'`, so nothing is restricted; if the full CSP is ever applied in Cloudflare or Traefik, keep `frame-src`, `connect-src` and `media-src` from that file, and add `https://player.simonlowes.com` to `frame-src` and `connect-src`.

## Site icons

`src/components/Favicons.astro` holds the icon links for all three document heads, and `astro.config.mjs` lists the installed app's icons. All of them are cropped from one portrait of Simon by `node scripts/make-icons.mjs <photo>` (December 2026; the earlier ones were a blurred thumbnail): a circle for tabs and search, full squares for iPhones and Android, which cut their own shapes. The photo itself is not in the repo. Browsers keep icons by address, so a new picture needs new file names, except for `/favicon.ico`.

## Typography

The site face is **Source Sans 3** (Adobe's open humanist sans, SIL OFL), self-hosted from `public/fonts/source-sans-3/` as two variable WOFF2 files (roman and italic, weight 200–900) split into latin and latin-ext subsets, so weights like 650 render exactly. `public/css/style.css` declares the `@font-face` rules, a metric-matched `"Source Sans 3 Fallback"` (Arial with `size-adjust`/`ascent-override`) so text does not shift when the font arrives, and the `--font-sans` token that `body`, `.prose`, the player bar, the cookie notice and the 404 page use. The three document heads (`src/pages/index.astro`, `src/pages/404.astro` and `src/layouts/BlogLayout.astro`) each preload only the roman latin file. There is no shared base layout: a head change goes in all three. The font was chosen in October 2026 over FreightSans Pro (declared since the original design but never loaded, which left most of the site in the browser's default serif) because it needs no Adobe subscription or third-party request. To change the face, replace the files, the `@font-face` rules and the preload together.

## Blog posts

There is no CMS. Posts are files in `src/content/blog/` (front matter schema in `src/content.config.ts`), written with Claude and shipped through a PR; the `/new-post` skill (`.claude/skills/new-post/SKILL.md`) holds the full recipe.

- **Plain posts** are `.md`. **Designed posts** are `.mdx` and compose the kit in `src/components/post/`: `Lead`, `Callout`, `Reveal` (scroll-in, reduced-motion aware), `Figure`, `Track` (self-hosted audio) and `Embed` (click-to-load YouTube or Bandcamp, nothing third-party fetched on page view). `src/content/blog/post-kit.mdx` is a permanent draft that exercises every component; drafts render in `npm run dev` only and are excluded from the build and the listing.
- **Images** go in `public/images/blog/<slug>/`, web-sized. Large audio and video stay on Cloudflare R2 (`media.simonlowes.com`) and are referenced by URL. The old `workers/media-api` upload worker (TinaCMS-authenticated, at `media-api.simonlowes.com`) was removed from the repo in October 2026; if it is still deployed, delete the `simonlowes-media-api` Worker in Cloudflare.

TinaCMS was removed in September 2026 (its build step broke every deploy since March). Sveltia CMS replaced it briefly the same month and was removed the same day, before its OAuth worker was ever deployed: a form editor cannot produce designed posts, and writing them here can. The `TINA_CLIENT_ID` and `TINA_TOKEN` variables in Dokploy and the GitHub secrets of the same names can be deleted.

## Deployment Build (Dokploy)

`Dockerfile` builds the site (`npm ci`, `astro build`) and serves it with nginx (`deploy/nginx.conf`). Wrong addresses get the designed 404 page with status 404; never send the homepage for them, or Cloudflare caches a page in place of a script. `scripts/check-container.sh <address>` checks a running copy, and the Container job in CI builds and checks one on every pull request, so an outdated Node version fails there and not on the server. Dependabot moves the Node and nginx versions along.

In Dokploy the app's builder is chosen under Settings > Build (older versions: General > Build Type): **Dockerfile**, with the path and context left empty, container port 80. To go back, choose Nixpacks with the publish directory `dist`, and leave "Single Page Application (SPA)" off.

`nixpacks.toml` is only for that older builder, used until December 2026; delete it once the Dockerfile builder has proved itself. It pins a nixpkgs archive because Nixpacks' own gives a Node too old for Astro ("is not supported by Astro" in the deploy log). An old pin left every deploy failing from 2 November to 13 December 2026 while CI stayed green.

## The sky

The background on every page is one live, photographic sky (December 2026; it replaced the procedural starfield, hero galaxy and encounters). `src/scripts/sky/` turns pictures made from one Hubble image, heic1808a "Lagoon Nebula", into moving gas; every star is generated. Nothing on screen is a photo being panned: the gas folds and streams, the sheets shift against each other, and dust hides the stars behind it.

- **Files.** `sky.ts` is the lifecycle (clock, pause, hidden tabs, reduced motion, size, quality, parallax, brightness per page); `nebula.ts` owns the GPU; `shaders.ts` is the GLSL; `motion.ts` (all movement), `layout.ts` (sizes, composition, which pictures to load) and `stars.ts` are plain arithmetic and unit-tested in `tests/sky.test.js`. `SKY_SPEED` in `motion.ts` is the everyday speed: 3, three times the first approved clip, chosen by Simon.
- **Passes.** Gas (half-float, scaled and capped per tier), then a sharp upscale with the stars added at screen resolution, then exposure and film curve.
- **Controls.** The homepage console talks through window events: `cosmos:toggle-pause`, `cosmos:shift`, `cosmos:request-state`, answered by `cosmos:state` (`formation`, `paused`, `available`). The buttons are disabled in the HTML and enabled once the sky is live. "Shift sky" eases the clock up and back over three seconds; more presses extend it but never exceed its peak, and a pause ends it. `cosmos:seek` (detail: seconds) jumps to a moment, for tests and the still frames. Reduced motion starts paused.
- **Pages.** `transition:persist` on `#sky` keeps one canvas for the whole visit. `<body data-sky="reading">` (blog, 404) eases the exposure down; the homepage has none. Upright windows under 860 px have their own composition (`poster` in `layout.ts`): the nebula high and bright, because the page brings its own scrim. Elsewhere, behind the homepage headline, the shader holds bright gas under a ceiling (`textArea`, `textLimit`, `textCeiling` in `layout.ts`). In narrow landscape windows (phones on their side, a zoomed laptop) the homepage text reaches further across, so `textOverreach` widens that area (`textHold`) and moves the nebula right; if the homepage's column widths change, fit it again. `#sky` is `100lvh` tall so that a phone's address bar slides over it instead of rescaling it. Text over the sky must keep WCAG AA against the 99th percentile of the brightness behind it, at any moment: measure again after changing the exposure, the pictures or `--color-glass-bg` (`tests/e2e/sky.spec.ts` checks the homepage text at seven sizes).
- **Quality tiers** (`src/scripts/quality.ts`): LOW / MEDIUM / HIGH / ULTRA set the gas scale and pixel caps, eddies, filaments and star count. The GPU-name match is only the starting guess; a frame-time probe drops a tier after two slow 60-frame windows in a row (and never climbs back to it) and climbs one after three with headroom. It leaves the longest tenth of each window out and starts afresh after a page change or a hidden tab, so a hitch costs nothing. Phones are capped at MEDIUM. Unknown desktops start at HIGH. A change of tier fades from the old picture to the new. A visitor can pin a tier with the `starfield-quality-preference` localStorage key.
- **Fallback.** `#sky[data-state]` is `loading`, `live` or `still`. Without WebGL2 or half-float buffers, after a failed download, or while the graphics context is lost, it is `still` and CSS shows `public/sky/still.webp` (on portrait windows `still-poster.webp` under 860 px and `still-phone.webp` above, on landscape ones under 860 px `still-phone-wide.webp`). They are WebP because a browser without AVIF needs them. A failed download is tried again after five seconds, when the network returns and at each page change; if only the large set fails the small one is used. If the script itself never arrives, a CSS animation shows the still after eight seconds. Redraw all four with `node scripts/bake-sky-still.mjs` after changing the look.
- **Pictures** (`public/sky/`): phones and small windows load the small set (`gas-2048`, `ridge-1024`, `veil-512`), HIGH and ULTRA in larger windows the large one. The names carry no hash, so give a changed picture a new name.
- **Credit.** ESA/Hubble's terms (https://esahubble.org/copyright/, CC BY 4.0) require the full credit, unaltered, visible, linked, on every page that shows the sky: `SkyCredit.astro`, inside the footer dock on all three page shells. It shows in full for ten seconds in which it can really be read, or until its × is pressed, then folds to a "Sky credit" button that brings it back (Simon's request). ESA/Hubble's terms say that the credit must not be hidden, so never remove that button, and never shorten or move the credit; without scripts it stays open. Every picture was made from heic1808a, whose whole credit is "NASA, ESA, STScI"; one from anywhere else needs its own credit there.

To eyeball a tier in a headless run, set the localStorage key before load and wait for `data-state="live"`; SwiftShader is classed LOW by name, so the override is needed.

## Notes

- Pushing to `main` triggers Dokploy auto-deploy
- Respects `prefers-reduced-motion` accessibility setting

## Claude GitHub Actions (removed September 2026)

This repo previously ran `anthropics/claude-code-action` as a `claude-review` job inside the Dependabot auto-merge workflow. It was removed because the job had failed on every PR since July 2026 (expired `CLAUDE_CODE_OAUTH_TOKEN`, plus upstream bugs) and nothing depended on it. Merges are gated by branch protection and the required status checks, not by an AI review. The `CLAUDE_CODE_OAUTH_TOKEN` repository secret can be deleted. To bring it back, see https://code.claude.com/docs/en/github-actions.
