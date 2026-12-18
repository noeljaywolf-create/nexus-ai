/**
 * Website inspection engine regression tests (offline: no network, no DB).
 * Usage: npm run test:website
 *
 * Covers URL normalization/dedupe, robots.txt parsing and path rules,
 * response classification (broken vs temporarily unavailable vs restricted),
 * bounded HTML extraction, and SSRF refusal for private/reserved destinations
 * (the request must be rejected before any socket is opened).
 */
import assert from "node:assert/strict";
import { classifyStatus, extractHtml, normalizeCrawlUrl, parseRobots, robotsAllows, safeGet } from "../src/modules/website/website.crawler.js";

let passed = 0;
function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

// --- URL normalization ---
check(normalizeCrawlUrl("HTTPS://Example.com:443/a//b/#frag") === "https://example.com/a/b", "URLs normalize: lowercase host, default port dropped, fragment removed, duplicate slashes collapsed");
check(normalizeCrawlUrl("http://example.com") === "http://example.com/", "Root URL keeps its trailing slash");
check(normalizeCrawlUrl("/pricing", "https://example.com/shop") === "https://example.com/pricing", "Relative links resolve against the page URL");
check(normalizeCrawlUrl("javascript:alert(1)") === null, "Unsupported protocols (javascript:) are rejected");
check(normalizeCrawlUrl("file:///etc/passwd") === null, "Unsupported protocols (file:) are rejected");
check(normalizeCrawlUrl("https://user:pass@example.com/") === "https://example.com/", "Embedded credentials are stripped during normalization");

// --- robots.txt ---
const robots = parseRobots("User-agent: *\nDisallow: /admin\nAllow: /admin/public\nCrawl-delay: 2\n\nUser-agent: other\nDisallow: /\n");
check(robotsAllows("/pricing", robots), "robots allows unlisted paths");
check(!robotsAllows("/admin", robots), "robots blocks Disallow prefixes");
check(robotsAllows("/admin/public/page", robots), "longer Allow beats Disallow");
check(robots.crawlDelayMs === 2000, "Crawl-delay is parsed (and later capped)");
check(robotsAllows("/anything", parseRobots("")), "An empty robots.txt allows everything");

// --- classification ---
check(classifyStatus(200, false) === "ok", "200 without redirects is ok");
check(classifyStatus(200, true) === "redirected", "200 after redirects is classified redirected");
check(classifyStatus(404, false) === "confirmed_broken", "404 is confirmed broken");
check(classifyStatus(410, false) === "confirmed_broken", "410 is confirmed broken");
check(classifyStatus(403, false) === "access_restricted", "403 is access restricted, not broken");
check(classifyStatus(429, false) === "temporarily_unavailable", "429 is temporarily unavailable, not broken");
check(classifyStatus(503, false) === "temporarily_unavailable", "503 is temporarily unavailable, not broken");
check(classifyStatus(400, false) === "inconclusive", "400 is inconclusive");

// --- HTML extraction (bounded, dependency-free) ---
const html = `<html><head><title> Acme  Home </title><meta name="description" content="Best widgets"><link rel="canonical" href="/home"><script src="https://www.googletagmanager.com/gtag/js?id=G-X"></script></head>
<body><a href="/pricing">Pricing</a><a href="https://other.example/page">Out</a><a href="#top">Top</a><a href="mailto:x@y.z">Mail</a><img src="/logo.png"><img src="/missing.png"></body></html>`;
const page = extractHtml(html, "https://acme.example/");
check(page.title === "Acme Home", "Title is extracted and whitespace-normalized");
check(page.metaDescription === "Best widgets", "Meta description is extracted");
check(page.canonical === "/home", "Canonical is extracted");
check(page.internalLinks.length === 1 && page.internalLinks[0] === "https://acme.example/pricing", "Internal links are absolutized and deduplicated (fragments/mailto skipped)");
check(page.externalLinks.length === 1 && page.externalLinks[0] === "https://other.example/page", "External links are discovered separately");
check(page.images.length === 2, "Image sources are collected");
check(page.hasAnalytics === true, "Analytics marker (gtag) is detected");
const noTracking = extractHtml("<html><head><title>x</title></head><body>plain</body></html>", "https://acme.example/");
check(noTracking.hasAnalytics === false, "Missing analytics is reported honestly");

// --- SSRF protection (no network: refused before connecting) ---
const refused = async (url: string) => safeGet(url).then(() => false, (e: Error) => /private or reserved/i.test(e.message));
check(await refused("http://127.0.0.1:3002/health"), "Loopback is refused (SSRF) before any request");
check(await refused("http://169.254.169.254/latest/meta-data/"), "Cloud metadata link-local address is refused");
check(await refused("http://10.0.0.5/"), "Private 10/8 range is refused");
check(await refused("http://[::1]/"), "IPv6 loopback is refused");

console.log(`\n${passed} passed, 0 failed`);
