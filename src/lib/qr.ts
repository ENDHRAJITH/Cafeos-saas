import "server-only";
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { env } from "@/lib/env";

/** 128 random bits, URL-safe (22 chars). The token, not the table label, identifies a table. */
export function newQrToken(): string {
  return randomBytes(16).toString("base64url");
}

/** Customer-facing URL encoded in the QR. Stable across custom-domain changes. */
export function qrUrl(tenantSlug: string, token: string): string {
  return `${env().APP_URL.replace(/\/$/, "")}/order/${tenantSlug}/${token}`;
}

export async function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 1, color: { dark: "#14211b", light: "#ffffff" } });
}
