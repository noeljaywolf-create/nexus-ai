export type Advisory = { type: string; priority: string; message: string; why: string; impact: string; suggestedActions: string[] };

/** Conservative, source-labeled advice: no synthetic ROI or causal claims. */
export function metaAdvisory(report: {
  reportingAvailable?: boolean;
  reports?: { overview?: { spend?: number; clicks?: number; leads?: number; purchases?: number; dateStart?: string; dateStop?: string } | null };
}): Advisory[] {
  const overview = report.reportingAvailable ? report.reports?.overview : null;
  if (!overview) return [];
  const spend = Number(overview.spend), clicks = Number(overview.clicks);
  const leads = Number(overview.leads), purchases = Number(overview.purchases);
  if (![spend, clicks, leads, purchases].every(Number.isFinite)) return [];
  const window = overview.dateStart && overview.dateStop ? `${overview.dateStart}–${overview.dateStop}` : "selected reporting period";
  if (spend > 0 && clicks >= 20 && leads === 0 && purchases === 0) return [{
    type: "meta_measurement", priority: "medium",
    message: `Meta Ads reported ${clicks} clicks and no reported leads or purchases during ${window}.`,
    why: `Source: Meta Ads account Insights. Spend was ${spend} in the account currency. A zero count may mean missing Pixel/CAPI measurement, delayed attribution, or low conversion; it does not prove the ads failed.`,
    impact: "Conversion measurement or follow-up may need review; no budget action is recommended from this signal alone.",
    suggestedActions: ["Check Events Manager event delivery, consent, and deduplication", "Compare CRM leads and orders for the same dates and attribution window", "Review landing-page and message follow-up before changing spend"],
  }];
  return [];
}
