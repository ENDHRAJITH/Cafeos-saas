import "server-only";
import { env } from "@/lib/env";

export function tenantBaseUrl(slug: string): string {
  return `${env().APP_URL.replace(/\/$/, "")}/t/${slug}`;
}
