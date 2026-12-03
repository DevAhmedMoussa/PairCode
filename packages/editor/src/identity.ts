import type { AwarenessUser } from "@paircode/protocol";

/** Cursor colours: distinct hues, all readable with white label text. */
export const CURSOR_COLORS = [
  "#e11d48",
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#4f46e5",
  "#65a30d",
  "#ea580c",
] as const;

const ADJECTIVES: [string, ...string[]] = [
  "Swift",
  "Calm",
  "Brave",
  "Clever",
  "Bright",
  "Quiet",
  "Bold",
  "Keen",
];
const ANIMALS: [string, ...string[]] = [
  "Otter",
  "Falcon",
  "Lynx",
  "Panda",
  "Heron",
  "Fox",
  "Koala",
  "Orca",
];

function pick<T>(items: readonly [T, ...T[]], random: () => number): T {
  return items[Math.floor(random() * items.length)] ?? items[0];
}

/** Phase 1 has no accounts: each browser tab gets a generated name and colour. */
export function randomIdentity(random: () => number = Math.random): AwarenessUser {
  return {
    id: `anon-${Math.floor(random() * 1e9).toString(36)}`,
    name: `${pick(ADJECTIVES, random)} ${pick(ANIMALS, random)}`,
    avatarUrl: "",
    color: pick(CURSOR_COLORS, random),
  };
}
