"use client";

import { useEffect, useState } from "react";

const LINES = [
  { text: "Two cursors.", who: "you", color: "var(--coral)", speed: 85 },
  { text: "One file.", who: "a friend", color: "var(--lagoon)", speed: 120 },
] as const;

/**
 * The landing headline, typed by two people at once: the coral cursor writes the first
 * line while the lagoon cursor writes the second, at their own speeds, the way two
 * people type in the same file in PairCode. Static for reduced-motion users.
 */
export function TwoCursorHeadline() {
  const [typed, setTyped] = useState<number[]>(LINES.map((l) => l.text.length));

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Clear the lines on the next frame, then let both cursors type.
    const reset = requestAnimationFrame(() => setTyped(LINES.map(() => 0)));
    const timers = LINES.map((line, i) => {
      let n = 0;
      return window.setInterval(
        () => {
          n = Math.min(n + 1, line.text.length);
          setTyped((prev) => prev.map((v, j) => (j === i ? n : v)));
        },
        line.speed + i * 15,
      );
    });
    const stop = window.setTimeout(() => timers.forEach(clearInterval), 2500);
    return () => {
      cancelAnimationFrame(reset);
      timers.forEach(clearInterval);
      clearTimeout(stop);
    };
  }, []);

  return (
    <h1 className="font-display text-[clamp(3.2rem,11vw,8.5rem)] leading-[0.9] font-extrabold tracking-[-0.055em] text-ink">
      <span className="sr-only">Two cursors. One file.</span>
      {LINES.map((line, i) => (
        <span key={line.text} className="relative block whitespace-nowrap" aria-hidden>
          {/* Line numbers: the headline is a file two people are editing. */}
          <span className="absolute top-1/2 -left-[1.1em] -translate-y-1/2 font-mono text-[0.13em] font-normal tracking-normal text-ink-soft/60 select-none max-sm:hidden">
            {i + 1}
          </span>
          {line.text.slice(0, typed[i])}
          <span className="relative inline-block align-baseline">
            <span className="pc-caret" style={{ backgroundColor: line.color }} />
            <span
              className={`pc-flag absolute left-[0.05em] text-[clamp(0.65rem,1.4vw,0.85rem)] tracking-normal ${
                // First cursor's flag above it, second's below: they never cover the text.
                i === 0 ? "-top-[0.2em] -translate-y-full" : "top-[0.95em]"
              }`}
              style={{ backgroundColor: line.color }}
            >
              {line.who}
            </span>
          </span>
          {/* Keep the line's width stable while it is being typed. */}
          <span className="invisible">{line.text.slice(typed[i])}</span>
        </span>
      ))}
    </h1>
  );
}
