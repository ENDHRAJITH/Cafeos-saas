import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { isControlPlaneConfigured } from "@/lib/env";

export type PublicPlan = {
  id: string; code: string; name: string; description: string | null; tier: string;
  infrastructure_model: "shared" | "dedicated_db" | "dedicated_deployment";
  currency: string; price_monthly_minor: number | null; price_annual_minor: number | null;
  trial_days: number; features: string[]; limits: Record<string, number | null>;
};

/**
 * Public plan catalogue (anon key; RLS exposes only public, active plans).
 * Cached; Super Admin plan edits call revalidateTag("plans").
 */
export async function getPublicPlans(): Promise<PublicPlan[] | null> {
  "use cache";
  cacheTag("plans");
  cacheLife("minutes");
  if (!isControlPlaneConfigured()) return null;
  const sb = createClient(process.env.CONTROL_PLANE_SUPABASE_URL!, process.env.CONTROL_PLANE_SUPABASE_ANON_KEY!, {
    db: { schema: (process.env.CONTROL_PLANE_DB_SCHEMA || "public") as "public" },
    auth: { persistSession: false },
  });
  const { data, error } = await sb
    .from("subscription_plans")
    .select("id, code, name, description, tier, infrastructure_model, currency, price_monthly_minor, price_annual_minor, trial_days, features, limits")
    .order("sort_order");
  if (error) throw new Error(`could not load plans: ${error.message}`);
  return data as PublicPlan[];
}
