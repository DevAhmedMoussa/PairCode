import { db } from "./db";

/** The signed-in user's cursor colour (not in the session cookie). */
export async function userColor(userId: string): Promise<string> {
  const user = await db().user.findUnique({ where: { id: userId }, select: { color: true } });
  return user?.color && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#ff5a6e";
}
