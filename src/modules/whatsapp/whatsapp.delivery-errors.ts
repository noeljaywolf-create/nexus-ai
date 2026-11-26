/** Only return fixed, safe hints; provider error bodies can contain private data. */
export function whatsappDeliveryFailure(errors: unknown): {code: number; message: string} | null {
  if (!Array.isArray(errors)) return null;
  const code = errors.map(e => e && typeof e === 'object' ? Number(e.code) : NaN).find(Number.isSafeInteger);
  if (code === undefined) return null;
  const hints: Record<number, string> = {
    401: 'Meta rejected authorization. Update the WhatsApp access token in Settings and verify the connection again.',
    131031: 'Meta has locked this WhatsApp Business Account (error 131031). Retrying in NEXUS will not unlock it. Check Meta Business Support Home / Account Quality, complete any requested business verification, and resolve policy/payment/restriction issues in Meta. After Meta unlocks the account, verify the WhatsApp connection in NEXUS again before sending.',
    131030: 'Recipient is not in the Meta test-number allowed recipient list. Add and verify the recipient in Meta API Setup.',
    131026: 'Meta could not deliver the message. Check that the recipient can receive WhatsApp messages and review the send in Meta.',
    131047: 'The customer service window is closed. Use an approved template or wait for a new customer message.',
    190: 'Meta rejected or expired the access token. Update the token and verify the account again.',
  };
  return {code, message:hints[code] ?? 'Meta reported a delivery failure. Check this error code in Meta before retrying.'};
}

export function whatsappSendFailure(error: unknown): {code:number; message:string} | null {
  if (typeof error !== 'string') return null;
  const http = /^WhatsApp send returned HTTP (\d{3})$/.exec(error);
  return http ? whatsappDeliveryFailure([{code:Number(http[1])}]) : null;
}
