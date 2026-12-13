import type { CSSProperties } from "react";

/** #RRGGBB, the format business_profile.brand_primary_color accepts. */
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

/** Contrast ratio of white text on this colour (WCAG). */
export function contrastWithWhite(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05);
}

/**
 * A brand colour is used behind white button text, so it must be dark enough
 * for that text to stay readable (WCAG AA, 4.5:1) in both light and dark themes.
 */
export function isUsableBrandColor(hex: string | null | undefined): hex is string {
  return !!hex && HEX_COLOR_RE.test(hex) && contrastWithWhite(hex) >= 4.5;
}

/**
 * Inline CSS variables that recolour primary buttons and chips to the cafe's
 * brand colour. Returns undefined (keep the default theme) for unusable colours.
 */
export function brandStyle(hex: string | null | undefined): CSSProperties | undefined {
  if (!isUsableBrandColor(hex)) return undefined;
  return {
    "--color-primary": hex,
    "--color-primary-hover": `color-mix(in oklab, ${hex} 82%, black)`,
  } as CSSProperties;
}
