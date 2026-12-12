import "server-only";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import type { PostgrestError } from "@supabase/supabase-js";
import type { Permission } from "@/domain/rbac/permissions";
import { assertStaff, loadStaffContext, type StaffContext } from "@/lib/auth/tenant";
import { AuthorizationError } from "@/lib/auth/platform";
import type { FormState } from "@/lib/validation/tenant";

/** Error raised inside an action body to return a message to the form. */
export class ActionError extends Error {
  constructor(message: string, readonly errors?: Record<string, string[]>) {
    super(message);
  }
}

const LIMIT_LABEL: Record<string, string> = {
  branches: "branches", staff: "staff members", products: "menu items", tables: "tables",
};

/** Maps a PostgREST/Postgres error to a message safe to show staff. Never leaks SQL. */
export function describeDbError(error: Pick<PostgrestError, "code" | "message">, duplicate = "That already exists."): string {
  switch (error.code) {
    case "PL001": {
      const key = /plan_limit:(\w+)/.exec(error.message)?.[1] ?? "";
      return `Your plan's limit for ${LIMIT_LABEL[key] ?? "this item"} has been reached. Upgrade your plan to add more.`;
    }
    case "23505": return duplicate;
    case "23503": return "This is still in use, so it can't be removed. Deactivate it instead.";
    case "23514": case "22P02": case "22007": case "22008": return "Some values are not valid. Please check the form.";
    case "42501": return "You don't have permission to do that.";
    case "P0002": return "Not found. It may have been removed.";
    default: return "Something went wrong. Please try again.";
  }
}

/** Throws an ActionError when a Supabase call failed. */
export function check<T extends { error: PostgrestError | null }>(res: T, duplicate?: string): T {
  if (res.error) {
    if (!["PL001", "23505", "23503", "23514", "42501", "P0002"].includes(res.error.code)) {
      console.error(JSON.stringify({ level: "error", msg: "tenant action db error", code: res.error.code, error: res.error.message }));
    }
    throw new ActionError(describeDbError(res.error, duplicate));
  }
  return res;
}

/**
 * Runs a tenant server action: authorizes the staff member for `permission`
 * (the database authorizes again through RLS), converts failures into
 * FormState and revalidates the workspace on success.
 */
export async function tenantAction(
  slug: string,
  /** null = any active member of the tenant (e.g. editing one's own PIN). */
  permission: Permission | null,
  body: (ctx: StaffContext) => Promise<FormState | string | void>,
): Promise<FormState> {
  try {
    let ctx: StaffContext;
    if (permission) {
      ctx = await assertStaff(slug, permission);
    } else {
      const gate = await loadStaffContext(slug);
      if (gate.kind !== "ok") throw new AuthorizationError();
      ctx = gate.ctx;
    }
    const out = await body(ctx);
    revalidatePath(`/t/${slug}`, "layout");
    if (typeof out === "string") return { ok: true, message: out };
    return out ?? { ok: true, message: "Saved." };
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof AuthorizationError) {
      return { ok: false, message: err.message === "This feature is not included in your plan." ? err.message : "You don't have permission to do that." };
    }
    if (err instanceof ActionError) return { ok: false, message: err.message, errors: err.errors };
    console.error(JSON.stringify({ level: "error", msg: "tenant action failed", error: String(err) }));
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}
