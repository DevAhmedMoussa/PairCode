import { NextResponse } from "next/server";
import { authorizeUrl, newOAuthState } from "@/lib/server/github";
import { requireUserId, route } from "@/lib/server/http";
import { CALLBACK_PATH, STATE_COOKIE, callbackUrl, safeReturnTo } from "../oauth";

/** "Connect GitHub": asks GitHub for repository access (ADR 0009). Browser navigation. */
export const GET = route(async (req) => {
  await requireUserId();
  const returnTo = safeReturnTo(new URL(req.url).searchParams.get("returnTo"));
  const state = newOAuthState();
  const res = NextResponse.redirect(authorizeUrl(state, callbackUrl(req)));
  res.cookies.set(STATE_COOKIE, `${state}.${returnTo}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: CALLBACK_PATH,
    maxAge: 600,
  });
  return res;
});
