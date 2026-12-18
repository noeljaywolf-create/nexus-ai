import { mkdir, writeFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import type pg from "pg";
import { recordMediaUsage } from "../ai/ai-budget.js";
import {
  accountAccessToken,
  type WhatsappAccountRow,
} from "./whatsapp.accounts.js";
import type {
  WhatsAppInboundMessage,
  WhatsAppMediaPayload,
} from "./whatsapp.inbound.js";

export type InboundMediaKind =
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker";

export interface InboundMediaRef {
  kind: InboundMediaKind;
  providerId: string | null;
  mimeType: string | null;
  caption: string | null;
  fileName: string | null;
  sha256: string | null;
}

const MEDIA_FIELDS: InboundMediaKind[] = [
  "image",
  "audio",
  "video",
  "document",
  "sticker",
];

/** Finds the media attachment on a Meta message, if any. */
export function extractInboundMedia(
  message: WhatsAppInboundMessage,
): InboundMediaRef | null {
  for (const kind of MEDIA_FIELDS) {
    const payload = message[kind] as WhatsAppMediaPayload | undefined;
    if (!payload) continue;
    return {
      kind,
      providerId: payload.id ?? null,
      mimeType: payload.mime_type ?? null,
      caption: payload.caption ?? null,
      fileName: payload.filename ?? null,
      sha256: payload.sha256 ?? null,
    };
  }
  return null;
}

function extensionFor(mimeType: string | null, fileName: string | null): string {
  if (fileName) {
    const ext = extname(fileName);
    if (/^\.[a-zA-Z0-9]{1,10}$/.test(ext)) return ext.toLowerCase();
  }
  switch (mimeType) {
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    case "audio/ogg":
      return ".ogg";
    case "audio/mpeg":
      return ".mp3";
    case "video/mp4":
      return ".mp4";
    case "application/pdf":
      return ".pdf";
    default:
      return ".bin";
  }
}

/** Resolves a stored relative path, refusing anything outside the root. */
export function resolveStoredMediaPath(relativePath: string): string {
  const root = resolve(env.MEDIA_STORAGE_DIR);
  const full = resolve(root, relativePath);
  if (full !== root && !full.startsWith(`${root}${sep}`)) {
    throw new Error("Resolved media path escapes the storage directory");
  }
  return full;
}

interface GraphMediaMetadata {
  url?: string;
  mime_type?: string;
  file_size?: number;
  sha256?: string;
}

/** Never forward a tenant bearer token to an arbitrary download host. */
export function validateMediaDownloadUrl(value: string): URL {
  const url = new URL(value);
  const allowed = ["facebook.com", "fbcdn.net", "fbsbx.com"];
  if (url.protocol !== "https:" || url.username || url.password ||
      (url.port && url.port !== "443") ||
      !allowed.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
    throw new Error("Media download URL is not an approved Meta HTTPS host");
  }
  return url;
}

async function boundedMediaBytes(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > env.MEDIA_MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("Media exceeds configured size limit");
  }
  if (!response.body) throw new Error("Media response has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > env.MEDIA_MAX_BYTES) {
        await reader.cancel();
        throw new Error("Media exceeds configured size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

/**
 * Two-step Graph download: resolve the media id to a short-lived URL, then
 * fetch the bytes with the same bearer token. Only used in live mode; log
 * mode keeps metadata so tests and demos never touch the network.
 */
async function downloadMedia(
  account: WhatsappAccountRow,
  messageId: string,
  media: InboundMediaRef,
): Promise<{
  storagePath: string;
  byteSize: number;
  mimeType: string | null;
  sha256: string | null;
} | null> {
  if (!media.providerId) return null;

  const accessToken = accountAccessToken(account);
  const baseUrl = env.WHATSAPP_GRAPH_URL.replace(/\/+$/, "");
  const metaResponse = await fetch(
    `${baseUrl}/${env.WHATSAPP_API_VERSION}/${encodeURIComponent(media.providerId)}`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!metaResponse.ok) {
    throw new Error(
      `Media metadata failed (${metaResponse.status}): ${(await metaResponse.text()).slice(0, 200)}`,
    );
  }
  const metadata = (await metaResponse.json()) as GraphMediaMetadata;
  if (!metadata.url) throw new Error("Media metadata contained no download URL");
  validateMediaDownloadUrl(metadata.url);
  if ((metadata.file_size ?? 0) > env.MEDIA_MAX_BYTES) throw new Error("Media exceeds configured size limit");

  const fileResponse = await fetch(metadata.url, {
    headers: { authorization: `Bearer ${accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!fileResponse.ok) {
    throw new Error(`Media download failed (${fileResponse.status})`);
  }

  const bytes = await boundedMediaBytes(fileResponse);
  const safeId = (media.providerId ?? "media").replace(/[^a-zA-Z0-9_-]/g, "");
  const relativePath = [
    account.organization_id,
    `${messageId}-${safeId}${extensionFor(metadata.mime_type ?? media.mimeType, media.fileName)}`,
  ].join("/");

  const fullPath = resolveStoredMediaPath(relativePath);
  await mkdir(resolve(env.MEDIA_STORAGE_DIR, account.organization_id), {
    recursive: true,
  });
  await writeFile(fullPath, bytes);

  return {
    storagePath: relativePath,
    byteSize: bytes.length,
    mimeType: metadata.mime_type ?? media.mimeType,
    sha256: metadata.sha256 ?? media.sha256 ?? createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function recordInboundMedia(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    messageId: string;
    account: WhatsappAccountRow;
    media: InboundMediaRef;
  },
): Promise<void> {
  let stored: Awaited<ReturnType<typeof downloadMedia>> = null;

  if (env.WHATSAPP_SEND_MODE === "live") {
    try {
      stored = await downloadMedia(input.account, input.messageId, input.media);
    } catch (error) {
      // The message itself must still be stored even if the binary is not.
      console.error(
        `[whatsapp] media download failed for ${input.media.providerId}:`,
        (error as Error).message,
      );
    }
  }

  await client.query(
    `INSERT INTO message_media
       (organization_id, message_id, provider_media_id, media_type,
        mime_type, file_name, byte_size, storage_path, sha256)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.organizationId,
      input.messageId,
      input.media.providerId,
      input.media.kind,
      stored?.mimeType ?? input.media.mimeType,
      input.media.fileName,
      stored?.byteSize ?? null,
      stored?.storagePath ?? null,
      stored?.sha256 ?? input.media.sha256,
    ],
  );

  // Meter only successfully stored media, deduplicated by provider media id
  // (duplicate webhook deliveries carry the same id and cannot double count).
  // A failed download records nothing: usage must reflect real consumption.
  if (stored) {
    await recordMediaUsage(client, {
      organizationId: input.organizationId,
      kind: input.media.kind,
      bytes: stored.byteSize,
      source: "whatsapp_inbound",
      dedupeKey: `wa_media:${input.media.providerId}`,
    });
  }
}
