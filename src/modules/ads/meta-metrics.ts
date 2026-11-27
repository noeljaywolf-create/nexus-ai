/** Meta Insights actions include clicks/views/engagement; they are not all conversions. */
export function summarizeMetaActions(value: unknown): { leads: number; purchases: number; conversions: number } {
  const actions = Array.isArray(value) ? value : [];
  const count = (type: string): number => {
    const raw = actions.find(a => a && typeof a === "object" && a.action_type === type)?.value;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const leads = count("lead");
  const purchases = count("purchase");
  return { leads, purchases, conversions: leads + purchases };
}
