import { pool, withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import {
  CRAWL_LIMITS, checkLink, classifyStatus, extractHtml, normalizeCrawlUrl, originOf, parseRobots, robotsAllows, safeGet, UnsafeDestinationError,
  type LinkClassification, type RobotsRules,
} from "./website.crawler.js";

/**
 * Website inspection lifecycle: queued → running → completed/cancelled/failed.
 * The worker claims queued inspections via the controlled SECURITY DEFINER
 * function `website_inspection_claim()` (RLS otherwise hides them), persists
 * progress, checks cancellation, and keeps history. Nothing here modifies the
 * inspected website.
 */

export interface InspectionIssue { code: string; severity: "critical" | "warning" | "info"; message: string }

const MAX_QUEUE_PER_ORG = 3;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function mapInspection(r: Record<string, unknown>) {
  return {
    id: r.id as string, startUrl: r.start_url as string, origin: r.origin as string, status: r.status as string,
    pagesCrawled: Number(r.pages_crawled ?? 0), linksChecked: Number(r.links_checked ?? 0),
    summary: r.summary ?? {}, error: r.error ?? null,
    startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null, createdAt: r.created_at ?? null,
  };
}

export async function requestWebsiteInspection(organizationId: string, userId: string | null, input: { url: string }) {
  const normalized = normalizeCrawlUrl(input.url);
  if (!normalized) throw badRequest("Enter a valid http(s) website URL");
  const parsed = new URL(normalized);
  if (parsed.username || parsed.password) throw badRequest("URLs with embedded credentials are not allowed");
  return withTenantTransaction(organizationId, userId, async (client) => {
    const active = await client.query(
      `SELECT count(*)::int AS n FROM website_inspections WHERE organization_id=$1 AND status IN ('queued','running')`,
      [organizationId],
    );
    if (Number(active.rows[0]?.n ?? 0) >= MAX_QUEUE_PER_ORG) throw badRequest("Too many inspections in progress for this workspace; wait for one to finish or cancel it.");
    const { rows } = await client.query(
      `INSERT INTO website_inspections (organization_id, requested_by_user_id, start_url, origin) VALUES ($1,$2,$3,$4) RETURNING *`,
      [organizationId, userId, normalized, originOf(normalized)],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "website.inspection_requested", resourceType: "website_inspection", resourceId: rows[0].id as string, metadata: { origin: originOf(normalized) } }, client);
    return mapInspection(rows[0]);
  });
}

export async function listWebsiteInspections(organizationId: string, userId: string | null, limit = 20) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM website_inspections WHERE organization_id=$1 ORDER BY created_at DESC LIMIT $2`, [organizationId, Math.min(Math.max(limit, 1), 50)]);
    return { inspections: rows.map(mapInspection) };
  });
}

export async function getWebsiteInspection(organizationId: string, userId: string | null, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM website_inspections WHERE id=$1`, [id]);
    if (!rows[0]) throw notFound("Inspection not found");
    const pages = await client.query(`SELECT url, classification, status_code, redirect_chain, title, meta_description, canonical, has_analytics, issues FROM website_inspection_pages WHERE inspection_id=$1 ORDER BY checked_at LIMIT 500`, [id]);
    return { inspection: mapInspection(rows[0]), pages: pages.rows.map((p) => ({
      url: p.url as string, classification: p.classification as string, statusCode: p.status_code as number | null,
      redirectChain: p.redirect_chain ?? [], title: p.title ?? null, metaDescription: p.meta_description ?? null,
      canonical: p.canonical ?? null, hasAnalytics: p.has_analytics ?? null, issues: p.issues ?? [],
    })) };
  });
}

export async function cancelWebsiteInspection(organizationId: string, userId: string, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `UPDATE website_inspections SET status='cancelled', finished_at=now(), updated_at=now()
       WHERE id=$1 AND status IN ('queued','running') RETURNING *`, [id],
    );
    if (!rows[0]) {
      const exists = await client.query(`SELECT status FROM website_inspections WHERE id=$1`, [id]);
      if (!exists.rows[0]) throw notFound("Inspection not found");
      throw badRequest(`Inspection is already ${exists.rows[0].status as string}`);
    }
    await recordAudit({ organizationId, actorUserId: userId, action: "website.inspection_cancelled", resourceType: "website_inspection", resourceId: id }, client);
    return mapInspection(rows[0]);
  });
}

/** Claim one queued inspection through the controlled definer function. */
export async function claimWebsiteInspection(): Promise<{ id: string; organizationId: string } | null> {
  const { rows } = await pool.query(`SELECT inspection_id, org_id FROM website_inspection_claim()`);
  return rows[0] ? { id: rows[0].inspection_id as string, organizationId: rows[0].org_id as string } : null;
}

