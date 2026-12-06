import NextAuth, { type NextAuthConfig } from "next-auth";
import GitHub from "next-auth/providers/github";
import Credentials from "next-auth/providers/credentials";
import { colorForGithubId } from "@/lib/colors";
import { db } from "@/lib/server/db";
import { devLoginEnabled, findDevUser } from "@/lib/server/dev-login";

type Identity = { githubId: number; name: string; avatarUrl: string | null; color?: string };

/** Creates or refreshes our User row for a sign-in and returns its id. */
async function upsertUser(identity: Identity): Promise<string> {
  const user = await db().user.upsert({
    where: { githubId: identity.githubId },
    update: { name: identity.name, avatarUrl: identity.avatarUrl },
    create: {
      githubId: identity.githubId,
      name: identity.name,
      avatarUrl: identity.avatarUrl,
      color: identity.color ?? colorForGithubId(identity.githubId),
    },
    select: { id: true },
  });
  return user.id;
}

const providers: NextAuthConfig["providers"] = [GitHub];
if (devLoginEnabled()) {
  providers.push(
    Credentials({
      id: "dev",
      name: "Dev user",
      credentials: { user: { label: "User", type: "text" } },
      authorize: async (credentials) => {
        const dev = findDevUser(credentials?.user);
        if (!dev) return null;
        const id = await upsertUser({
          githubId: dev.githubId,
          name: dev.name,
          avatarUrl: null,
          color: dev.color,
        });
        return { id, name: dev.name };
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers,
  // Sessions live in a signed, encrypted cookie: no session tables needed.
  session: { strategy: "jwt" },
  pages: { signIn: "/" },
  callbacks: {
    async jwt({ token, user, account, profile }) {
      if (account?.provider === "github" && profile) {
        const githubId = Number(profile.id);
        if (!Number.isSafeInteger(githubId)) throw new Error("unexpected GitHub profile id");
        token.uid = await upsertUser({
          githubId,
          name: (profile.name as string | null) ?? (profile.login as string),
          avatarUrl: (profile.avatar_url as string | null) ?? null,
        });
      } else if (account?.provider === "dev" && user?.id) {
        token.uid = user.id;
      }
      return token;
    },
    session({ session, token }) {
      if (typeof token.uid === "string") session.user.id = token.uid;
      return session;
    },
  },
});
