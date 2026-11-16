/** Canonical exact base URLs, never wildcard hosts or tenant-controlled queries. */
export function normalizeBaseUrl(value: string): string {
  const url = new URL(value);
  if (value.includes("?") || value.includes("#") || url.hostname.includes("*") || !["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !/^[a-zA-Z0-9/_-]*$/.test(url.pathname)) {
    throw new Error("Base URL must be HTTP(S), without credentials, query, fragment, or encoded path");
  }
  return url.toString().replace(/\/+$/, "");
}

export function parseBaseUrls(value: string): Set<string> {
  return new Set(value.split(",").map((part) => part.trim()).filter(Boolean).map(normalizeBaseUrl));
}
