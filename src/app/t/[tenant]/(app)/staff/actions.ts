"use server";

import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { hashPin } from "@/lib/crypto/pin";
import { env } from "@/lib/env";
import { rateLimit } from "@/lib/rate-limit";
import { ActionError, check, tenantAction } from "@/lib/tenant-action";
import { dataPlaneAdmin, type TenantContext } from "@/lib/tenancy/resolve";
import type { StaffContext } from "@/lib/auth/tenant";
import { fieldErrors, formToObject, type FormState } from "@/lib/validation/tenant";
import { pinSchema, roleSchema, staffInviteSchema, staffUpdateSchema } from "@/lib/validation/management";

const PRECHECK: Record<string, string> = {
  forbidden: "You don't have permission to manage staff.",
  role_not_assignable: "You can only assign roles whose permissions you have yourself.",
  branches_not_assignable: "You can only give access to branches you can access yourself.",
  plan_limit: "Your plan's staff limit has been reached. Upgrade your plan to add more people.",
};

function tenantBaseUrl(tenant: TenantContext) {
  return `${env().APP_URL.replace(/\/$/, "")}/t/${tenant.slug}`;
}

/** Sends a sign-in link to an existing account. Uses a stateless client so no cookies are touched. */
async function sendMagicLink(tenant: TenantContext, email: string) {
  const anon = createClient(tenant.dataPlane!.url, tenant.dataPlane!.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: tenantBaseUrl(tenant) } });
  if (error) console.error(JSON.stringify({ level: "warn", msg: "staff sign-in link failed", tenant: tenant.id, error: error.message }));
  return !error;
}

async function precheck(ctx: StaffContext, roleId: string, branchIds: string[] | null) {
  const { data } = check(await ctx.db.rpc("check_staff_assignment", { p_tenant_id: ctx.tenant.id, p_role_id: roleId, p_branch_ids: branchIds }));
  if (data) throw new ActionError(PRECHECK[data as string] ?? "This assignment is not allowed.");
}

const SENT = "Invitation sent. They'll get an email with a link to join.";

export async function inviteStaff(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["allBranches"], arrays: ["branchIds"] });
  const parsed = staffInviteSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const branchIds = v.allBranches ? null : v.branchIds;

  const result = await tenantAction(slug, "staff.manage", async (ctx) => {
    if (!(await rateLimit(`staff-invite:${ctx.tenant.id}`, 30, 3600))) throw new ActionError("Too many invitations in the last hour. Try again later.");
    if (v.email === ctx.email?.toLowerCase()) throw new ActionError("You are already a member.");
    await precheck(ctx, v.roleId, branchIds);

    const admin = await dataPlaneAdmin(ctx.tenant.dataPlane!);
    const { data: existingId } = check(await admin.rpc("find_auth_user_id", { p_email: v.email }));
    const row = { role_id: v.roleId, branch_ids: branchIds, display_name: v.displayName, employee_code: v.employeeCode, status: "invited" };

    if (existingId) {
      // Shared data planes: the person may already have an account (another cafe, or a past membership here).
      const { data: member } = await ctx.db.from("staff_profiles").select("id, status").eq("tenant_id", ctx.tenant.id).eq("user_id", existingId).maybeSingle();
      if (member && member.status !== "removed") throw new ActionError("This person is already on your team.");
      if (member) {
        check(await ctx.db.from("staff_profiles").update(row).eq("id", member.id).select("id").single());
      } else {
        check(await ctx.db.from("staff_profiles").insert({ ...row, tenant_id: ctx.tenant.id, user_id: existingId }).select("id").single(), "This person is already on your team.");
      }
      await sendMagicLink(ctx.tenant, v.email);
      return SENT;   // same message either way: do not reveal whether the email had an account
    }

    const { data: invited, error } = await admin.auth.admin.inviteUserByEmail(v.email, {
      redirectTo: tenantBaseUrl(ctx.tenant), data: { full_name: v.displayName },
    });
    if (error || !invited.user) {
      console.error(JSON.stringify({ level: "error", msg: "staff invite failed", tenant: ctx.tenant.id, error: error?.message }));
      throw new ActionError("The invitation email could not be sent. Please try again.");
    }
    const ins = await ctx.db.from("staff_profiles").insert({ ...row, tenant_id: ctx.tenant.id, user_id: invited.user.id }).select("id").single();
    if (ins.error) {
      await admin.auth.admin.deleteUser(invited.user.id);   // undo: never leave an account without a membership
      check(ins);
    }
    return SENT;
  });
  return result.ok ? result : { ...result, values: raw };
}

export async function resendInvite(slug: string, staffId: string): Promise<FormState> {
  return tenantAction(slug, "staff.manage", async (ctx) => {
    if (!(await rateLimit(`staff-invite:${ctx.tenant.id}`, 30, 3600))) throw new ActionError("Too many invitations in the last hour. Try again later.");
    const { data: s } = check(await ctx.db.from("staff_profiles").select("email, status").eq("tenant_id", ctx.tenant.id).eq("id", staffId).single());
    if (s?.status !== "invited" || !s.email) throw new ActionError("Only pending invitations can be re-sent.");
    if (!(await sendMagicLink(ctx.tenant, s.email))) throw new ActionError("The email could not be sent. Please try again.");
    return "Invitation re-sent.";
  });
}

