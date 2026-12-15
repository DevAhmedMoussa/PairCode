import { auth } from "@/auth";
import { AcceptInviteButton } from "@/components/accept-invite-button";
import { Logo } from "@/components/brand";
import { SignInButtons } from "@/components/sign-in-buttons";
import { db } from "@/lib/server/db";
import { describeInvite } from "@/lib/server/projects";

type Props = { params: Promise<{ token: string }> };

export const metadata = { title: "Invite · PairCode" };

export default async function InvitePage({ params }: Props) {
  const { token } = await params;
  const invite = await describeInvite(db(), token);
  const session = await auth();

  return (
    <div className="flex min-h-screen flex-col">
      <header className="px-6 py-5 sm:px-10">
        <Logo href="/" />
      </header>
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-8 px-6 pb-24">
        {!invite ? (
          <div className="flex flex-col gap-3">
            <h1 className="font-display text-4xl font-extrabold tracking-[-0.04em] text-ink">
              This invite doesn&rsquo;t work.
            </h1>
            <p className="text-ink-soft">
              It may have expired, been used up, or been revoked. Ask the project owner for a new
              link.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-3">
              <p className="font-mono text-sm text-ink-soft">you&rsquo;re invited to</p>
              <h1 className="font-display text-5xl leading-[0.95] font-extrabold tracking-[-0.045em] break-words text-ink">
                {invite.project.name}
              </h1>
              <p className="text-ink-soft">
                You&rsquo;ll join as{" "}
                {invite.role === "VIEWER" ? (
                  <>
                    <span className="pc-flag bg-butter text-night">viewer</span>: you can watch,
                    follow and comment.
                  </>
                ) : (
                  <>
                    <span className="pc-flag bg-lagoon text-on-accent">editor</span>: you can edit
                    every file.
                  </>
                )}
              </p>
            </div>
            {session?.user?.id ? (
              <AcceptInviteButton token={token} />
            ) : (
              <SignInButtons redirectTo={`/invite/${token}`} />
            )}
          </>
        )}
      </main>
    </div>
  );
}
