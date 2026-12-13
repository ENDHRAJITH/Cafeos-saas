import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { controlPlaneEnv } from "@/lib/env";

/**
 * Control-plane (master project) clients.
 *
 * - controlPlaneSession(): acts as the signed-in platform user; RLS applies.
 * - controlPlaneAdmin():   service role, bypasses RLS. Only call it AFTER the
 *   caller's platform role has been checked (see lib/auth/platform.ts) or from
 *   trusted server jobs (provisioning worker, registration with rate limiting).
 */
export async function controlPlaneSession(): Promise<SupabaseClient> {
  // cookies() first: it marks the render as dynamic before env is read.
  const cookieStore = await cookies();
  // Auth clients read the clock (token expiry): only ever run them for a real request,
  // never during a prerender or runtime prefetch.
  await connection();
  const e = controlPlaneEnv();
  return createServerClient(e.url, e.anonKey, {
    // Typed as "public" for the untyped client; at runtime this is the configured schema.
    db: { schema: e.schema as "public" },
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          toSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a Server Component: the proxy refreshes the session instead.
        }
      },
    },
  });
}

let adminClient: SupabaseClient | null = null;

export function controlPlaneAdmin(): SupabaseClient {
  if (adminClient) return adminClient;
  const e = controlPlaneEnv();
  adminClient = createClient(e.url, e.serviceRoleKey, {
    // Typed as "public" for the untyped client; at runtime this is the configured schema.
    db: { schema: e.schema as "public" },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return adminClient;
}
