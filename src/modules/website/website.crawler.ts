import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isPublicAddress } from "../ai/llm/safe-http.js";

/**
 * Website inspection engine: a bounded, same-origin crawl that checks links,
 * redirects, metadata, images and analytics presence. It is strictly
 * read-only (GET/HEAD only, never mutates a website) and SSRF-safe: every
 * hop resolves DNS, validates the address is public, and pins the socket to
 * that validated IP (a redirect to 169.254.169.254 or localhost is refused).
 */

export const CRAWL_LIMITS = {
  maxPages: 30,
  maxExternalLinks: 120,
  deadlineMs: 90_000,
  perRequestTimeoutMs: 8_000,
  maxBodyBytes: 1_500_000,
  concurrency: 3,
} as const;

/* ------------------------------------------------------------------ */
/* URL normalization (pure)                                            */
/* ------------------------------------------------------------------ */

export function normalizeCrawlUrl(raw: string, base?: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    url.username = "";
    url.password = "";
    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) url.port = "";
    // Collapse duplicate slashes in the path but keep the root "/".
    url.pathname = url.pathname.replace(/\/{2,}/g, "/");
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
    return url.toString();
  } catch {
    return null;
  }
}

/** Base path robots rules apply to: the site root of the start URL's origin + path directory. */
export function originOf(startUrl: string): string {
  const url = new URL(startUrl);
  return url.origin;
}

/* ------------------------------------------------------------------ */
/* robots.txt (pure parsing; conservative prefix rules)                */
/* ------------------------------------------------------------------ */

export interface RobotsRules { disallow: string[]; allow: string[]; crawlDelayMs: number }

export function parseRobots(txt: string): RobotsRules {
  const rules: RobotsRules = { disallow: [], allow: [], crawlDelayMs: 0 };
  let applies = false;
  let matchedGroup = false;
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(":");
    const key = (rawKey ?? "").trim().toLowerCase();
    const value = rest.join(":").trim();
    if (key === "user-agent") {
      if (applies && matchedGroup) { /* already matched a group; later groups don't apply */ }
      applies = value === "*";
      if (applies) matchedGroup = true;
      continue;
    }
    if (!applies) continue;
    if (key === "disallow" && value) rules.disallow.push(value);
    if (key === "allow" && value) rules.allow.push(value);
    if (key === "crawl-delay") { const n = Number(value); if (Number.isFinite(n) && n > 0) rules.crawlDelayMs = Math.min(n * 1000, 10_000); }
  }
  return rules;
}

export function robotsAllows(pathname: string, rules: RobotsRules): boolean {
  // Longest-match wins; Allow beats Disallow on ties (common convention).
  let bestDisallow = -1;
  let bestAllow = -1;
  for (const prefix of rules.disallow) if (prefix !== "" && pathname.startsWith(prefix)) bestDisallow = Math.max(bestDisallow, prefix.length);
  for (const prefix of rules.allow) if (prefix !== "" && pathname.startsWith(prefix)) bestAllow = Math.max(bestAllow, prefix.length);
  if (bestDisallow === -1) return true;
  return bestAllow >= bestDisallow;
}

/* ------------------------------------------------------------------ */
/* SSRF-safe GET (pinned DNS, manual redirects, size/time bounds)      */
/* ------------------------------------------------------------------ */

export interface SafeResponse {
  finalUrl: string;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  redirectChain: string[];
}

export class UnsafeDestinationError extends Error {
  constructor(message: string) { super(message); this.name = "UnsafeDestinationError"; }
}

async function resolvePublic(hostname: string): Promise<{ address: string; family: number }> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new UnsafeDestinationError("Destination is a private or reserved address");
    return { address: host, family: isIP(host) };
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length) throw new Error("Hostname did not resolve");
  // Every answer must be public: a split-horizon answer must not sneak a private IP in.
  for (const entry of addresses) if (!isPublicAddress(entry.address)) throw new UnsafeDestinationError("Destination resolves to a private or reserved address");
  return addresses[0]!;
}

function requestOnce(url: URL, timeoutMs: number, readingBody: boolean): Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }> {
  return resolvePublic(url.hostname).then((destination) => new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, {
      method: "GET",
      agent: false,
      family: destination.family,
      ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: destination.address, family: destination.family }]);
        else callback(null, destination.address, destination.family);
      },
      headers: { "user-agent": "NEXUS-AI-WebsiteInspector/1.0 (+read-only inspection)", accept: "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1" },
    }, (response) => {
      const status = response.statusCode ?? 0;
      if (!readingBody) { response.destroy(); resolve({ status, headers: response.headers, body: "" }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > CRAWL_LIMITS.maxBodyBytes) { response.destroy(); resolve({ status, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }); return; }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ status, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", () => reject(new Error("Response could not be read")));
    });
    req.on("error", (error) => reject(error));
    req.end();
  }));
}

