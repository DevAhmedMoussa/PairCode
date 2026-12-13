import Link from "next/link";

/** The wordmark: "pair", a coral caret, "code". */
export function Logo({
  tone = "ink",
  href = "/dashboard",
}: {
  tone?: "ink" | "chalk";
  href?: string;
}) {
  return (
    <Link
      href={href}
      aria-label="PairCode home"
      className={`font-display text-xl font-extrabold tracking-[-0.04em] ${tone === "ink" ? "text-ink" : "text-chalk"}`}
    >
      pair
      <span className="pc-caret bg-coral" aria-hidden />
      <span className={tone === "ink" ? "text-ink-soft" : "text-neutral-400"}>code</span>
    </Link>
  );
}

/** A person's name tag, shaped like the label on their cursor in the editor. */
export function CursorFlag({
  name,
  color,
  className = "",
}: {
  name: string;
  color: string;
  className?: string;
}) {
  return (
    <span className={`pc-flag ${className}`} style={{ backgroundColor: color }}>
      {name}
    </span>
  );
}
