import Link from "next/link";

/** The wordmark: "pair", a coral caret, "code". */
export function Logo({ href = "/dashboard" }: { href?: string }) {
  return (
    <Link
      href={href}
      aria-label="PairCode home"
      className="font-display text-xl font-extrabold tracking-[-0.04em] text-ink"
    >
      pair
      <span className="pc-caret bg-coral" aria-hidden />
      <span className="text-ink-soft">code</span>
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
