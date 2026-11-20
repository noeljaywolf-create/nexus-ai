import { z } from 'zod';

export const marketingProvider = z.enum(['ga4', 'google_ads', 'meta_ads']);
export type MarketingProvider = z.infer<typeof marketingProvider>;
const digits = z.string().trim().regex(/^\d{1,30}$/, 'Use the numeric ID, not an account name or URL');
const optionalDigits = digits.optional();
const customerId = z.string().trim().transform(s => s.replace(/-/g, '')).pipe(z.string().regex(/^\d{10}$/, 'Use a 10-digit Google Ads customer ID'));
const mapping = z.object({sourceEvent:z.enum(['lead_created','qualified','purchase']), destination:z.string().trim().min(1).max(100)}).strict();
const common = {mappings:z.array(mapping).max(3).default([]).refine(a => new Set(a.map(m => m.sourceEvent)).size === a.length, 'Map each source event only once')};
export const ga4Config = z.object({
  ...common, propertyId:digits, measurementId:z.string().trim().toUpperCase().regex(/^G-[A-Z0-9]+$/, 'Use the GA4 web stream measurement ID (G-...)'),
  clientId:z.string().trim().max(300).optional(),
}).strict();
export const googleAdsConfig = z.object({
  ...common, customerId, loginCustomerId:customerId.optional(), conversionCustomerId:customerId.optional(),
  clientId:z.string().trim().max(300).optional(), apiVersion:z.string().regex(/^v\d{1,3}$/).default('v26'),
  conversionId:z.string().trim().regex(/^AW-\d+$/, 'Use AW-... from the Google tag').optional(),
  conversionLabel:z.string().trim().regex(/^[A-Za-z0-9_-]{1,200}$/).optional(),
}).strict();
export const metaAdsConfig = z.object({
  ...common, adAccountId:z.string().trim().transform(s => s.replace(/^act_/, '')).pipe(digits),
  businessId:optionalDigits, datasetId:optionalDigits,
}).strict();

export const secretNames = {
  ga4:['accessToken','apiSecret','clientSecret','refreshToken'],
  google_ads:['developerToken','clientSecret','refreshToken'],
  meta_ads:['accessToken','conversionsToken'],
} as const;
const secretName = z.enum(['accessToken','apiSecret','developerToken','clientSecret','refreshToken','conversionsToken']);
export const marketingSaveSchema = z.object({
  config:z.record(z.string(),z.unknown()),
  secrets:z.partialRecord(secretName,z.string().trim().min(1).max(10000)).optional(),
  clearSecrets:z.array(secretName).max(6).default([]),
}).strict();

export function parseMarketingConfig(provider:MarketingProvider, input:unknown) {
  const config = provider === 'ga4' ? ga4Config.parse(input) : provider === 'google_ads' ? googleAdsConfig.parse(input) : metaAdsConfig.parse(input);
  for (const m of config.mappings) {
    if (provider === 'ga4' && (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(m.destination) || /^(ga_|google_|firebase_)/i.test(m.destination))) throw new Error('GA4 event names must start with a letter, contain at most 40 letters/digits/underscores, and not use reserved prefixes');
    if (provider === 'google_ads' && !/^\d{1,30}$/.test(m.destination)) throw new Error('Google Ads mappings need the numeric conversion action ID, not AW-... or its label');
    if (provider === 'meta_ads' && !['Lead','Purchase','Contact','CompleteRegistration','SubmitApplication'].includes(m.destination)) throw new Error('Choose a supported Meta standard event: Lead, Purchase, Contact, CompleteRegistration, SubmitApplication');
  }
  return config;
}

export const conversionPreviewSchema = z.object({
  sourceEvent:z.enum(['lead_created','qualified','purchase']),
  eventId:z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/,'Use an opaque event ID, not an email address or phone number'),
  occurredAt:z.iso.datetime({offset:true}), consentGranted:z.boolean(),
  value:z.number().finite().nonnegative().max(1e12).optional(),
  currency:z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
}).strict();
