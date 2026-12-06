import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { SignInButtons } from "@/components/sign-in-buttons";

type Props = { searchParams: Promise<{ next?: string }> };

export default async function HomePage({ searchParams }: Props) {
  const { next } = await searchParams;
  const redirectTo = next?.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  const session = await auth();
  if (session?.user?.id) redirect(redirectTo);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-4xl font-semibold tracking-tight">PairCode</h1>
        <p className="text-muted-foreground">
          Open a project by link and edit the same files together in real time.
        </p>
      </div>
      <SignInButtons redirectTo={redirectTo} />
    </main>
  );
}
