"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

/**
 * Panel widths the user dragged, remembered per browser (not per project: a layout is a
 * personal habit). Values are clamped again at render, so a narrower window never hides
 * the editor.
 */
export type PanelSizes = { files: number; terminal: number };

const KEY = "paircode:layout";
export const DEFAULT_SIZES: PanelSizes = { files: 256, terminal: 440 };
export const LIMITS = {
  files: { min: 180, max: 520 },
  terminal: { min: 260, max: 900 },
  /** The editor always keeps at least this much. */
  editorMin: 320,
} as const;

function read(): PanelSizes {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<PanelSizes>;
    return {
      files: typeof saved.files === "number" ? saved.files : DEFAULT_SIZES.files,
      terminal: typeof saved.terminal === "number" ? saved.terminal : DEFAULT_SIZES.terminal,
    };
  } catch {
    return DEFAULT_SIZES;
  }
}

export function usePanelSizes() {
  // The workspace only renders in the browser (ssr: false), so localStorage is there.
  const [sizes, setSizes] = useState<PanelSizes>(read);
  const set = useCallback((key: keyof PanelSizes, value: number) => {
    setSizes((current) => {
      const next = { ...current, [key]: Math.round(value) };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [sizes, set] as const;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * The gap between two panels, which is also the handle: drag it, or focus it and use the
 * arrow keys (Shift for bigger steps); double-click restores the default width.
 * `direction` says which way makes the panel bigger: "right" for a panel on the left of
 * the handle (files), "left" for one on its right (terminal).
 */
export function Resizer(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  direction: "right" | "left";
  onChange: (value: number) => void;
}) {
  const { label, value, min, max, defaultValue, direction, onChange } = props;
  const start = useRef<{ x: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const sign = direction === "right" ? 1 : -1;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, value };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    onChange(clamp(start.current.value + sign * (e.clientX - start.current.x), min, max));
  };
  const stop = () => {
    start.current = null;
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === "ArrowRight") onChange(clamp(value + sign * step, min, max));
    else if (e.key === "ArrowLeft") onChange(clamp(value - sign * step, min, max));
    else if (e.key === "Home") onChange(min);
    else if (e.key === "End") onChange(max);
    else return;
    e.preventDefault();
  };

  // While dragging, keep the resize cursor everywhere and stop text selection.
  useEffect(() => {
    if (!dragging) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={`${label} (drag, or double-click to reset)`}
      data-testid={`resize-${label.split(" ")[1]?.toLowerCase() ?? "panel"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => onChange(clamp(defaultValue, min, max))}
      onKeyDown={onKeyDown}
      // A 1px seam between panes, with a wider invisible grab area around it.
      className="group relative z-10 -mx-[3px] w-[7px] shrink-0 cursor-col-resize touch-none outline-none"
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 left-1/2 -translate-x-1/2 transition-[background-color,width] duration-150 ${
          dragging
            ? "w-[2px] bg-sky-400"
            : "w-px bg-hl/[0.07] group-hover:w-[2px] group-hover:bg-neutral-600 group-focus-visible:w-[2px] group-focus-visible:bg-sky-400"
        }`}
      />
    </div>
  );
}
