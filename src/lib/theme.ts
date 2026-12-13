/**
 * Light / dark ("night") theme.
 *
 * The choice is a per-device preference stored in localStorage, never on the server: a cookie
 * would make every page dynamic. "system" follows the device setting, so phones that switch to
 * night mode in the evening switch CafeOS too.
 */
export const THEME_STORAGE_KEY = "cafeos-theme";
export const THEME_PREFS = ["light", "dark", "system"] as const;
export type ThemePref = (typeof THEME_PREFS)[number];

export function isThemePref(v: unknown): v is ThemePref {
  return typeof v === "string" && (THEME_PREFS as readonly string[]).includes(v);
}

/**
 * Runs in <head> before the page paints, so a dark-theme user never sees a white flash. It also
 * follows the device setting live while the choice is "system". Kept dependency-free on purpose.
 */
export const THEME_SCRIPT = `(function(){var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,m=window.matchMedia("(prefers-color-scheme: dark)");function p(){try{var v=localStorage.getItem(k);return v==="light"||v==="dark"?v:"system"}catch(e){return "system"}}function a(){var t=p(),n=t==="dark"||(t==="system"&&m.matches);d.classList.toggle("dark",n);d.style.colorScheme=n?"dark":"light"}a();try{m.addEventListener("change",function(){if(p()==="system")a()})}catch(e){}})();`;
