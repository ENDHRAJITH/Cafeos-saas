import "server-only";
import type { StaffContext } from "@/lib/auth/tenant";

export type Branch = { id: string; name: string };
export type TableRow = {
  id: string; branch_id: string; label: string; capacity: number; area: string | null; status: string; is_active: boolean;
  qr_codes: { id: string; token: string; is_active: boolean; created_at: string }[];
};

/** Branches the staff member can see, and the selected one (?b=… or the first). */
export async function loadBranchScope(ctx: StaffContext, requested: unknown) {
  const { data } = await ctx.db.from("branches").select("id, name").eq("tenant_id", ctx.tenant.id)
    .is("deleted_at", null).eq("is_active", true).order("created_at").returns<Branch[]>();
  const branches = data ?? [];
  const branch = branches.find((b) => b.id === requested) ?? branches[0] ?? null;
  return { branches, branch };
}

export function naturalSort<T extends { label: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}
