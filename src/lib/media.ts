import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cloudinaryConfig, cloudinaryDestroy, cloudinaryUpload } from "@/lib/cloudinary";

export const MENU_BUCKET = "menu-media";
const MAX_BYTES = 5 * 1024 * 1024;
/** image_path prefix for images stored on Cloudinary: `cld:<cloud>/v<version>/<public_id>.<format>` */
const CLD = "cld:";

/** Detects the real image type from magic bytes; the browser-sent type is not trusted. */
export function sniffImage(bytes: Uint8Array): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return { ext: "png", mime: "image/png" };
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

export type UploadResult = { ok: true; path: string } | { ok: false; message: string };
export type MediaArea = "products" | "categories" | "branding";

/** Which store new uploads go to. */
export function mediaStore(): "cloudinary" | "supabase" {
  return cloudinaryConfig() ? "cloudinary" : "supabase";
}

/**
 * Validates and stores a menu image. With CLOUDINARY_URL set the image goes to
 * Cloudinary (signed on the server, under cafeos/<tenant>/<area>/); otherwise to
 * Supabase Storage with the staff member's session (Storage RLS requires
 * menu.manage on the tenant named by the first path segment). Callers check
 * menu.manage before calling.
 */
export async function uploadMenuImage(db: SupabaseClient, tenantId: string, area: MediaArea, file: unknown): Promise<UploadResult> {
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose an image to upload." };
  if (file.size > MAX_BYTES) return { ok: false, message: "Images must be 5 MB or smaller." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, message: "Use a JPEG, PNG or WebP image." };

  const cfg = cloudinaryConfig();
  if (cfg) {
    try {
      const up = await cloudinaryUpload(cfg, bytes, kind.mime, `cafeos/${tenantId}/${area}/${randomUUID()}`);
      return { ok: true, path: `${CLD}${cfg.cloud}/v${up.version}/${up.publicId}.${up.format}` };
    } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "image upload failed", store: "cloudinary", error: String(err) }));
      return { ok: false, message: "Upload failed. Please try again." };
    }
  }
  const path = `${tenantId}/${area}/${randomUUID()}.${kind.ext}`;
  const { error } = await db.storage.from(MENU_BUCKET).upload(path, bytes, { contentType: kind.mime, upsert: false, cacheControl: "31536000" });
  if (error) return { ok: false, message: "Upload failed. Please try again." };
  return { ok: true, path };
}

/** Best effort; orphan files are harmless. Only removes files under this tenant's own folder. */
export async function removeMenuImage(db: SupabaseClient, tenantId: string, path: string | null) {
  if (!path) return;
  if (path.startsWith(CLD)) {
    const cfg = cloudinaryConfig();
    const m = /^cld:([^/]+)\/v\d+\/(.+)\.[a-z0-9]+$/i.exec(path);
    if (!cfg || !m || m[1] !== cfg.cloud || !m[2].startsWith(`cafeos/${tenantId}/`)) return;
    await cloudinaryDestroy(cfg, m[2]).catch(() => undefined);
    return;
  }
  if (path.startsWith(`${tenantId}/`)) await db.storage.from(MENU_BUCKET).remove([path]);
}

export type ImageSize = "thumb" | "card" | "banner" | "full";
const CLD_TX: Record<ImageSize, string> = {
  thumb: "c_fill,g_auto,w_160,h_160,f_auto,q_auto",
  card: "c_fill,g_auto,w_480,h_360,f_auto,q_auto",
  banner: "c_fill,g_auto,w_1200,h_400,f_auto,q_auto",
  full: "c_limit,w_1600,f_auto,q_auto",
};

/**
 * Public URL of a menu image. Cloudinary images are resized and converted
 * (WebP/AVIF) on the fly; Supabase images are served as uploaded.
 */
export function menuImageUrl(dataPlaneUrl: string, path: string | null, size: ImageSize = "card"): string | null {
  if (!path) return null;
  if (path.startsWith(CLD)) {
    const m = /^cld:([a-z0-9_-]+)\/(v\d+\/.+)$/i.exec(path);
    if (!m) return null;
    const rest = m[2].split("/").map(encodeURIComponent).join("/");
    return `https://res.cloudinary.com/${m[1]}/image/upload/${CLD_TX[size]}/${rest}`;
  }
  return `${dataPlaneUrl.replace(/\/$/, "")}/storage/v1/object/public/${MENU_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
}
