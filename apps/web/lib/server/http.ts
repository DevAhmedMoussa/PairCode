import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { auth } from "@/auth";
import { isSameOrigin } from "./origin";
import { HttpError } from "./projects";

/** The signed-in user's id, or a 401. */
export async function requireUserId(): Promise<string> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) throw new HttpError(401, "Sign in first");
  return id;
}

export function assertSameOrigin(req: Request): void {
  if (!isSameOrigin(req)) throw new HttpError(403, "Cross-origin request refused");
}

export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "Expected a JSON body");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid input");
  return parsed.data;
}

/** Wraps a route handler: same-origin check, HttpError -> JSON response, no stack traces leaked. */
export function route<A extends unknown[]>(
  handler: (req: Request, ...args: A) => Promise<Response>,
) {
  return async (req: Request, ...args: A): Promise<Response> => {
    try {
      assertSameOrigin(req);
      return await handler(req, ...args);
    } catch (err) {
      if (err instanceof HttpError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      console.error(err);
      if (isSchemaBehind(err)) {
        // The web deploy is ahead of the database: the sync service applies migrations
        // when it starts (ADR 0007), and hasn't yet (or its deploy failed).
        return NextResponse.json(
          { error: "The database is being updated. Try again in a minute." },
          { status: 503 },
        );
      }
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  };
}

/** Prisma's "table / column does not exist": a migration hasn't been applied. */
export function isSchemaBehind(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "P2021" || code === "P2022";
}

export function syncSecret(): string {
  const secret = process.env.SYNC_JWT_SECRET ?? "";
  if (secret.length < 32) throw new Error("SYNC_JWT_SECRET must be set and at least 32 characters");
  return secret;
}
