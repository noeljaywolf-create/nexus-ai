import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { adActionSchema, createAdAccountSchema, createAdPlanSchema } from "./ads.schemas.js";
import { createAdAccount, createAdPlan, getAdInsights, getAdsIntegrationStatus, listAdAccounts, listAdPlans, performAdAction, previewMetaAdPlan, syncAdsData } from "./ads.service.js";
import { metaAdSpecSchema } from "./meta-publisher.js";
import { getMetaPublishingControls, listMetaPublications, reconcileMetaPublication, requestPausedMetaPublication, setMetaPublishingControls } from "./meta-publication.service.js";
import { discoverGoogleAdAccounts, googleAdsPlatformReady, selectGoogleAdAccount } from './google-ads-discovery.service.js';
import { forbidden } from '../../errors.js';
import { marketingProvider, marketingSaveSchema, conversionPreviewSchema } from './marketing.schemas.js';
import { listMarketingConfigurations, saveMarketingConfiguration, verifyMarketingConfiguration, previewMarketingConversion } from './marketing.service.js';
import { buildGoogleAuthUrl, completeGoogleConnect, googleConnectAvailable, googleRedirectUri, safeReturnTo } from './google-oauth.service.js';
import { buildMetaAuthUrl, completeMetaConnect, metaConnectAvailable, metaRedirectUri, safeReturnTo as safeMetaReturnTo } from './meta-oauth.service.js';
import { getMetaAdsReport } from './meta-insights.service.js';
import { listMetaAdAccounts, selectMetaAdAccount } from './meta-discovery.service.js';
import { sendMetaCapiTestEvent } from './meta-capi.service.js';
import { listGa4Properties, selectGa4Property } from './google-discovery.service.js';
import { listSearchConsoleSites, selectSearchConsoleSite, getSearchConsoleReport } from './search-console.service.js';
import { env } from '../../config/env.js';

