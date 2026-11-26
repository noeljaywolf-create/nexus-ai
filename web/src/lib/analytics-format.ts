export function formatAnalyticsDimension(name: string, value: unknown): string {
  if (value == null || value === '') return '—';
  const text = String(value);
  return name === 'date' && /^\d{8}$/.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}` : text;
}

export function formatAnalyticsMetric(value: unknown, percent = false): string {
  if (value == null || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return percent ? `${Math.round(n * 1000) / 10}%` : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}
