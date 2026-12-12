/** Kitchen display rules shared by the KDS screen and its tests. Tickets carry no prices. */

export type TicketItem = {
  id: string; name: string; variant: string | null; qty: number; notes: string | null; station_id: string | null;
  addons: { name: string; qty: number }[];
};

export type KitchenStatus = "confirmed" | "accepted" | "preparing" | "ready";

/** The one button a ticket shows, by its current status. "completed" needs orders.update_status (served / picked up). */
export const KITCHEN_NEXT: Record<KitchenStatus, { to: "accepted" | "preparing" | "ready" | "completed"; label: string }> = {
  confirmed: { to: "accepted", label: "Accept" },
  accepted: { to: "preparing", label: "Start cooking" },
  preparing: { to: "ready", label: "Ready" },
  ready: { to: "completed", label: "Picked up" },
};

export function isKitchenStatus(s: string): s is KitchenStatus {
  return s in KITCHEN_NEXT;
}

/**
 * Items a station should cook. With no station chosen every item shows.
 * Items without a station show on every station so nothing is missed.
 */
export function itemsForStation(items: TicketItem[], stationId: string | null): TicketItem[] {
  if (!stationId) return items;
  return items.filter((i) => i.station_id === stationId || i.station_id === null);
}

export const LATE_WARN_MINUTES = 10;
export const LATE_MINUTES = 20;

/** Minutes since the kitchen received the ticket, and how urgent it is. */
export function ticketAge(sinceIso: string | null, now: number): { minutes: number; level: "ok" | "warn" | "late" } {
  const minutes = sinceIso ? Math.max(0, Math.floor((now - new Date(sinceIso).getTime()) / 60000)) : 0;
  return { minutes, level: minutes >= LATE_MINUTES ? "late" : minutes >= LATE_WARN_MINUTES ? "warn" : "ok" };
}
