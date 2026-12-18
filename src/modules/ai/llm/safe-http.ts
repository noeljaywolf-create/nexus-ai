import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { env } from "../../../config/env.js";
import { normalizeBaseUrl, parseBaseUrls } from "../../../config/outbound-urls.js";
import { badRequest } from "../../../errors.js";

import { adapterKindFor, catalogueBaseUrlsForKind, catalogueById, type AdapterKind } from "../../../config/provider-catalogue.js";

type Provider = string; // catalogue provider id (e.g. "groq"); resolved to an adapter kind below

const defaultsByKind: Record<AdapterKind, string> = {
  fallback: "",
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  ollama: "http://127.0.0.1:11434",
};

function envAllowlistFor(provider: string, kind: AdapterKind): string {
  const perProvider =
    provider === "groq" ? env.LLM_GROQ_BASE_URLS
      : provider === "openrouter" ? env.LLM_OPENROUTER_BASE_URLS
        : "";
  const perKind =
    kind === "openai" ? env.LLM_OPENAI_BASE_URLS
      : kind === "anthropic" ? env.LLM_ANTHROPIC_BASE_URLS
        : kind === "gemini" ? env.LLM_GEMINI_BASE_URLS
          : kind === "ollama" ? env.LLM_OLLAMA_BASE_URLS
            : "";
  return [perKind, perProvider].filter(Boolean).join(",");
}

export function approvedLlmBaseUrl(provider: Provider, requested: string | null): string {
  const kind = adapterKindFor(provider);
  if (kind === "fallback") throw badRequest("Fallback provider has no remote route", "LLM_URL_BLOCKED");
  const entry = catalogueById(provider);
  let base: string;
  try { base = normalizeBaseUrl(requested ?? entry?.baseUrl ?? defaultsByKind[kind]); }
  catch { throw badRequest("Invalid AI provider base URL", "LLM_URL_BLOCKED"); }
  // Approved routes = operator env allowlists extended with every catalogue
  // route for this adapter kind (developer-configured routes in one place).
  const approved = new Set<string>([
    ...parseBaseUrls(envAllowlistFor(provider, kind)),
    ...catalogueBaseUrlsForKind(kind).map((u) => { try { return normalizeBaseUrl(u); } catch { return u; } }),
  ]);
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

export class LlmHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number | undefined;
  constructor(status: number, retryAfterMs?: number) {
    super(`AI provider rejected request (HTTP ${status})`);
    this.name = "LlmHttpError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
function isRetryable(error: unknown): boolean {
  if (error instanceof LlmHttpError) return RETRYABLE_STATUS.has(error.status);
  const message = error instanceof Error ? error.message : "";
  // Blocked-URL errors are configuration faults; retrying cannot help.
  if (/not approved|Plain HTTP|Private or reserved|Invalid AI provider|Fallback provider/.test(message)) return false;
  return /connection failed|could not be read|DNS resolution failed|timed out|aborted|socket|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(message);
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function postOnce<T>(
  provider: Provider, baseUrl: string | null | undefined, path: string,
  headers: Record<string, string>, body: unknown, timeoutMs: number, externalSignal?: AbortSignal,
): Promise<T> {
  return resolveLlmDestination(provider, baseUrl ?? null).then((destination) => new Promise<T>((resolve, reject) => {
    const url = new URL(`${destination.base}${path}`);
    const bytes = Buffer.from(JSON.stringify(body));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("AI provider request timed out")), timeoutMs);
    const onExternalAbort = () => controller.abort(externalSignal?.reason instanceof Error ? externalSignal.reason : new Error("AI provider request aborted"));
    if (externalSignal?.aborted) onExternalAbort();
    else externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    const cleanup = () => { clearTimeout(timer); externalSignal?.removeEventListener("abort", onExternalAbort); };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(url, {
      method: "POST", agent: false, family: destination.family,
      ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
      signal: controller.signal,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: destination.address, family: destination.family }]);
        else callback(null, destination.address, destination.family);
      },
      headers: { ...headers, "content-type": "application/json", "content-length": bytes.length },
    }, (response) => {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        cleanup();
        const rawRetryAfter = response.headers["retry-after"];
        const retrySeconds = rawRetryAfter ? Number(rawRetryAfter) : NaN;
        reject(new LlmHttpError(response.statusCode ?? 0, Number.isFinite(retrySeconds) ? Math.min(retrySeconds * 1000, 10_000) : undefined));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2_000_000) { response.destroy(); cleanup(); reject(new Error("AI response exceeds size limit")); }
        else chunks.push(chunk);
      });
      response.on("error", () => { cleanup(); reject(new Error("AI response could not be read")); });
      response.on("end", () => {
        cleanup();
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T); }
        catch { reject(new Error("AI provider returned invalid JSON")); }
      });
    });
    request.on("error", (err) => {
      cleanup();
      reject(controller.signal.aborted ? (err instanceof Error && err.message ? err : new Error("AI provider request aborted")) : new Error("AI provider connection failed"));
    });
    request.end(bytes);
  }));
}

/**
 * Bounded JSON POST, TLS hostname validation, pinned DNS, and NO redirects.
 * Transient failures (429/5xx/timeout/network) are retried up to 2 times with
 * backoff+jitter honouring Retry-After; non-transient 4xx and operator-blocked
 * URLs fail immediately. An external AbortSignal (caller deadline) cancels
 * the in-flight request and stops further retries.
 */
export async function postLlmJson<T>(
  provider: Provider, baseUrl: string | null | undefined, path: string,
  headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw new Error("AI provider request aborted");
    try {
      return await postOnce<T>(provider, baseUrl, path, headers, body, timeoutMs, signal);
    } catch (error) {
      lastError = error;
      if (attempt === 2 || signal?.aborted || !isRetryable(error)) throw error;
      const retryAfterMs = error instanceof LlmHttpError ? error.retryAfterMs : undefined;
      const backoff = Math.min(500 * 2 ** attempt + Math.floor(Math.random() * 250), 5_000);
      await sleep(retryAfterMs ?? backoff);
    }
  }
  throw lastError;
}
