type DraftMessage = {id: string; sender: string; status: string; body?: string | null; createdAt: string};

/** Messages are returned newest first. Never auto-load a draft for an older turn. */
export function currentAiDraft<T extends DraftMessage>(messages: T[]): T | null {
  const draft = messages.find(m => m.sender === 'ai' && m.status === 'draft' && m.body);
  if (!draft) return null;
  const draftedAt = new Date(draft.createdAt).getTime();
  if (!Number.isFinite(draftedAt)) return null;
  return messages.some(m => m.id !== draft.id && m.status !== 'draft' && new Date(m.createdAt).getTime() > draftedAt) ? null : draft;
}
