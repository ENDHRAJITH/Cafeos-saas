import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canTransition, ORDER_STATUSES, ORDER_TRANSITIONS, isTerminal, permissionForTransition } from "@/domain/orders/state-machine";

const sql = readFileSync(
  path.join(__dirname, "../../supabase/tenant/migrations/20261210000400_orders_payments.sql"), "utf8");

function sqlTransitions(): Set<string> {
  const fn = sql.slice(sql.indexOf("function app.order_transition_allowed"), sql.indexOf("comment on function app.order_transition_allowed"));
  return new Set([...fn.matchAll(/\('([a-z_]+)'(?:::public\.order_status)?,\s*'([a-z_]+)'/g)].map((m) => `${m[1]}->${m[2]}`));
}

describe("order state machine", () => {
  it("TypeScript transitions match the database function exactly", () => {
    const ts = new Set(Object.entries(ORDER_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}->${to}`)));
    expect(ts).toEqual(sqlTransitions());
  });

  it("follows the customer lifecycle", () => {
    const path: (typeof ORDER_STATUSES)[number][] = ["pending_payment", "confirmed", "accepted", "preparing", "ready", "completed"];
    for (let i = 0; i < path.length - 1; i++) expect(canTransition(path[i], path[i + 1])).toBe(true);
  });

  it("rejects skipping steps and leaving terminal states", () => {
    expect(canTransition("confirmed", "ready")).toBe(false);
    expect(canTransition("pending_payment", "accepted")).toBe(false);
    expect(canTransition("ready", "cancelled")).toBe(false);
    expect(canTransition("completed", "preparing")).toBe(false);
    expect(isTerminal("refunded")).toBe(true);
  });

  it("only payment flows may confirm an order", () => {
    expect(permissionForTransition("confirmed")).toBeNull();
    expect(permissionForTransition("ready")).toBe("kitchen.update");
    expect(permissionForTransition("cancelled")).toBe("orders.cancel");
  });
});
