import { auth } from "@/auth";
import { AcceptInviteButton } from "@/components/accept-invite-button";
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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-8">
      {!invite ? (
        <p className="text-muted-foreground">
          This invite link is invalid, expired or has been revoked.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold">Join “{invite.project.name}”</h1>
            <p className="text-muted-foreground">
              You’ve been invited as {invite.role === "VIEWER" ? "a viewer" : "an editor"}.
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
  );
}
