import type { ReactNode } from "react";
import { CursorFlag, Logo } from "./brand";
import { SignOutButton } from "./sign-out-button";

/** Top bar: wordmark, breadcrumbs (children), and you, as your cursor flag. */
export function AppHeader({
  name,
  color,
  tone = "chalk",
  children,
}: {
  name: string | null | undefined;
  color: string;
  tone?: "chalk" | "night";
  children?: ReactNode;
}) {
  const night = tone === "night";
  return (
    <header
      className={`flex h-14 shrink-0 items-center justify-between gap-4 px-5 ${
        night ? "border-b border-night-line bg-night-2 text-neutral-200" : "text-ink"
      }`}
    >
      <nav className="flex min-w-0 items-center gap-3 text-sm" aria-label="Breadcrumb">
        <Logo tone={night ? "chalk" : "ink"} />
        {children}
      </nav>
      <div className="flex shrink-0 items-center gap-4 text-sm">
        {name && <CursorFlag name={name} color={color} />}
        <SignOutButton />
      </div>
    </header>
  );
}

/** A "/" between breadcrumb items. */
export function Crumb() {
  return (
    <span aria-hidden className="text-ink-soft/50">
      /
    </span>
  );
}
