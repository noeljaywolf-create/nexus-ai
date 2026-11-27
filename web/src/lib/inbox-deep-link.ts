/** Accept only opaque conversation IDs; authorization remains an API responsibility. */
export function conversationIdFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get('conversationId');
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}
