/** Accept only opaque conversation IDs; authorization remains an API responsibility. */
export function conversationIdFromSearch(search: string): string | null {
  return recordIdFromSearch(search, "conversationId");
}

export function recordIdFromSearch(search: string, key: string): string | null {
  const value = new URLSearchParams(search).get(key);
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}