async function persistPage(organizationId: string, inspectionId: string, page: { url: string; classification: LinkClassification; statusCode: number | null; redirectChain: string[]; title: string | null; metaDescription: string | null; canonical: string | null; hasAnalytics: boolean | null; issues: InspectionIssue[] }): Promise<void> {
  await withTenantTransaction(organizationId, null, async (client) => {
    await client.query(
      `INSERT INTO website_inspection_pages (organization_id, inspection_id, url, classification, status_code, redirect_chain, title, meta_description, canonical, has_analytics, issues)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb)
       ON CONFLICT (inspection_id, url) DO NOTHING`,
      [organizationId, inspectionId, page.url, page.classification, page.statusCode, JSON.stringify(page.redirectChain), page.title, page.metaDescription, page.canonical, page.hasAnalytics, JSON.stringify(page.issues)],
    );
    await client.query(`UPDATE website_inspections SET pages_crawled=pages_crawled+1, links_checked=links_checked+1, updated_at=now() WHERE id=$1`, [inspectionId]);
  });
}

/** Run a claimed inspection to completion (bounded, cancellable, progress persisted). */
export async function runWebsiteInspection(inspectionId: string, organizationId: string): Promise<void> {
  const startedAt = Date.now();
  const meta = await withTenantTransaction(organizationId, null, async (client) => (await client.query(`SELECT start_url, origin FROM website_inspections WHERE id=$1`, [inspectionId])).rows[0]);
  if (!meta) return;
  const origin = meta.origin as string;
  const startUrl = meta.start_url as string;

  const isCancelled = async () => withTenantTransaction(organizationId, null, async (client) =>
    ((await client.query(`SELECT status FROM website_inspections WHERE id=$1`, [inspectionId])).rows[0]?.status as string) === "cancelled");

  let robots: RobotsRules = { disallow: [], allow: [], crawlDelayMs: 0 };
  try {
    const robotsRes = await safeGet(new URL("/robots.txt", origin).toString(), { readBody: true });
    if (robotsRes.status >= 200 && robotsRes.status < 300) robots = parseRobots(robotsRes.body);
  } catch { /* absent robots.txt = allowed */ }
  const throttleMs = Math.min(robots.crawlDelayMs, 2_000);

  const visited = new Set<string>();
  const queue: string[] = [startUrl];
  const externalChecked = new Set<string>();
  const summary = { pages: 0, linksChecked: 0, broken: 0, redirected: 0, temporarilyUnavailable: 0, accessRestricted: 0, inconclusive: 0, missingTitle: 0, missingDescription: 0, brokenImages: 0, noAnalytics: 0, canonicalIssues: 0, sitemap: null as string | null, robotsTxt: null as string | null };
  let cancelled = false;

  while (queue.length && summary.pages < CRAWL_LIMITS.maxPages && Date.now() - startedAt < CRAWL_LIMITS.deadlineMs) {
    if (await isCancelled()) { cancelled = true; break; }
    const next = queue.shift()!;
    if (visited.has(next)) continue;
    visited.add(next);
    if (!robotsAllows(new URL(next).pathname, robots)) continue;
    if (throttleMs) await sleep(throttleMs);

    // One request per page: fetch with body, then classify.
    let classification: LinkClassification = "inconclusive";
    let statusCode: number | null = null;
    let redirectChain: string[] = [];
    let extracted: ReturnType<typeof extractHtml> | null = null;
    const issues: InspectionIssue[] = [];
    try {
      const res = await safeGet(next, { readBody: true });
      classification = classifyStatus(res.status, res.redirectChain.length > 0);
      statusCode = res.status;
      redirectChain = res.redirectChain;
      if (res.status >= 200 && res.status < 300 && /html/i.test(String(res.headers["content-type"] ?? ""))) {
        extracted = extractHtml(res.body, res.finalUrl);
        if (!extracted.title) { summary.missingTitle++; issues.push({ code: "missing_title", severity: "warning", message: "Page has no <title>." }); }
        if (!extracted.metaDescription) { summary.missingDescription++; issues.push({ code: "missing_meta_description", severity: "info", message: "Page has no meta description." }); }
        if (extracted.canonical && normalizeCrawlUrl(extracted.canonical, res.finalUrl) !== normalizeCrawlUrl(res.finalUrl)) { summary.canonicalIssues++; issues.push({ code: "canonical_mismatch", severity: "warning", message: `Canonical points elsewhere: ${extracted.canonical.slice(0, 200)}` }); }
        if (!extracted.hasAnalytics) { summary.noAnalytics++; issues.push({ code: "no_analytics", severity: "warning", message: "No GA4/GTM/Meta pixel marker found in the HTML (tracking may still load from a tag manager)." }); }
        for (const link of extracted.internalLinks) if (!visited.has(link) && queue.length < CRAWL_LIMITS.maxPages * 8) queue.push(link);
        for (const img of extracted.images.slice(0, 10)) {
          const imgResult = await checkLink(img);
          if (imgResult.classification === "confirmed_broken") { summary.brokenImages++; issues.push({ code: "broken_image", severity: "warning", message: `Broken image (${imgResult.status ?? "no status"}): ${img.slice(0, 200)}` }); }
        }
      }
    } catch (error) {
      classification = error instanceof UnsafeDestinationError ? "inconclusive" : "temporarily_unavailable";
      issues.push({ code: "crawl_error", severity: "info", message: (error instanceof Error ? error.message : "Could not read page").slice(0, 200) });
    }

    summary.pages++;
    if (classification === "confirmed_broken") { summary.broken++; issues.push({ code: "broken_link", severity: "critical", message: `Page or link is broken (${statusCode ?? "no status"}): ${next.slice(0, 200)}` }); }
    if (classification === "redirected") summary.redirected++;
    if (classification === "temporarily_unavailable") summary.temporarilyUnavailable++;
    if (classification === "access_restricted") summary.accessRestricted++;
    if (classification === "inconclusive") summary.inconclusive++;
    if (redirectChain.length > 1) issues.push({ code: "redirect_chain", severity: "info", message: `Redirect chain (${redirectChain.length} hops): ${redirectChain.map((u) => new URL(u).pathname).join(" → ").slice(0, 200)}` });

    await persistPage(organizationId, inspectionId, { url: next, classification, statusCode, redirectChain, title: extracted?.title ?? null, metaDescription: extracted?.metaDescription ?? null, canonical: extracted?.canonical ?? null, hasAnalytics: extracted?.hasAnalytics ?? null, issues });

    if (extracted) {
      for (const link of extracted.externalLinks) {
        if (summary.linksChecked >= CRAWL_LIMITS.maxExternalLinks + CRAWL_LIMITS.maxPages) break;
        if (externalChecked.has(link)) continue;
        externalChecked.add(link);
        const ext = await checkLink(link);
        summary.linksChecked++;
        if (ext.classification === "confirmed_broken") {
          summary.broken++;
          await persistPage(organizationId, inspectionId, { url: link, classification: ext.classification, statusCode: ext.status, redirectChain: [], title: null, metaDescription: null, canonical: null, hasAnalytics: null, issues: [{ code: "broken_external_link", severity: "critical", message: `External link is broken (${ext.status ?? "no status"})` }] });
        }
      }
    }
  }

  try { const sitemap = await safeGet(new URL("/sitemap.xml", origin).toString()); summary.sitemap = sitemap.status >= 200 && sitemap.status < 300 ? "ok" : `HTTP ${sitemap.status}`; } catch { summary.sitemap = "unreachable"; }
  summary.robotsTxt = robots.disallow.length || robots.allow.length ? "present" : "missing-or-empty";

  await withTenantTransaction(organizationId, null, async (client) => {
    const updated = await client.query(
      `UPDATE website_inspections SET status=$2, summary=$3::jsonb, finished_at=now(), updated_at=now()
       WHERE id=$1 AND status IN ('running','queued')`,
      [inspectionId, cancelled ? "cancelled" : "completed", JSON.stringify(summary)],
    );
    await recordAudit({ organizationId, actorUserId: null, action: cancelled ? "website.inspection_cancelled_during_run" : "website.inspection_completed", resourceType: "website_inspection", resourceId: inspectionId, metadata: { pages: summary.pages, linksChecked: summary.linksChecked, broken: summary.broken, applied: Boolean(updated.rows[0]) } }, client);
  });
}

/** Drain queued inspections (called by the worker loop). */
export async function drainWebsiteInspections(max = 1): Promise<number> {
  let done = 0;
  while (done < max) {
    const claimed = await claimWebsiteInspection();
    if (!claimed) break;
    try { await runWebsiteInspection(claimed.id, claimed.organizationId); }
    catch (error) {
      await withTenantTransaction(claimed.organizationId, null, async (client) => {
        await client.query(`UPDATE website_inspections SET status='failed', error=$2, finished_at=now(), updated_at=now() WHERE id=$1 AND status='running'`, [claimed.id, (error instanceof Error ? error.message : "Inspection failed").slice(0, 300)]);
      }).catch(() => undefined);
    }
    done++;
  }
  return done;
}
