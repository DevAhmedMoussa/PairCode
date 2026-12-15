/** Shared class names for the shell pages (dashboard, settings, invites). Theme-aware. */
export const field =
  "min-w-0 flex-1 rounded-lg border border-hl/10 bg-hl/[0.03] px-3.5 py-2 text-sm text-ink placeholder:text-ink-soft/70 transition-colors focus:border-lagoon/60 focus:outline-none";

/** A small select or number input in a row. */
export const smallField =
  "rounded-lg border border-hl/10 bg-night-2 px-2.5 py-1.5 text-sm text-ink focus:border-lagoon/60 focus:outline-none";

export const primaryButton =
  "shrink-0 rounded-lg bg-lagoon px-4 py-2 text-sm font-semibold text-on-accent transition hover:brightness-110 disabled:pointer-events-none disabled:opacity-40";

export const quietButton =
  "shrink-0 rounded-lg border border-hl/10 px-3.5 py-1.5 text-sm font-medium text-ink transition-colors hover:bg-hl/[0.05] disabled:opacity-40";

/** A list in a panel, one hairline between rows. */
export const panelList = "pc-panel divide-y divide-hl/[0.06]";

/** Role colours: the owner holds the coral cursor, editors lagoon, viewers butter. */
export const ROLE_COLOR = {
  OWNER: "var(--coral)",
  EDITOR: "var(--lagoon)",
  VIEWER: "var(--butter)",
} as const;
