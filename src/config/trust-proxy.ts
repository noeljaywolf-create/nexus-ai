/**
 * Parses the TRUST_PROXY environment variable into a value that Fastify's
 * `trustProxy` option understands.
 *
 * WHY THIS EXISTS
 * ---------------
 * Fastify derives `request.ip` from the TCP socket unless `trustProxy` is
 * enabled. When the API sits behind a reverse proxy / load balancer, every
 * request appears to originate from the proxy, which:
 *   - collapses per-IP rate limiting into a single shared bucket, and
 *   - writes the proxy's address (not the client's) into the audit log.
 *
 * Enabling it blindly is also unsafe: if the API is directly reachable, a
 * client can send `X-Forwarded-For: <anything>` and spoof its IP, bypassing
 * per-IP rate limits and poisoning audit records. The safe default is
 * therefore OFF, and each deployment opts in to exactly the peers it trusts.
 *
 * ACCEPTED VALUES
 * ---------------
 *   (unset) | false | off | no | 0   -> trust no proxy headers (default)
 *   true                             -> trust every hop. Only safe when the
 *                                       app cannot be reached directly.
 *   <address[,address]>              -> IP, CIDR, or named range
 *                                       ("loopback", "linklocal",
 *                                       "uniquelocal").
 *
 * Hop counts (e.g. TRUST_PROXY=1) are deliberately REJECTED. Fastify 5 fails
 * closed for numeric trust because a client that can reach the app directly
 * can prepend enough X-Forwarded-For hops to make itself look "trusted".
 * Naming the proxy address/CIDR is both precise and spoof-proof.
 */

export type TrustProxySetting = boolean | string | string[];

const FALSEY = new Set(["", "false", "off", "no", "0"]);

export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  if (raw === undefined) return false;

  const value = raw.trim();
  if (FALSEY.has(value.toLowerCase())) return false;
  if (value.toLowerCase() === "true") return true;

  if (/^\d+$/.test(value)) {
    throw new Error(
      "TRUST_PROXY hop counts are not supported because they are unsafe " +
        "against X-Forwarded-For spoofing. Set the proxy address or CIDR " +
        "instead, e.g. TRUST_PROXY=127.0.0.1 or TRUST_PROXY=10.0.0.0/8 " +
        '(or "loopback" for a local proxy).',
    );
  }

  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) return false;
  return parts.length === 1 ? parts[0]! : parts;
}
