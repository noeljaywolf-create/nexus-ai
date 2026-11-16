import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";
import { z } from "zod";

export interface AccessTokenPayload {
  /** app_users.id */
  sub: string;
  email: string;
  /** sessions.id — ties the access token to a revocable server-side session */
  sid: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  const options: SignOptions = {
    expiresIn: (env.JWT_EXPIRES_IN || "1h") as NonNullable<
      SignOptions["expiresIn"]
    >,
    issuer: "nexus-ai",
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export interface AuthUserClaims {
  id: string;
  email: string;
  sessionId: string;
}

export function verifyAccessToken(token: string): AuthUserClaims {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    issuer: "nexus-ai",
    algorithms: ["HS256"],
  });
  const claims = z.object({ sub: z.uuid(), email: z.email(), sid: z.uuid() }).parse(decoded);
  return {
    id: claims.sub,
    email: claims.email,
    sessionId: claims.sid,
  };
}
