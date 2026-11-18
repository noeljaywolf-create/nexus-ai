import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { env } from "../../../config/env.js";
import { normalizeBaseUrl, parseBaseUrls } from "../../../config/outbound-urls.js";
import { badRequest } from "../../../errors.js";

type Provider = "openai" | "anthropic" | "gemini" | "ollama";
const defaults: Record<Provider, string> = {
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  ollama: "http://127.0.0.1:11434",
};

export function approvedLlmBaseUrl(provider: Provider, requested: string | null): string {
  let base: string;
  try { base = normalizeBaseUrl(requested ?? defaults[provider]); }
  catch { throw badRequest("Invalid AI provider base URL", "LLM_URL_BLOCKED"); }
  const approved = parseBaseUrls(
    provider === "openai" ? env.LLM_OPENAI_BASE_URLS
      : provider === "anthropic" ? env.LLM_ANTHROPIC_BASE_URLS
        : provider === "gemini" ? env.LLM_GEMINI_BASE_URLS
          : env.LLM_OLLAMA_BASE_URLS,
  );
  if (!approved.has(base)) throw badRequest("AI endpoint is not approved by the operator", "LLM_URL_BLOCKED");
  if (new URL(base).protocol !== "https:" && !parseBaseUrls(env.LLM_PRIVATE_BASE_URLS).has(base)) {
    throw badRequest("Plain HTTP AI endpoints need explicit private-endpoint approval", "LLM_URL_BLOCKED");
  }
  return base;
}

const blocked = new BlockList();
for (const [ip, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(ip, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
blocked.addSubnet("2001::", 23, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
blocked.addSubnet("3fff::", 20, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
const resolveAll: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

/** Resolve once; the HTTP socket below is pinned to the validated answer. */
export async function resolveLlmDestination(provider: Provider, requested: string | null, resolver: Resolver = resolveAll) {
  const base = approvedLlmBaseUrl(provider, requested);
  const url = new URL(base);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let addresses;
  try {
    addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }]
      : await Promise.race([resolver(hostname), new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("AI endpoint DNS resolution timed out")), 5000);
      })]);
  } catch { throw new Error("AI endpoint DNS resolution failed"); }
  finally { if (timeout) clearTimeout(timeout); }
  if (!addresses.length || addresses.some((entry) => !isIP(entry.address))) throw new Error("AI endpoint has no valid network address");
  if (url.protocol === "http:" && addresses.some((entry) => isPublicAddress(entry.address))) {
    throw badRequest("Public AI endpoints must use HTTPS", "LLM_URL_BLOCKED");
  }
  if (addresses.some((entry) => !isPublicAddress(entry.address)) && !parseBaseUrls(env.LLM_PRIVATE_BASE_URLS).has(base)) {
    throw badRequest("Private or reserved AI destinations need operator approval", "LLM_URL_BLOCKED");
  }
  return { base, address: addresses[0]!.address, family: isIP(addresses[0]!.address) };
}

/** Bounded JSON POST, TLS hostname validation, pinned DNS, and NO redirects. */
export async function postLlmJson<T>(
  provider: Provider, baseUrl: string | null | undefined, path: string,
  headers: Record<string, string>, body: unknown, timeoutMs: number,
): Promise<T> {
  const destination = await resolveLlmDestination(provider, baseUrl ?? null);
  const url = new URL(`${destination.base}${path}`);
  const bytes = Buffer.from(JSON.stringify(body));
  return new Promise<T>((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(url, {
      method: "POST", agent: false, family: destination.family,
      ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: destination.address, family: destination.family }]);
        else callback(null, destination.address, destination.family);
      },
      headers: { ...headers, "content-type": "application/json", "content-length": bytes.length },
    }, (response) => {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        reject(new Error(`AI provider rejected request (HTTP ${response.statusCode ?? 0})`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2_000_000) { response.destroy(); reject(new Error("AI response exceeds size limit")); }
        else chunks.push(chunk);
      });
      response.on("error", () => reject(new Error("AI response could not be read")));
      response.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T); }
        catch { reject(new Error("AI provider returned invalid JSON")); }
      });
    });
    request.on("error", () => reject(new Error("AI provider connection failed")));
    request.end(bytes);
  });
}
