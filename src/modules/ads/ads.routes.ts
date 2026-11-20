import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { adActionSchema, createAdAccountSchema, createAdPlanSchema } from "./ads.schemas.js";
import { createAdAccount, createAdPlan, getAdInsights, getAdsIntegrationStatus, listAdAccounts, listAdPlans, performAdAction, syncAdsData } from "./ads.service.js";
import { forbidden } from '../../errors.js';
import { marketingProvider, marketingSaveSchema, conversionPreviewSchema } from './marketing.schemas.js';
import { listMarketingConfigurations, saveMarketingConfiguration, verifyMarketingConfiguration, previewMarketingConversion } from './marketing.service.js';
import { buildGoogleAuthUrl, completeGoogleConnect, googleConnectAvailable, googleRedirectUri, safeReturnTo } from './google-oauth.service.js';
import { env } from '../../config/env.js';

export async function adsRoutes(app: FastifyInstance): Promise<void> {
  // Public OAuth callback: browser redirect from Google (no API auth header). Security is the signed state.
  app.get('/ads/oauth/google/callback', async (request,reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(request.query ?? {});
    const frontend = (env.APP_PUBLIC_URL || 'http://localhost:3001').replace(/\/$/, '');
    const to = (path: string) => reply.redirect(`${frontend}${path}`);
    if (q.error) return to(`/ads/configuration?provider=ga4&google=error&reason=${encodeURIComponent('Google sign-in was cancelled or not completed.')}`);
    if (!q.code || !q.state) return to(`/ads/configuration?provider=ga4&google=error&reason=${encodeURIComponent('Google sign-in could not be completed. Please try again.')}`);
    try {
      const redirectUri = googleRedirectUri(request.headers.host, request.protocol);
      const state = await completeGoogleConnect({ code: q.code, state: q.state, redirectUri });
      const back = safeReturnTo(state.returnTo, '/ads/configuration');
      const sep = back.includes('?') ? '&' : '?';
      return to(`${back}${sep}provider=ga4&google=connected`);
    } catch (e: any) {
      return to(`/ads/configuration?provider=ga4&google=error&reason=${encodeURIComponent(e?.message || 'Google sign-in could not be completed. Please try again.')}`);
    }
  });

  await app.register(async (authed) => {
    authed.addHook("preHandler", requireAuth);
    authed.addHook("preHandler", requireOrgMembership);
    const integrationAdmin = async (request:any) => {
      if (!['owner','admin'].includes(request.membershipRole)) throw forbidden('Only workspace owners and admins can configure marketing integrations');
    };
    const admin = [requirePermission('campaign:create'),integrationAdmin];
    authed.get('/ads/configuration', {preHandler:admin}, async (request,reply) => {
      reply.header('Cache-Control','no-store');
      const result = await listMarketingConfigurations(request.orgId!,request.authUser!.id);
      return { ...result, googleConnectAvailable: googleConnectAvailable() };
    });
    authed.get('/ads/oauth/google/start', {preHandler:admin}, async (request,reply) => {
      if (!googleConnectAvailable()) throw forbidden('Google Connect is not set up on this server yet. A one-time platform setup is required.');
      const q = z.object({ provider: marketingProvider.default('ga4'), returnTo: z.string().optional() }).parse(request.query ?? {});
      if (q.provider !== 'ga4') throw forbidden('Google Connect is currently available for Google Analytics.');
      const redirectUri = googleRedirectUri(request.headers.host, request.protocol);
      const { url } = buildGoogleAuthUrl({ orgId: request.orgId!, userId: request.authUser!.id, redirectUri, returnTo: safeReturnTo(q.returnTo) });
      reply.header('Cache-Control','no-store');
      return { url };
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