/** GET with up to 5 manually validated redirect hops; loop detection; body optional. */
export async function safeGet(rawUrl: string, options: { timeoutMs?: number; readBody?: boolean } = {}): Promise<SafeResponse> {
  const timeoutMs = options.timeoutMs ?? CRAWL_LIMITS.perRequestTimeoutMs;
  const readBody = options.readBody ?? false;
  let current = new URL(rawUrl);
  const chain: string[] = [];
  for (let hop = 0; hop <= 5; hop++) {
    if (chain.includes(current.toString())) throw new Error("Redirect loop detected");
    chain.push(current.toString());
    const res = await requestOnce(current, timeoutMs, readBody && hop === 0 ? true : readBody);
    if (res.status >= 300 && res.status < 400 && typeof res.headers.location === "string" && res.headers.location) {
      const next = normalizeCrawlUrl(res.headers.location, current.toString());
      if (!next) throw new Error("Redirect to an unsupported or invalid URL");
      current = new URL(next);
      continue;
    }
    return { finalUrl: current.toString(), status: res.status, headers: res.headers, body: res.body, redirectChain: chain.length > 1 ? chain : [] };
  }
  throw new Error("Too many redirects");
}

/* ------------------------------------------------------------------ */
/* Classification (pure)                                              */
/* ------------------------------------------------------------------ */

export type LinkClassification = "ok" | "confirmed_broken" | "redirected" | "temporarily_unavailable" | "access_restricted" | "inconclusive";

export function classifyStatus(status: number, hadRedirects: boolean): LinkClassification {
  if (status >= 200 && status < 300) return hadRedirects ? "redirected" : "ok";
  if (status === 404 || status === 410) return "confirmed_broken";
  if (status === 401 || status === 403) return "access_restricted";
  if (status === 408 || status === 425 || status === 429 || status >= 500) return "temporarily_unavailable";
  if (status >= 300 && status < 400) return "redirected";
  return "inconclusive";
}

/* ------------------------------------------------------------------ */
/* HTML extraction (pure, dependency-free, bounded)                    */
/* ------------------------------------------------------------------ */

export interface ExtractedPage {
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  internalLinks: string[];
  externalLinks: string[];
  images: string[];
  hasAnalytics: boolean;
  hasTagManager: boolean;
}

const ANALYTICS_MARKERS = [/gtag\s*\(/, /googletagmanager\.com\/gtag\/js/i, /google-analytics\.com\/analytics\.js/i, /googletagmanager\.com\/gtm\.js/i, /dataLayer\s*=/, /fbq\s*\(/, /connect\.facebook\.net\/.*fbevents/i];

export function extractHtml(html: string, pageUrl: string): ExtractedPage {
  const slice = html.slice(0, CRAWL_LIMITS.maxBodyBytes);
  const attr = (tag: string, name: string): string | null => {
    const re = new RegExp(`<${tag}[^>]*\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
    const m = re.exec(slice);
    return (m?.[2] ?? m?.[3] ?? m?.[4] ?? null)?.trim() || null;
  };
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(slice);
  const canonicalMatch = /<link[^>]*\brel\s*=\s*["']?canonical["']?[^>]*>/i.exec(slice);
  const canonicalHref = canonicalMatch ? /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(canonicalMatch[0]) : null;
  const internal: string[] = [];
  const external: string[] = [];
  const origin = originOf(pageUrl);
  for (const m of slice.matchAll(/<a\b[^>]*\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const href = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (!href || href.startsWith("#") || /^(mailto|tel|javascript|whatsapp|data):/i.test(href)) continue;
    const normalized = normalizeCrawlUrl(href, pageUrl);
    if (!normalized) continue;
    if (originOf(normalized) === origin) { if (!internal.includes(normalized)) internal.push(normalized); }
    else if (!external.includes(normalized)) external.push(normalized);
  }
  const images: string[] = [];
  for (const m of slice.matchAll(/<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const src = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    const normalized = src ? normalizeCrawlUrl(src, pageUrl) : null;
    if (normalized && !images.includes(normalized)) images.push(normalized);
  }
  return {
    title: titleMatch?.[1]?.replace(/\s+/g, " ").trim().slice(0, 300) || null,
    metaDescription: attr("meta[^>]*name=\"?description", "content") ?? (/<meta[^>]*name\s*=\s*["']?description["']?[^>]*content\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(slice)?.[2] ?? null),
    canonical: canonicalHref ? ((canonicalHref[2] ?? canonicalHref[3] ?? canonicalHref[4] ?? "").trim() || null) : null,
    internalLinks: internal.slice(0, 200),
    externalLinks: external.slice(0, 100),
    images: images.slice(0, 100),
    hasAnalytics: ANALYTICS_MARKERS.some((re) => re.test(slice)),
    hasTagManager: /googletagmanager\.com\/gtm\.js/i.test(slice),
  };
}

/** Check a URL without crawling it: classification + redirect chain. */
export async function checkLink(url: string, opts: { readBody?: boolean } = {}): Promise<{ url: string; classification: LinkClassification; status: number | null; redirectChain: string[]; error?: string }> {
  try {
    const res = await safeGet(url, { readBody: opts.readBody ?? false });
    return { url, classification: classifyStatus(res.status, res.redirectChain.length > 0), status: res.status, redirectChain: res.redirectChain };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    const classification: LinkClassification = error instanceof UnsafeDestinationError ? "inconclusive" : /loop|Too many redirects/i.test(message) ? "confirmed_broken" : "temporarily_unavailable";
    return { url, classification, status: null, redirectChain: [], error: message.slice(0, 200) };
  }
}
