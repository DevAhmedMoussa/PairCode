/**
 * Small file-type marks for the tree, tabs and breadcrumb. Pure presentation: a tinted
 * rounded square with a short label, so they stay crisp at 14 px without an icon font.
 */

type Mark = { label: string; bg: string; fg: string };

const MARKS: Record<string, Mark> = {
  ts: { label: "TS", bg: "#3178c6", fg: "#ffffff" },
  tsx: { label: "TSX", bg: "#3178c6", fg: "#ffffff" },
  js: { label: "JS", bg: "#f0d841", fg: "#1d1d1d" },
  jsx: { label: "JSX", bg: "#f0d841", fg: "#1d1d1d" },
  mjs: { label: "JS", bg: "#f0d841", fg: "#1d1d1d" },
  py: { label: "PY", bg: "#3d6fa3", fg: "#ffd94a" },
  json: { label: "{}", bg: "#3a3f46", fg: "#f5c26b" },
  md: { label: "MD", bg: "#3a3f46", fg: "#d8dce1" },
  html: { label: "<>", bg: "#e5603a", fg: "#ffffff" },
  css: { label: "#", bg: "#7b61d9", fg: "#ffffff" },
  java: { label: "J", bg: "#c4543a", fg: "#ffffff" },
  c: { label: "C", bg: "#5a6fae", fg: "#ffffff" },
  cpp: { label: "C++", bg: "#5a6fae", fg: "#ffffff" },
  go: { label: "GO", bg: "#2aa7c9", fg: "#ffffff" },
  rs: { label: "RS", bg: "#b7522e", fg: "#ffffff" },
  sql: { label: "SQL", bg: "#3a3f46", fg: "#7dd3c0" },
  sh: { label: "$", bg: "#3a3f46", fg: "#a6e3a1" },
  yml: { label: "Y", bg: "#3a3f46", fg: "#f5a97f" },
  yaml: { label: "Y", bg: "#3a3f46", fg: "#f5a97f" },
  txt: { label: "≡", bg: "#3a3f46", fg: "#b6bcc4" },
};

export function extensionOf(path: string): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The file type's mark colour (for small dots), or null for unknown types. */
export function markColor(path: string): string | null {
  const mark = MARKS[extensionOf(path)];
  if (!mark) return null;
  return mark.bg === "#3a3f46" ? mark.fg : mark.bg;
}

export function FileIcon({ path }: { path: string }) {
  const mark = MARKS[extensionOf(path)];
  if (!mark) {
    return (
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        aria-hidden
        className="shrink-0 text-neutral-500"
      >
        <path
          d="M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <span
      aria-hidden
      className="grid h-3.5 min-w-3.5 shrink-0 place-items-center rounded-[4px] px-[2px] font-sans text-[7px] leading-none font-bold tracking-tight"
      style={{ background: mark.bg, color: mark.fg }}
    >
      {mark.label}
    </span>
  );
}

export function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden
      className="shrink-0 text-sky-400/80"
    >
      {open ? (
        <path
          d="M1.75 4.25a1 1 0 0 1 1-1h3.1l1.4 1.5h5a1 1 0 0 1 1 1v.75H4.6a1 1 0 0 0-.95.68L1.75 12.5z M3.65 6.68a1 1 0 0 1 .95-.68h9.9l-1.8 6.25a1 1 0 0 1-.96.75H1.75z"
          fill="currentColor"
          fillOpacity="0.22"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M1.75 4.25a1 1 0 0 1 1-1h3.1l1.4 1.5h5.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z"
          fill="currentColor"
          fillOpacity="0.22"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}