export async function adsRoutes(app: FastifyInstance): Promise<void> {
  // Public OAuth callback: browser redirect from Google (no API auth header). Security is the signed state.
  app.get('/ads/oauth/google/callback', async (request,reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(request.query ?? {});
    const frontend = (env.APP_PUBLIC_URL || 'http://localhost:3001').replace(/\/$/, '');
    const to = (path: string) => reply.redirect(`${frontend}${path}`);
     let provider: "ga4" | "search_console" | "google_ads" = "ga4";
     try { if (q.state) { const parsed = JSON.parse(Buffer.from(String(q.state).split(".")[0] || "", "base64url").toString("utf8")); if (parsed?.provider === "search_console" || parsed?.provider === "google_ads") provider = parsed.provider; } } catch {}
    if (q.error) return to(`/ads/configuration?provider=${provider}&google=error&reason=${encodeURIComponent('Google sign-in was cancelled or not completed.')}`);
    if (!q.code || !q.state) return to(`/ads/configuration?provider=${provider}&google=error&reason=${encodeURIComponent('Google sign-in could not be completed. Please try again.')}`);
    try {
      const redirectUri = googleRedirectUri(request.headers.host, request.protocol);
      const state = await completeGoogleConnect({ code: q.code, state: q.state, redirectUri });
      const back = safeReturnTo(state.returnTo, '/ads/configuration');
      const sep = back.includes('?') ? '&' : '?';
      return to(`${back}${sep}provider=${encodeURIComponent(state.provider)}&google=connected`);
    } catch (e: any) {
       const safe = typeof e?.message === 'string' && /^(Google did not grant the requested access|Google did not provide ongoing access|Google rejected NEXUS's app credentials|The Google callback URL does not match)/.test(e.message);
       const message = e?.code === '23514' && e?.constraint === 'marketing_integrations_provider_check'
         ? 'This connection needs a NEXUS database update. Ask your platform administrator to apply migration 0033 to the application database, then reconnect.'
         : safe ? e.message
         : 'Google sign-in could not be completed. Please try again.';
      return to(`/ads/configuration?provider=${provider}&google=error&reason=${encodeURIComponent(message)}`);
    }
  });

  // Public OAuth callback for Meta (signed state). Read-only connect for Meta Ads reporting.
  app.get('/ads/oauth/meta/callback', async (request, reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional(), error_reason: z.string().optional(), error_description: z.string().optional() }).parse(request.query ?? {});
    const frontend = (env.APP_PUBLIC_URL || 'http://localhost:3001').replace(/\/$/, '');
    const to = (path: string) => reply.redirect(`${frontend}${path}`);
    if (q.error) return to(`/ads/configuration?provider=meta_ads&meta=error&reason=${encodeURIComponent(q.error_description || 'Meta sign-in was cancelled or not completed.')}`);
    if (!q.code || !q.state) return to(`/ads/configuration?provider=meta_ads&meta=error&reason=${encodeURIComponent('Meta sign-in could not be completed. Please try again.')}`);
    try {
      const redirectUri = metaRedirectUri(request.headers.host, request.protocol);
      const state = await completeMetaConnect({ code: q.code, state: q.state, redirectUri });
      const back = safeMetaReturnTo(state.returnTo, '/ads/configuration');
      const sep = back.includes('?') ? '&' : '?';
       return to(`${back}${sep}provider=meta_ads&meta=${state.purpose === 'publish' ? 'publishing' : 'connected'}`);
     } catch (e: any) {
       const reason = typeof e?.message === 'string' && e.message.startsWith('Meta has not granted all required ad publishing')
         ? 'Meta did not grant ads_management and required Page permissions. Publishing authorization was not saved; review Meta app permissions and Page tasks.'
         : 'Meta sign-in could not be completed. Check the Meta app/callback settings and try again.';
       return to(`/ads/configuration?provider=meta_ads&meta=error&reason=${encodeURIComponent(reason)}`);
    }
  });

  await app.register(async (authed) => {
    authed.addHook("preHandler", requireAuth);
    authed.addHook("preHandler", requireOrgMembership);
    const admin = [requirePermission("integration:manage")];
    authed.get('/ads/configuration', {preHandler:admin}, async (request,reply) => {
      reply.header('Cache-Control','no-store');
      const result = await listMarketingConfigurations(request.orgId!,request.authUser!.id);
       return { ...result, googleConnectAvailable: googleConnectAvailable(), googleAdsPlatformReady:googleAdsPlatformReady(), metaConnectAvailable: metaConnectAvailable() };
    });
    authed.get('/ads/oauth/google/start', {preHandler:admin}, async (request,reply) => {
      if (!googleConnectAvailable()) throw forbidden('Google Connect is not set up on this server yet. A one-time platform setup is required.');
      const q = z.object({ provider: marketingProvider.default('ga4'), returnTo: z.string().optional() }).parse(request.query ?? {});
       if (q.provider !== 'ga4' && q.provider !== 'search_console' && q.provider !== 'google_ads') throw forbidden('Unsupported Google connection type.');
      const redirectUri = googleRedirectUri(request.headers.host, request.protocol);
      const { url } = buildGoogleAuthUrl({ orgId: request.orgId!, userId: request.authUser!.id, redirectUri, returnTo: safeReturnTo(q.returnTo), provider: q.provider });
      reply.header('Cache-Control','no-store');
      return { url };
    });
    authed.get('/ads/oauth/meta/start', {preHandler:admin}, async (request,reply) => {
      if (!metaConnectAvailable()) throw forbidden('Meta Connect is not set up on this server yet. A one-time platform setup is required.');
      const q = z.object({ returnTo: z.string().optional() }).parse(request.query ?? {});
      const redirectUri = metaRedirectUri(request.headers.host, request.protocol);
      const { url } = buildMetaAuthUrl({ orgId: request.orgId!, userId: request.authUser!.id, redirectUri, returnTo: safeMetaReturnTo(q.returnTo) });
      reply.header('Cache-Control','no-store');
      return { url };
    });
    authed.get('/ads/oauth/meta/publish/start', {preHandler:admin}, async (request,reply) => {
      if (!metaConnectAvailable()) throw forbidden('Meta publishing authorization is not configured on this server.');
      const redirectUri = metaRedirectUri(request.headers.host, request.protocol);
      const { url } = buildMetaAuthUrl({ orgId: request.orgId!, userId: request.authUser!.id, redirectUri, purpose: 'publish' });
      reply.header('Cache-Control','no-store');
      return { url, note: 'This grants publishing permissions only. It does not approve a plan, create an ad or authorize spend.' };
    });
    authed.get('/ads/meta/publishing-controls',{preHandler:admin},async(request,reply)=>{
      reply.header('Cache-Control','no-store');
      return getMetaPublishingControls(request.orgId!,request.authUser!.id);
    });
    authed.put('/ads/meta/publishing-controls',{preHandler:admin},async(request,reply)=>{
      const {enabled}=z.object({enabled:z.boolean()}).strict().parse(request.body);
      reply.header('Cache-Control','no-store');
      return setMetaPublishingControls(request.orgId!,request.authUser!.id,enabled);
    });
    authed.get('/ads/google/ga4/properties', {preHandler:admin}, async (request,reply) => {
      const q = z.object({ includeStreams: z.coerce.boolean().default(true) }).parse(request.query ?? {});
      reply.header('Cache-Control','no-store');
      return listGa4Properties(request.orgId!, request.authUser!.id, { includeStreams: q.includeStreams });
    });
    authed.post('/ads/google/ga4/select', {preHandler:admin}, async (request,reply) => {
      const body = z.object({ propertyId: z.string().min(1), measurementId: z.string().optional(), displayName: z.string().optional(), accountDisplayName: z.string().optional() }).parse(request.body ?? {});
      reply.header('Cache-Control','no-store');
      return selectGa4Property(request.orgId!, request.authUser!.id, body);
    });
    authed.get('/ads/google/search-console/sites', {preHandler:admin}, async (request,reply) => {
      reply.header('Cache-Control','no-store');
      return listSearchConsoleSites(request.orgId!, request.authUser!.id);
    });
    authed.get('/ads/google/ads/accounts',{preHandler:admin},async(request,reply)=>{
      reply.header('Cache-Control','no-store');
      return discoverGoogleAdAccounts(request.orgId!,request.authUser!.id);
    });
    authed.post('/ads/google/ads/select',{preHandler:admin},async(request,reply)=>{
      const {customerId,loginCustomerId}=z.object({customerId:z.string().regex(/^\d{10}$/),loginCustomerId:z.string().regex(/^\d{10}$/).nullable().default(null)}).strict().parse(request.body);
      reply.header('Cache-Control','no-store');
      return selectGoogleAdAccount(request.orgId!,request.authUser!.id,customerId,loginCustomerId);
    });
    authed.post('/ads/google/search-console/select', {preHandler:admin}, async (request,reply) => {
      const body = z.object({ siteUrl: z.string().min(1), displayName: z.string().optional() }).parse(request.body ?? {});
      reply.header('Cache-Control','no-store');
      return selectSearchConsoleSite(request.orgId!, request.authUser!.id, body);
    });
    authed.get('/ads/google/search-console/report', {preHandler:[requirePermission('tracking:read')]}, async (request,reply) => {
      const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(28) }).parse(request.query ?? {});
      reply.header('Cache-Control','no-store');
      return { searchConsole: await getSearchConsoleReport(request.orgId!, request.authUser!.id, q.days) };
    });
    authed.get('/ads/google/ads/reporting-status', {preHandler:[requirePermission('tracking:read')]}, async (request,reply) => {
      reply.header('Cache-Control','no-store');
      return {
        provider: 'google_ads',
        connected: false,
        liveReporting: false,
        honestStatus: 'scaffold_only',
        message: 'Google Ads live reporting is not enabled in this build yet. NEXUS keeps your account/configuration safe and can be extended with read-only Google Ads API reporting (impressions, clicks, cost, conversions) when credentials and developer-token access are configured.',
        requirements: ['Google Ads developer token with appropriate access', 'OAuth/read-only Ads scope and refresh token', 'Customer ID and optional MCC login-customer ID', 'Read-only reporting sync job/endpoints (not yet enabled)'],
      };
    });
    authed.get('/ads/meta/accounts', {preHandler:admin}, async (request,reply) => {
      const q = z.object({ after: z.string().min(1).max(4096).optional() }).parse(request.query ?? {});
      reply.header('Cache-Control','no-store');
      return listMetaAdAccounts(request.orgId!, request.authUser!.id, q.after);
    });
    authed.post('/ads/meta/select', {preHandler:admin}, async (request,reply) => {
      const body = z.object({ adAccountId: z.string().regex(/^\d{1,30}$/) }).strict().parse(request.body);
      reply.header('Cache-Control','no-store');
      return selectMetaAdAccount(request.orgId!, request.authUser!.id, body.adAccountId);
    });
    authed.get('/ads/meta/report', {preHandler:[requirePermission('tracking:read')]}, async (request,reply) => {
      const q = z.object({ days: z.coerce.number().int().min(1).max(90).default(28) }).parse(request.query ?? {});
      reply.header('Cache-Control','no-store');
      return { metaAds: await getMetaAdsReport(request.orgId!, request.authUser!.id, q.days) };
    });
    authed.post('/ads/meta/capi/test', {preHandler:admin}, async (request,reply) => {
      const body = z.object({
        eventName: z.enum(['Lead','Purchase','Contact','CompleteRegistration','SubmitApplication','InitiateCheckout','ViewContent']),
        eventTime: z.number().int().nonnegative().default(() => Math.floor(Date.now()/1000)),
        eventId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/),
        actionSource: z.enum(['website','app','email','phone_call','chat','physical_store','system_generated','business_messaging']).default('website'),
        eventSourceUrl: z.string().url().max(2048).optional(),
        userData: z.object({ em: z.string().optional(), ph: z.string().optional(), external_id: z.string().optional(), client_ip_address: z.string().optional(), client_user_agent: z.string().optional(), fbc: z.string().optional(), fbp: z.string().optional() }).default({}),
        customData: z.record(z.string(), z.unknown()).optional(),
        testEventCode: z.string().trim().max(100).optional(),
        consentGranted: z.boolean(),
        dryRun: z.boolean().default(true),
      }).strict().parse(request.body ?? {});
      reply.header('Cache-Control','no-store');
      return sendMetaCapiTestEvent(request.orgId!, request.authUser!.id, body);
    });
    authed.get('/ads/google/bigquery/status', {preHandler:admin}, async (request,reply) => {
      reply.header('Cache-Control','no-store');
      return {
        provider: 'bigquery',
        connected: false,
        liveQuerying: false,
        honestStatus: 'enterprise_scaffold_only',
        message: 'BigQuery is available as an advanced/enterprise scaffold only. Live BigQuery querying is not enabled in this build. Use GA4 Data API/Search Console for normal reporting; use BigQuery only when you need raw/warehouse analysis with proper GCP billing, export, and access controls.',
        requirements: ['GA4 BigQuery export enabled in Google Analytics', 'GCP project/billing/dataset access', 'Service account or approved warehouse credential strategy', 'Explicit cost controls and read-only query layer'],
      };
    });
    authed.put('/ads/configuration/:provider', {preHandler:admin}, async (request,reply) => {
      const {provider}=z.object({provider:marketingProvider}).parse(request.params);
      reply.header('Cache-Control','no-store');
      return saveMarketingConfiguration(request.orgId!,request.authUser!.id,provider,marketingSaveSchema.parse(request.body));
    });
    authed.post('/ads/configuration/:provider/verify', {preHandler:admin}, async (request,reply) => {
      const {provider}=z.object({provider:marketingProvider}).parse(request.params);
      reply.header('Cache-Control','no-store');
      return verifyMarketingConfiguration(request.orgId!,request.authUser!.id,provider);
    });
    authed.post('/ads/configuration/:provider/conversions/preview', {preHandler:admin}, async (request,reply) => {
      const {provider}=z.object({provider:marketingProvider}).parse(request.params);
      reply.header('Cache-Control','no-store');
      return previewMarketingConversion(request.orgId!,request.authUser!.id,provider,conversionPreviewSchema.parse(request.body));
    });

    authed.get("/ads/accounts", { preHandler: [requirePermission("campaign:read")] }, async (request) => listAdAccounts(request.orgId!, request.authUser!.id));
    authed.post("/ads/accounts", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => reply.code(201).send({ account: await createAdAccount(request.orgId!, request.authUser!.id, createAdAccountSchema.parse(request.body)) }));
    authed.get("/ads/plans", { preHandler: [requirePermission("campaign:read")] }, async (request) => listAdPlans(request.orgId!, request.authUser!.id));
    authed.post("/ads/plans", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => reply.code(201).send({ plan: await createAdPlan(request.orgId!, request.authUser!.id, createAdPlanSchema.parse(request.body)) }));
    authed.get("/ads/meta/publications", { preHandler: [requirePermission("campaign:read")] }, async request => listMetaPublications(request.orgId!,request.authUser!.id));
    authed.post("/ads/plans/:id/meta/preview", { preHandler: [requirePermission("campaign:update")] }, async request => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      return previewMetaAdPlan(request.orgId!, request.authUser!.id, id, metaAdSpecSchema.parse(request.body));
    });
    authed.post("/ads/plans/:id/meta/request-paused-creation", { preHandler: [requirePermission("campaign:update")] }, async request => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      return requestPausedMetaPublication(request.orgId!,request.authUser!.id,id,metaAdSpecSchema.parse(request.body));
    });
    authed.post("/ads/plans/:id/meta/reconcile", { preHandler: [requirePermission("campaign:update")] }, async request => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      const ids = z.object({ campaignId: z.string().max(30).optional(), adsetId: z.string().max(30).optional(), creativeId: z.string().max(30).optional(), adId: z.string().max(30).optional() }).parse(request.body ?? {});
      return reconcileMetaPublication(request.orgId!, request.authUser!.id, id, ids);
    });
    authed.post("/ads/plans/:id/actions", { preHandler: [requirePermission("campaign:update")] }, async (request) => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      return performAdAction(request.orgId!, request.authUser!.id, id, adActionSchema.parse(request.body));
    });
    authed.get("/ads/plans/:id/insights", { preHandler: [requirePermission("tracking:read")] }, async (request) => {
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      return getAdInsights(request.orgId!, request.authUser!.id, id);
    });

    authed.get("/ads/integrations", { preHandler: [requirePermission("campaign:read")] }, async (request) => {
      return getAdsIntegrationStatus(request.orgId!, request.authUser!.id);
    });

    authed.post("/ads/sync", { preHandler: [requirePermission("campaign:create")] }, async (request) => {
      const body = z.object({ provider: z.string().max(50).optional() }).parse(request.body ?? {});
      return syncAdsData(request.orgId!, request.authUser!.id, body.provider);
    });
  });
}
