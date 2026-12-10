import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { DataPlaneRef } from "@/lib/tenancy/resolve";

/**
 * A data-plane client acting as the signed-in staff user (anon key + user JWT),
 * so every query is filtered by RLS. Supabase names session cookies after the
 * project ref, so sessions for different data planes never collide.
 */
export async function dataPlaneSession(dp: DataPlaneRef): Promise<SupabaseClient> {
  const cookieStore = await cookies();
  return createServerClient(dp.url, dp.anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          toSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server Component render: the proxy refreshes the session.
        }
      },
    },
  });
}
