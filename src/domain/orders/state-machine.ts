/**
 * Order lifecycle. The database (app.order_transition_allowed) is the authority;
 * this mirror lets the UI show only valid actions. A unit test parses the SQL
 * migration and fails if the two ever diverge.
 */
export const ORDER_STATUSES = [
  "pending_payment", "confirmed", "accepted", "preparing", "ready", "completed", "cancelled", "refunded",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending_payment: ["confirmed", "cancelled"],
  confirmed: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["completed"],
  completed: ["refunded"],
  cancelled: ["refunded"],
  refunded: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

export function isTerminal(status: OrderStatus): boolean {
  return ORDER_TRANSITIONS[status].length === 0;
}

/** Permission required for a staff-initiated transition (mirrors public.transition_order). */
export function permissionForTransition(to: OrderStatus): string | null {
  switch (to) {
    case "accepted":
    case "preparing":
    case "ready":
      return "kitchen.update";
    case "completed":
      return "orders.update_status";
    case "cancelled":
      return "orders.cancel";
    case "refunded":
      return "payments.refund";
    default:
      return null; // 'confirmed' happens only through verified payment or recorded cash
  }
}

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  pending_payment: "Pending payment",
  confirmed: "Confirmed",
  accepted: "Accepted",
  preparing: "Preparing",
  ready: "Ready",
  completed: "Completed",
  cancelled: "Cancelled",
  refunded: "Refunded",
};
