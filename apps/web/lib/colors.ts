import { CURSOR_COLORS } from "@paircode/protocol";

/** Stable cursor colour for a new user, derived from their GitHub id. */
export function colorForGithubId(githubId: number): string {
  const index = Math.abs(githubId) % CURSOR_COLORS.length;
  return CURSOR_COLORS[index] ?? CURSOR_COLORS[0];
}
