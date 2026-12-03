import { LIMITS, projectRoom } from "@paircode/protocol";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 p-8">
      <h1 className="text-4xl font-semibold tracking-tight">PairCode</h1>
      <p className="text-muted-foreground">
        Open a project by link and edit the same files together in real time.
      </p>
      <p className="rounded-lg border border-border p-4 font-mono text-sm">
        Phase 0 scaffold · example room <code>{projectRoom("demo")}</code> · up to{" "}
        {LIMITS.maxEditorsPerRoom} editors per room
      </p>
    </main>
  );
}
