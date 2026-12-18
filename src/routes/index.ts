import type { FastifyInstance } from "fastify";
import { onboardingRoutes } from "../modules/onboarding/onboarding.routes.js";
import { adsRoutes } from "../modules/ads/ads.routes.js";
import { aiRoutes } from "../modules/ai/ai.routes.js";
import { apiKeyRoutes } from "../modules/api-keys/api-keys.routes.js";
import { approvalRoutes } from "../modules/approvals/approvals.routes.js";
import { assetRoutes } from "../modules/assets/assets.routes.js";
import { authRoutes } from "../modules/auth/auth.routes.js";
import { campaignRoutes } from "../modules/marketing/campaign.routes.js";
import { trackingRoutes } from "../modules/marketing/tracking.routes.js";
import { channelRoutes } from "../modules/channels/channels.routes.js";
import { contentRoutes } from "../modules/content/content.routes.js";
import { customerRoutes } from "../modules/customers/customers.routes.js";
import { conversationRoutes } from "../modules/whatsapp/conversations.routes.js";
import { whatsappRoutes } from "../modules/whatsapp/whatsapp.routes.js";
import { whatsappTemplateRoutes } from "../modules/whatsapp/templates/whatsapp-templates.routes.js";
import { contactRoutes } from "../modules/contacts/contacts.routes.js";
import { inventoryRoutes } from "../modules/inventory/inventory.routes.js";
import { attentionRoutes } from "../modules/operations/attention.routes.js";
import { intelligenceRoutes } from "../modules/intelligence/intelligence.routes.js";
import { learningRoutes } from "../modules/learning/learning.routes.js";
import { optimizationRoutes } from "../modules/optimization/optimization.routes.js";
import { orderRoutes } from "../modules/orders/orders.routes.js";
import { salesRoutes } from "../modules/sales/sales.routes.js";
import { websiteRoutes } from "../modules/website/website.routes.js";
import { memberRoutes } from "../modules/members/members.routes.js";
import { eventRoutes } from "../events/events.routes.js";

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  await app.register(onboardingRoutes);
  await app.register(authRoutes);
  await app.register(customerRoutes);
  await app.register(contactRoutes);
  await app.register(inventoryRoutes);
  await app.register(attentionRoutes);
  await app.register(orderRoutes);
  await app.register(salesRoutes);
  await app.register(websiteRoutes);
  await app.register(memberRoutes);
  await app.register(eventRoutes);
  await app.register(approvalRoutes);
  await app.register(channelRoutes);
  await app.register(assetRoutes);
  await app.register(contentRoutes);
  await app.register(adsRoutes);
  await app.register(optimizationRoutes);
  await app.register(learningRoutes);
  await app.register(intelligenceRoutes);

  // WhatsApp channel + conversations.
  await app.register(whatsappRoutes);
  await app.register(whatsappTemplateRoutes);
  await app.register(conversationRoutes);

  // AI agent configuration.
  await app.register(aiRoutes);

  // Marketing campaigns + external tracking ingestion.
  await app.register(campaignRoutes);
  await app.register(trackingRoutes);

  // Third-party access (API keys are managed with a normal JWT session).
  await app.register(apiKeyRoutes);
}
