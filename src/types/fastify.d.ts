import "fastify";
import type { AuthenticatedApiKey } from "../modules/api-keys/api-keys.service.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Raw request body, captured by the JSON content-type parser. */
    rawBody?: Buffer;
    /** Set by requireApiKey. The tenant comes from here, never the body. */
    apiKey?: AuthenticatedApiKey;
    authType?: "jwt" | "api_key";
  }
}
