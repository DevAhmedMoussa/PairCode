import Link from "next/link";
import type { ReactNode } from "react";
import { SignOutButton } from "./sign-out-button";

export function AppHeader({
  name,
  children,
}: {
  name: string | null | undefined;
  children?: ReactNode;
}) {
  return (
    <header className="flex items-center justify-between border-b border-border px-6 py-3">
      <div className="flex items-center gap-4">
        <Link href="/dashboard" className="font-semibold">
          PairCode
        </Link>
        {children}
      </div>
      <div className="flex items-center gap-4 text-sm">
        <span>{name}</span>
        <SignOutButton />
      </div>
    </header>
  );
}
