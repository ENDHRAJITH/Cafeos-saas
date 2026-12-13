"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Menu, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Off-canvas navigation for phones and tablets. The nav itself is rendered on
 * the server and passed in as children; this only handles open/close, Escape,
 * focus and closing after a link is followed.
 */
export function MobileDrawer({ children, label = "Menu", tone = "light" }: { children: ReactNode; label?: string; tone?: "light" | "dark" }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const opener = trigger.current;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); opener?.focus(); };
  }, [open]);

  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-label={`Open ${label.toLowerCase()}`} aria-expanded={open}
        className="grid size-10 place-items-center rounded-lg text-ink-700 hover:bg-ink-50 md:hidden">
        <Menu className="size-5" />
      </button>
      {/* Portal: a blurred sticky header would otherwise become the containing block of this fixed overlay. */}
      {open && createPortal(
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={label}>
          <button type="button" aria-label="Close menu" onClick={() => setOpen(false)} className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" />
          <div ref={panel}
            onClick={(e) => { if ((e.target as HTMLElement).closest("a")) setOpen(false); }}
            className={cn("absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col overflow-y-auto px-3 pb-6 pt-3 shadow-xl",
              tone === "dark" ? "theme-fixed bg-brand-900" : "bg-surface")}>
            <div className="flex justify-end">
              <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
                className={cn("grid size-10 place-items-center rounded-lg", tone === "dark" ? "text-white hover:bg-white/10" : "text-ink-600 hover:bg-ink-50")}>
                <X className="size-5" />
              </button>
            </div>
            {children}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
