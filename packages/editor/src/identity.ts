import { CURSOR_COLORS, type AwarenessUser } from "@paircode/protocol";

// Re-exported so editor code and tests keep one import site.
export { CURSOR_COLORS };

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
