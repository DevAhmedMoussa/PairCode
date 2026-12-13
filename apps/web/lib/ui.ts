/** Shared class names for the shell pages' form controls (see app/globals.css). */
export const field =
  "min-w-0 flex-1 rounded-xl border-2 border-ink/15 bg-white/70 px-4 py-2.5 text-[15px] text-ink placeholder:text-ink-soft/60 transition-colors focus:border-ink focus:bg-white focus:outline-none";

export const primaryButton =
  "shrink-0 rounded-xl bg-ink px-5 py-2.5 text-[15px] font-semibold text-chalk transition-[transform,opacity] hover:-translate-y-0.5 active:translate-y-0 disabled:pointer-events-none disabled:opacity-40";

export const quietButton =
  "shrink-0 rounded-xl border-2 border-ink/15 px-4 py-2 text-sm font-semibold text-ink transition-colors hover:border-ink disabled:opacity-40";

/** Role colours: the owner holds the coral cursor, editors lagoon, viewers butter. */
export const ROLE_COLOR = {
  OWNER: "var(--coral)",
  EDITOR: "var(--lagoon)",
  VIEWER: "var(--butter)",
} as const;
