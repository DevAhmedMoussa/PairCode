"use client";

import { useState } from "react";
import { ACCENTS, type Accent, type Theme, applyAccent, applyTheme } from "@/lib/theme";

const OPTIONS: {
  id: Theme;
  label: string;
  /** Preview swatch colours: window, panel, line, accent, text. */
  swatch: [string, string, string, string, string];
  square?: boolean;
}[] = [
  {
    id: "dark",
    label: "Dark",
    swatch: ["#0e1012", "#17191d", "#26292e", "#5fe0b8", "#d8dce1"],
  },
  {
    id: "bright",
    label: "Bright",
    swatch: ["#eceef2", "#ffffff", "#dfe2e7", "#2cc495", "#2a2e34"],
  },
  {
    id: "focus",
    label: "Focus",
    swatch: ["#000000", "#000000", "#262626", "#ededed", "#d4d4d4"],
    square: true,
  },
];

/** Three theme cards. Switching is instant, everywhere, and remembered on this browser. */
export function ThemePicker({ initial, initialAccent }: { initial: Theme; initialAccent: Accent }) {
  const [theme, setTheme] = useState<Theme>(initial);
  const [accent, setAccent] = useState<Accent>(initialAccent);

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
          const [win, panel, line, mono, text] = o.swatch;
          // Dark and Bright previews show the chosen colour; Focus has none.
          const tint = o.id === "focus" ? mono : ACCENTS[accent][o.id];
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
                <rect x="56" y="14" width="40" height="3" rx="1.5" fill={tint} />
                <rect x="56" y="24" width="72" height="3" rx="1.5" fill={text} opacity="0.55" />
                <rect x="62" y="32" width="56" height="3" rx="1.5" fill={text} opacity="0.4" />
                <rect x="62" y="40" width="64" height="3" rx="1.5" fill={text} opacity="0.4" />
                <rect x="56" y="48" width="30" height="3" rx="1.5" fill={text} opacity="0.55" />
                <rect x="132" y="11" width="16" height="8" rx={o.square ? 1 : 4} fill={tint} />
              </svg>
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink">{o.label}</span>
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

      <div className="mt-3 flex flex-col gap-2.5">
        <h3 className="text-sm font-medium text-ink">Color</h3>
        <div role="radiogroup" aria-label="Color" className="flex flex-wrap gap-2.5">
          {(Object.keys(ACCENTS) as Accent[]).map((id) => {
            const selected = accent === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={ACCENTS[id].label}
                title={ACCENTS[id].label}
                data-testid={`accent-${id}`}
                onClick={() => {
                  setAccent(id);
                  applyAccent(id);
                }}
                className={`grid h-8 w-8 place-items-center rounded-full ring-offset-2 ring-offset-night transition ${
                  selected ? "ring-2 ring-neutral-200" : "hover:scale-110"
                }`}
                style={{ background: ACCENTS[id][theme === "bright" ? "bright" : "dark"] }}
              >
                {selected && (
                  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden>
                    <path
                      d="M3.5 8.5l3 3 6-7"
                      fill="none"
                      stroke="rgb(0 0 0 / 0.65)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
        {theme === "focus" && (
          <p className="text-xs text-neutral-500">Focus stays black and white.</p>
        )}
      </div>
    </section>
  );
}
