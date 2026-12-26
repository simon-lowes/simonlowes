import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Address of the global stylesheet, with a fingerprint of its contents. Cloudflare and
 * browsers keep /css/style.css for four hours, so without the fingerprint a new page is
 * shown with the old styles after every deploy that changes them. Build time only.
 */
export function stylesheetHref(): string {
  const css = readFileSync(join(process.cwd(), "public/css/style.css"));
  return `/css/style.css?v=${createHash("sha256").update(css).digest("hex").slice(0, 10)}`;
}
