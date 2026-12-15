"use client";

import { useState } from "react";
import { type Theme, applyTheme } from "@/lib/theme";

const OPTIONS: {
  id: Theme;
  label: string;
  hint: string;
  /** Preview swatch colours: window, panel, line, accent, text. */
  swatch: [string, string, string, string, string];
  square?: boolean;
}[] = [
  {
    id: "dark",
    label: "Dark",
    hint: "Graphite with soft colour accents.",
    swatch: ["#0e1012", "#17191d", "#26292e", "#5fe0b8", "#d8dce1"],
  },
  {
    id: "bright",
    label: "Bright",
    hint: "The same design on light surfaces.",
    swatch: ["#eceef2", "#ffffff", "#dfe2e7", "#2cc495", "#2a2e34"],
  },
  {
    id: "focus",
    label: "Focus",
    hint: "Pure black, no decoration. Just the code.",
    swatch: ["#000000", "#000000", "#262626", "#ededed", "#d4d4d4"],
    square: true,
  },
];

/** Three theme cards. Switching is instant, everywhere, and remembered on this browser. */
export function ThemePicker({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="appearance-heading">
      <h2
        id="appearance-heading"
        className="font-display text-2xl font-bold tracking-[-0.03em] text-ink"
      >
        Appearance
      </h2>
      <div role="radiogroup" aria-label="Theme" className="grid gap-3 sm:grid-cols-3">
        {OPTIONS.map((o) => {
          const selected = theme === o.id;
          const [win, panel, line, accent, text] = o.swatch;
          const r = o.square ? 0 : 5;
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`theme-${o.id}`}
              onClick={() => {
                setTheme(o.id);
                applyTheme(o.id);
              }}
              className={`pc-panel flex flex-col gap-3 p-3 text-left transition-colors ${
                selected ? "ring-2 ring-lagoon/70" : "hover:border-hl/20"
              }`}
            >
              {/* A tiny picture of the workspace in this theme. */}
              <svg viewBox="0 0 160 84" className="w-full" aria-hidden>
                <rect width="160" height="84" rx={o.square ? 0 : 6} fill={win} />
                <rect x="6" y="6" width="38" height="72" rx={r} fill={panel} stroke={line} />
                <rect x="48" y="6" width="106" height="72" rx={r} fill={panel} stroke={line} />
                <rect x="12" y="14" width="22" height="3" rx="1.5" fill={text} opacity="0.5" />
                <rect x="12" y="22" width="18" height="3" rx="1.5" fill={text} opacity="0.35" />
                <rect x="12" y="30" width="24" height="3" rx="1.5" fill={text} opacity="0.35" />
                <rect x="56" y="14" width="40" height="3" rx="1.5" fill={accent} />
                <rect x="56" y="24" width="72" height="3" rx="1.5" fill={text} opacity="0.55" />
                <rect x="62" y="32" width="56" height="3" rx="1.5" fill={text} opacity="0.4" />
                <rect x="62" y="40" width="64" height="3" rx="1.5" fill={text} opacity="0.4" />
                <rect x="56" y="48" width="30" height="3" rx="1.5" fill={text} opacity="0.55" />
                <rect x="132" y="11" width="16" height="8" rx={o.square ? 1 : 4} fill={accent} />
              </svg>
              <span className="flex items-start justify-between gap-2">
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-semibold text-ink">{o.label}</span>
                  <span className="text-xs text-ink-soft">{o.hint}</span>
                </span>
                <span
                  aria-hidden
                  className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
                    selected ? "border-lagoon bg-lagoon" : "border-hl/25"
                  }`}
                >
                  {selected && <span className="h-1.5 w-1.5 rounded-full bg-night" />}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-xs text-ink-soft">
        Applies to every page and the editor, on this browser.
      </p>
    </section>
  );
}