export async function updateStaff(slug: string, staffId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd, { booleans: ["allBranches"], arrays: ["branchIds"] });
  const parsed = staffUpdateSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const v = parsed.data;
  const result = await tenantAction(slug, "staff.manage", async (ctx) => {
    const res = await ctx.db.from("staff_profiles").update({
      display_name: v.displayName, role_id: v.roleId, branch_ids: v.allBranches ? null : v.branchIds,
      employee_code: v.employeeCode, hourly_rate_minor: v.hourlyRate,
    }).eq("tenant_id", ctx.tenant.id).eq("id", staffId).select("id");
    check(res, "Another staff member uses that employee code.");
    if (!res.data?.length) throw new ActionError("You can't change this person: their role or branches are beyond your own access.");
    return "Staff member saved.";
  });
  return result.ok ? result : { ...result, values: raw };
}

export async function setStaffStatus(slug: string, staffId: string, status: "active" | "suspended" | "removed"): Promise<FormState> {
  const result = await tenantAction(slug, "staff.manage", async (ctx) => {
    const res = check(await ctx.db.from("staff_profiles").update({ status }).eq("tenant_id", ctx.tenant.id).eq("id", staffId).select("id"));
    if (!res.data?.length) throw new ActionError("You can't change this person: their role or branches are beyond your own access.");
    return status === "active" ? "Access restored." : status === "suspended" ? "Access suspended." : "Removed from the team.";
  });
  if (result.ok && status === "removed") redirect(`/t/${slug}/staff`);
  return result;
}

export async function setStaffPin(slug: string, staffId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = pinSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  return tenantAction(slug, "staff.manage", async (ctx) => {
    check(await ctx.db.rpc("set_staff_pos_pin", { p_staff_id: staffId, p_pin_hash: await hashPin(parsed.data.pin) }));
    return "POS PIN set. Share it with them privately.";
  });
}

export async function clearStaffPin(slug: string, staffId: string): Promise<FormState> {
  return tenantAction(slug, "staff.manage", async (ctx) => {
    check(await ctx.db.rpc("set_staff_pos_pin", { p_staff_id: staffId, p_pin_hash: null }));
    return "POS PIN removed.";
  });
}

/** Any staff member: their own POS PIN. */
export async function setOwnPin(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const parsed = pinSchema.safeParse(formToObject(fd));
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  return tenantAction(slug, null, async (ctx) => {
    check(await ctx.db.rpc("set_own_pos_pin", { p_tenant_id: ctx.tenant.id, p_pin_hash: await hashPin(parsed.data.pin) }));
    return "Your POS PIN is set.";
  });
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------
function roleKey(name: string) {
  const base = name.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
  return base.length >= 2 ? base : "custom";
}

export async function createRole(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const raw = formToObject(fd);
  const parsed = roleSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error), values: raw };
  const result = await tenantAction(slug, "staff.manage", async (ctx) => {
    if (!ctx.hasFeature("advanced_permissions")) throw new ActionError("Custom roles are not included in your plan.");
    for (let i = 0; i < 3; i++) {
      const key = i === 0 ? roleKey(parsed.data.name) : `${roleKey(parsed.data.name).slice(0, 30)}_${randomBytes(4).toString("hex").replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)])}`;
      const res = await ctx.db.from("roles").insert({ tenant_id: ctx.tenant.id, key, name: parsed.data.name, description: parsed.data.description }).select("id").single();
      if (res.error?.code === "23505") continue;
      check(res);
      return "Role created. Only the owner can choose its permissions.";
    }
    throw new ActionError("Could not create the role. Try a different name.");
  });
  return result.ok ? result : { ...result, values: raw };
}

export async function deleteRole(slug: string, roleId: string): Promise<FormState> {
  return tenantAction(slug, "staff.manage", async (ctx) => {
    const res = await ctx.db.from("roles").delete().eq("tenant_id", ctx.tenant.id).eq("id", roleId).select("id");
    if (res.error?.code === "23503") throw new ActionError("People still have this role. Change their role first.");
    check(res);
    if (!res.data?.length) throw new ActionError("Built-in roles can't be deleted.");
    return "Role deleted.";
  });
}

/** Owner only (also enforced by RLS on role_permissions). */
export async function setRolePermissions(slug: string, roleId: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const wanted = [...new Set(fd.getAll("permissions").map(String))];
  return tenantAction(slug, "staff.manage", async (ctx) => {
    if (!ctx.role.isOwner) throw new ActionError("Only the owner can change what a role can do.");
    const [{ data: catalogue }, { data: role }, { data: current }] = await Promise.all([
      ctx.db.from("permissions").select("key"),
      ctx.db.from("roles").select("is_owner").eq("tenant_id", ctx.tenant.id).eq("id", roleId).single(),
      ctx.db.from("role_permissions").select("permission_key").eq("tenant_id", ctx.tenant.id).eq("role_id", roleId),
    ]);
    if (!role || role.is_owner) throw new ActionError("The owner role always has every permission.");
    const valid = new Set((catalogue ?? []).map((p) => p.key as string));
    if (!wanted.every((k) => valid.has(k))) throw new ActionError("Unknown permission.");
    const have = new Set((current ?? []).map((r) => r.permission_key as string));
    const remove = [...have].filter((k) => !wanted.includes(k));
    const add = wanted.filter((k) => !have.has(k));
    if (remove.length) check(await ctx.db.from("role_permissions").delete().eq("tenant_id", ctx.tenant.id).eq("role_id", roleId).in("permission_key", remove));
    if (add.length) check(await ctx.db.from("role_permissions").insert(add.map((k) => ({ tenant_id: ctx.tenant.id, role_id: roleId, permission_key: k }))));
    return `Permissions saved (${add.length} added, ${remove.length} removed).`;
  });
}
