/**
 * What someone pastes to join a project: the whole invite link
 * (https://…/invite/{token}) or just the code. Invite codes are 24 random bytes in
 * base64url (32 characters), so anything else is rejected before any request is made.
 * Returns the code, or null.
 */
export function parseInviteCode(input: string): string | null {
  const text = input.trim();
  const fromLink = /\/invite\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/.exec(text)?.[1];
  const code = fromLink ?? text;
  return /^[A-Za-z0-9_-]{32}$/.test(code) ? code : null;
}
