// Visual uptime check. Plain-code checks first (status, console errors, failed
// requests, challenge page, hero image); Jev is only a backstop for visual breakage.
// Sites: scripts/uptime/sites.json, or UPTIME_SITES (JSON) to override.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { judge, decide } from "./jev.mjs";

const sites = JSON.parse(
  process.env.UPTIME_SITES || readFileSync(new URL("./sites.json", import.meta.url), "utf8")
);
const VIEWPORTS = [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];
mkdirSync("uptime-shots", { recursive: true });
// Console errors from these exact URLs are known and harmless. Bandcamp's audio
// host answers 403 to anything but a signed stream URL, and the player probes
// its root to learn whether the host is reachable at all (a 403 says it is).
const IGNORED_ERROR_URLS = new Set(["https://t4.bcbits.com/"]);

const browser = await chromium.launch();
const report = [];
for (const s of sites) {
  for (const vp of VIEWPORTS) {
    const problems = [];
    const page = await browser.newPage({ viewport: vp });
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const from = m.location()?.url ?? "";
      if (IGNORED_ERROR_URLS.has(from)) return;
      problems.push(`console: ${m.text().slice(0, 200)}${from ? ` (${from.slice(0, 150)})` : ""}`);
    });
    // A cancelled request (net::ERR_ABORTED) is not a fault: the Bandcamp player's
    // HEAD probes and its iframe size switch report as aborted while working fine.
    page.on("requestfailed", (r) => {
      const err = r.failure()?.errorText ?? "";
      if (err !== "net::ERR_ABORTED")
        problems.push(`request failed (${err}): ${r.url().slice(0, 150)}`);
    });
    try {
      // Read the document response before waiting for the network to settle: a
      // Cloudflare challenge page never goes idle, so waiting first only ever
      // reported a timeout and hid the cause.
      const resp = await page.goto(s.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      const title = await page.title();
      if (
        resp?.headers()["cf-mitigated"] === "challenge" ||
        /just a moment|attention required|access denied/i.test(title)
      ) {
        problems.push(
          `challenged by Cloudflare bot protection (HTTP ${resp?.status()}, "${title}"): ` +
            "the check could not see the page; this is not by itself an outage"
        );
        await page.close();
        report.push({ site: s.name, url: s.url, viewport: `${vp.width}x${vp.height}`, problems });
        continue;
      }
      if (!resp || resp.status() >= 400) problems.push(`HTTP ${resp?.status()}`);
      await page
        .waitForLoadState("networkidle", { timeout: 45_000 })
        .catch(() => problems.push("network did not go idle within 45 s"));
      const brokenImgs = await page.$$eval(
        "img",
        (els) => els.filter((i) => i.complete && i.naturalWidth === 0).length
      );
      if (brokenImgs) problems.push(`${brokenImgs} broken image(s)`);
      await page.addStyleTag({ content: "iframe{visibility:hidden!important}" });
      const shot = await page.screenshot({ path: `uptime-shots/${s.name}-${vp.width}.png` });
      problems.push(
        ...decide(
          await judge({ site: s.name, expected: s.expected, pngBase64: shot.toString("base64") })
        )
      );
    } catch (e) {
      problems.push(`load error: ${e.message.split("\n")[0]}`);
    }
    await page.close();
    if (problems.length)
      report.push({ site: s.name, url: s.url, viewport: `${vp.width}x${vp.height}`, problems });
  }
}
await browser.close();
writeFileSync("uptime-report.json", JSON.stringify(report, null, 2));
console.log(report.length ? JSON.stringify(report, null, 2) : "All sites OK");
