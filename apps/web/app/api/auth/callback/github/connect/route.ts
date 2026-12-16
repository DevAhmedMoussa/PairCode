import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/server/db";
import { completeConnect } from "@/lib/server/github";
import { requireUserId } from "@/lib/server/http";
import { HttpError } from "@/lib/server/projects";
import { CALLBACK_PATH, STATE_COOKIE, callbackUrl, safeReturnTo } from "@/app/api/github/oauth";

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** GitHub sends the browser back here with a code; the state cookie proves we asked. */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const [state = "", returnTo] = (req.cookies.get(STATE_COOKIE)?.value ?? "").split(/\.(.*)/s);
  const back = new URL(safeReturnTo(returnTo), callbackUrl(req));
  let outcome = "connected";
  try {
    const userId = await requireUserId();
    const code = url.searchParams.get("code");
    const given = url.searchParams.get("state") ?? "";
    if (!code || !state || !same(state, given)) throw new HttpError(400, "bad state");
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
