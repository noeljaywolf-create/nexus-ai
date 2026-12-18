-- Phase 1 provider catalogue: ai_configs is the single chat source of truth.
-- 1. Widen the legacy provider CHECK to the full catalogue (it lacked gemini
--    and every OpenAI-compatible route added by the catalogue).
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_provider_check;
ALTER TABLE ai_configs ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('fallback','ollama','openai','anthropic','gemini','groq','openrouter','openai_compatible'));

-- 2. Where a workspace only ever configured the capability "chat" row and its
--    legacy row is still the built-in fallback, promote the capability row into
--    the legacy (chat) row. Workspaces with a real legacy provider are untouched.
UPDATE ai_configs lc
SET provider = cc.provider,
    model = cc.model,
    api_key_encrypted = cc.api_key_encrypted,
    base_url = cc.base_url,
    enabled = cc.enabled,
    updated_at = now()
FROM ai_capability_configs cc
WHERE cc.organization_id = lc.organization_id
  AND cc.capability = 'chat'
  AND lc.provider = 'fallback';

-- 3. Chat capability rows are retired: chat always resolves from ai_configs.
DELETE FROM ai_capability_configs WHERE capability = 'chat';
