import "server-only";
import { createHash } from "node:crypto";

/**
 * Cloudinary adapter for menu images. Uploads are signed on the server with the
 * API secret from CLOUDINARY_URL (cloudinary://<key>:<secret>@<cloud>); the
 * secret never reaches the browser. When CLOUDINARY_URL is not set the app
 * keeps using Supabase Storage.
 */
export type CloudinaryConfig = { cloud: string; key: string; secret: string; apiBase: string };

export function cloudinaryConfig(): CloudinaryConfig | null {
  const raw = process.env.CLOUDINARY_URL;
  if (!raw) return null;
  const m = /^cloudinary:\/\/([^:@\s]+):([^@\s]+)@([a-z0-9_-]+)$/i.exec(raw.trim());
  if (!m) return null;
  // Test-only override (a local stub); production always talks to api.cloudinary.com.
  const apiBase = process.env.NODE_ENV !== "production" || process.env.CLOUDINARY_ALLOW_TEST_API === "true"
    ? (process.env.CLOUDINARY_API_BASE || "https://api.cloudinary.com") : "https://api.cloudinary.com";
  return { key: decodeURIComponent(m[1]), secret: decodeURIComponent(m[2]), cloud: m[3], apiBase: apiBase.replace(/\/$/, "") };
}

/** Cloudinary request signature: SHA-1 of the sorted params + secret. */
export function cloudinarySignature(params: Record<string, string | number>, secret: string): string {
  const base = Object.keys(params).filter((k) => params[k] !== "" && params[k] !== undefined).sort()
    .map((k) => `${k}=${params[k]}`).join("&");
  return createHash("sha1").update(base + secret).digest("hex");
}

export type CloudinaryUpload = { publicId: string; version: number; format: string };

export async function cloudinaryUpload(cfg: CloudinaryConfig, bytes: Uint8Array, mime: string, publicId: string): Promise<CloudinaryUpload> {
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { overwrite: "false", public_id: publicId, timestamp };
  const form = new FormData();
  form.set("file", new Blob([bytes as BlobPart], { type: mime }), "upload");
  for (const [k, v] of Object.entries(params)) form.set(k, String(v));
  form.set("api_key", cfg.key);
  form.set("signature", cloudinarySignature(params, cfg.secret));
  const res = await fetch(`${cfg.apiBase}/v1_1/${encodeURIComponent(cfg.cloud)}/image/upload`, {
    method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => null)) as { public_id?: string; version?: number; format?: string; error?: { message?: string } } | null;
  if (!res.ok || !body?.public_id || !body.version || !body.format) {
    throw new Error(`cloudinary upload failed: ${res.status} ${body?.error?.message ?? ""}`.trim());
  }
  return { publicId: body.public_id, version: body.version, format: body.format };
}

export async function cloudinaryDestroy(cfg: CloudinaryConfig, publicId: string): Promise<void> {
  const params = { invalidate: "true", public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.set(k, String(v));
  form.set("api_key", cfg.key);
  form.set("signature", cloudinarySignature(params, cfg.secret));
  await fetch(`${cfg.apiBase}/v1_1/${encodeURIComponent(cfg.cloud)}/image/destroy`, {
    method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
}
