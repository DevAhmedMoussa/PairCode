import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/server/db";
import { completeConnect } from "@/lib/server/github";
import { requireUserId } from "@/lib/server/http";
import { HttpError } from "@/lib/server/projects";
import { CALLBACK_PATH, STATE_COOKIE, callbackUrl, readStateCookie, safeReturnTo } from "./oauth";

/**
 * GitHub returning from "Connect GitHub" (the state already matched the cookie, see
 * isConnectCallback): trade the code for a token, then go back to the project.
 */
export async function connectCallback(req: NextRequest): Promise<Response> {
  const url = new URL(req.url);
  const { returnTo } = readStateCookie(req.cookies.get(STATE_COOKIE)?.value);
  const back = new URL(safeReturnTo(returnTo), callbackUrl(req));
  let outcome = "connected";
  try {
    const userId = await requireUserId();
    const code = url.searchParams.get("code");
    if (!code) throw new HttpError(400, "no code");
    await completeConnect(db(), userId, code, callbackUrl(req));
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    outcome = url.searchParams.get("error") === "access_denied" ? "denied" : "error";
  }
  back.searchParams.set("github", outcome);
  const res = NextResponse.redirect(back);
  res.cookies.delete({ name: STATE_COOKIE, path: CALLBACK_PATH });
  return res;
}
