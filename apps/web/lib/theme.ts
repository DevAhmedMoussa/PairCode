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

/**
 * The accent colour (Settings → Color): the background glow, the Run button, selections and
 * highlights in Dark and Bright. Focus ignores it. Each has a shade for dark surfaces and a
 * deeper one for light surfaces; globals.css derives every other accent token from these.
 */
export const ACCENTS = {
  green: { label: "Green", dark: "#5fe0b8", bright: "#2cc495" },
  blue: { label: "Blue", dark: "#74a8ff", bright: "#4a86f0" },
  purple: { label: "Purple", dark: "#b8a0ff", bright: "#8c6cf0" },
  pink: { label: "Pink", dark: "#ff8fcf", bright: "#e86aac" },
  red: { label: "Red", dark: "#ff7b86", bright: "#ec5464" },
  orange: { label: "Orange", dark: "#ffa45c", bright: "#f08a33" },
  yellow: { label: "Yellow", dark: "#f5d36b", bright: "#e3b62b" },
  gray: { label: "Gray", dark: "#b6bcc4", bright: "#8d949d" },
} as const;
export type Accent = keyof typeof ACCENTS;
export const DEFAULT_ACCENT: Accent = "green";
export const ACCENT_COOKIE = "pc_accent";

export function parseAccent(value: string | null | undefined): Accent {
  return value && Object.hasOwn(ACCENTS, value) ? (value as Accent) : DEFAULT_ACCENT;
}

/** The CSS variables globals.css reads the accent from (set on <html>). */
export function accentVars(accent: Accent): Record<"--accent-d" | "--accent-b", string> {
  return { "--accent-d": ACCENTS[accent].dark, "--accent-b": ACCENTS[accent].bright };
}

/** Browser only: the accent the page is showing. */
export function currentAccent(): Accent {
  return parseAccent(document.documentElement.dataset.accent);
}

/** Browser only: recolours the whole app now and remembers it for a year. */
export function applyAccent(accent: Accent): void {
  const html = document.documentElement;
  html.dataset.accent = accent;
  for (const [name, value] of Object.entries(accentVars(accent)))
    html.style.setProperty(name, value);
  document.cookie = `${ACCENT_COOKIE}=${accent}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new Event(THEME_EVENT));
}
