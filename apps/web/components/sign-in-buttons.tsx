import { signInAsDevUser, signInWithGitHub } from "@/app/actions";
import { DEV_USERS, devLoginEnabled } from "@/lib/server/dev-login";

export function SignInButtons({ redirectTo = "/dashboard" }: { redirectTo?: string }) {
  return (
    <div className="flex flex-col gap-3">
      <form action={signInWithGitHub}>
        <input type="hidden" name="redirectTo" value={redirectTo} />
        <button className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
          Sign in with GitHub
        </button>
      </form>
      {devLoginEnabled() && (
        <div className="rounded-lg border border-dashed border-border p-3">
          <p className="mb-2 text-xs text-muted-foreground">
            Dev login (AUTH_DEV_LOGIN=true, never in production)
          </p>
          <div className="flex gap-2">
            {DEV_USERS.map((u) => (
              <form key={u.key} action={signInAsDevUser}>
                <input type="hidden" name="user" value={u.key} />
                <input type="hidden" name="redirectTo" value={redirectTo} />
                <button className="rounded-md border border-border px-3 py-1 text-sm">
                  {u.name}
                </button>
              </form>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
