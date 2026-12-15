/**
 * The app's themes (app/globals.css). The choice lives in a cookie so the root layout can
 * render <html data-theme> on the server: pages never flash the wrong theme. Shared by
 * server and browser code (no DOM access at import).
 */

export const THEMES = ["dark", "bright", "focus"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "dark";
export const THEME_COOKIE = "pc_theme";
/** Fired on window when the theme changes (the code editor re-themes on it). */
export const THEME_EVENT = "paircode:theme";

export function parseTheme(value: string | null | undefined): Theme {
  return THEMES.includes(value as Theme) ? (value as Theme) : DEFAULT_THEME;
}

/** Browser only: the theme the page is showing. */
export function currentTheme(): Theme {
  return parseTheme(document.documentElement.dataset.theme);
}

/** Browser only: switches the whole app now and remembers it for a year. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new Event(THEME_EVENT));
}
