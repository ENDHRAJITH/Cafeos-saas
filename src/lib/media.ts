import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const MENU_BUCKET = "menu-media";
const MAX_BYTES = 5 * 1024 * 1024;

/** Detects the real image type from magic bytes; the browser-sent type is not trusted. */
export function sniffImage(bytes: Uint8Array): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return { ext: "png", mime: "image/png" };
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

export type UploadResult = { ok: true; path: string } | { ok: false; message: string };

/**
 * Uploads a menu image with the staff member's session: Storage RLS requires
 * menu.manage on the tenant named by the first path segment.
 */
export async function uploadMenuImage(db: SupabaseClient, tenantId: string, area: "products" | "categories", file: unknown): Promise<UploadResult> {
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose an image to upload." };
  if (file.size > MAX_BYTES) return { ok: false, message: "Images must be 5 MB or smaller." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, message: "Use a JPEG, PNG or WebP image." };
  const path = `${tenantId}/${area}/${randomUUID()}.${kind.ext}`;
  const { error } = await db.storage.from(MENU_BUCKET).upload(path, bytes, { contentType: kind.mime, upsert: false, cacheControl: "31536000" });
  if (error) return { ok: false, message: "Upload failed. Please try again." };
  return { ok: true, path };
}

export async function removeMenuImage(db: SupabaseClient, path: string | null) {
  if (path) await db.storage.from(MENU_BUCKET).remove([path]);   // best effort; orphan files are harmless
}

/** Public URL of a menu image (the bucket is public; paths are unguessable). */
export function menuImageUrl(dataPlaneUrl: string, path: string | null): string | null {
  return path ? `${dataPlaneUrl.replace(/\/$/, "")}/storage/v1/object/public/${MENU_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}` : null;
}
