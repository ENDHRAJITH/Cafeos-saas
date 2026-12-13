"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { THEME_STORAGE_KEY, isThemePref, type ThemePref } from "@/lib/theme";
import { cn } from "@/lib/utils";

const OPTIONS: { value: ThemePref; label: string; hint: string; icon: LucideIcon }[] = [
  { value: "light", label: "Light", hint: "Always light", icon: Sun },
  { value: "dark", label: "Dark", hint: "Always dark (night mode)", icon: Moon },
  { value: "system", label: "Auto", hint: "Follow this device's setting", icon: Monitor },
];

const listeners = new Set<() => void>();

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePref(v) ? v : "system";
  } catch {
    return "system";
  }
}

function applyPref(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // Another tab changed the theme: follow it.
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) { applyPref(readPref()); onChange(); }
  };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(onChange); window.removeEventListener("storage", onStorage); };
}

export function setThemePref(pref: ThemePref) {
  try { localStorage.setItem(THEME_STORAGE_KEY, pref); } catch { /* private mode: still apply for this page */ }
  applyPref(pref);
  listeners.forEach((l) => l());
}

/** The saved choice. Renders as "system" on the server and during hydration, then updates. */
export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, readPref, () => "system");
}

/** Compact header button: each tap moves Light → Dark → Auto. */
export function ThemeToggle({ className, tone = "light" }: { className?: string; tone?: "light" | "dark" }) {
  const pref = useThemePref();
  const i = OPTIONS.findIndex((o) => o.value === pref);
  const current = OPTIONS[i]!;
  const next = OPTIONS[(i + 1) % OPTIONS.length]!;
  const Icon = current.icon;
  return (
    <button
      type="button"
      onClick={() => setThemePref(next.value)}
      title={`Theme: ${current.label}. Switch to ${next.label}.`}
      aria-label={`Theme: ${current.label}. Switch to ${next.label}.`}
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-lg transition-colors",
        tone === "dark" ? "text-brand-100 hover:bg-white/10 hover:text-white" : "text-ink-600 hover:bg-ink-50 hover:text-ink-900",
        className,
      )}
    >
      <Icon className="size-[18px]" aria-hidden />
    </button>
  );
}

/** Full picker for the account page. */
export function ThemePicker() {
  const pref = useThemePref();
  return (
    <div role="radiogroup" aria-label="Theme" className="grid gap-2 sm:grid-cols-3">
      {OPTIONS.map(({ value, label, hint, icon: Icon }) => {
        const on = pref === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setThemePref(value)}
            className={cn(
              "flex items-center gap-3 rounded-lg border p-3 text-left transition-colors",
              on ? "border-brand-600 bg-brand-50 ring-1 ring-brand-600" : "border-ink-200 hover:border-ink-300 hover:bg-ink-50",
            )}
          >
            <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg", on ? "bg-primary text-white" : "bg-cream-100 text-ink-700")}>
              <Icon className="size-[18px]" aria-hidden />
            </span>
            <span>
              <span className="block text-sm font-semibold text-ink-900">{label}</span>
              <span className="block text-xs text-ink-500">{hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
