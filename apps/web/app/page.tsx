import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { Logo } from "@/components/brand";
import { SignInButtons } from "@/components/sign-in-buttons";
import { TwoCursorHeadline } from "@/components/two-cursor-headline";

type Props = { searchParams: Promise<{ next?: string }> };

const STEPS = ["Create a project", "Send the invite link", "Type together"];

export default async function HomePage({ searchParams }: Props) {
  const { next } = await searchParams;
  const redirectTo = next?.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
  const session = await auth();
  if (session?.user?.id) redirect(redirectTo);

  return (
    <div className="flex min-h-screen flex-col">
      {/* Tells Google the site's name is "PairCode" (not the host name). */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "WebSite",
            name: "PairCode",
            alternateName: "Pair Code",
            url: "https://paircode-web.onrender.com/",
          }),
        }}
      />
      <header className="px-6 py-5 sm:px-10">
        <Logo href="/" />
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center gap-10 px-6 py-12 sm:px-16">
        <TwoCursorHeadline />
        <div className="flex max-w-xl flex-col gap-8">
          <p className="text-lg leading-relaxed text-ink-soft sm:text-xl">
            Send a friend a link and write the same code at the same time. You see each
            other&rsquo;s cursors as you type, run Python and JavaScript right in the browser, and
            nothing is lost if your Wi-Fi drops.
          </p>
          <SignInButtons redirectTo={redirectTo} />
        </div>
      </main>
      <footer className="border-t border-border px-6 py-5 sm:px-10">
        <ol className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-ink-soft">
          {STEPS.map((step, i) => (
            <li key={step} className="flex items-center gap-3">
              {i > 0 && <span aria-hidden>→</span>}
              {step}
            </li>
          ))}
        </ol>
      </footer>
    </div>
  );
}
