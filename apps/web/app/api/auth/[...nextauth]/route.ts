import type { NextRequest } from "next/server";
import { handlers } from "@/auth";
import { connectCallback } from "@/app/api/github/connect-callback";
import { STATE_COOKIE, isConnectCallback } from "@/app/api/github/oauth";

/**
 * Auth.js, except GitHub's return from "Connect GitHub": it shares the sign-in callback URL
 * (ADR 0009) and is recognised by its state matching our Connect cookie.
 */
export function GET(req: NextRequest): Promise<Response> {
  if (isConnectCallback(new URL(req.url), req.cookies.get(STATE_COOKIE)?.value)) {
    return connectCallback(req);
  }
  return handlers.GET(req);
}

export const { POST } = handlers;
