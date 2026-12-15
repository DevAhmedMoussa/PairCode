/**
 * The workspace's line icons: 16 px grid, 1.5 px strokes, round caps, currentColor. Kept
 * in one place so every icon shares the same weight.
 */

const PATHS = {
  files:
    "M3 2.75h5l2 2h3a.75.75 0 0 1 .75.75v7.75a.75.75 0 0 1-.75.75H3a.75.75 0 0 1-.75-.75V3.5A.75.75 0 0 1 3 2.75Z M5.5 8.5h5 M5.5 11h3",
  branch:
    "M5 2.75v10.5 M5 9.5c0-2 1.5-2.75 3.5-2.75H10 M11.5 6.75a1.75 1.75 0 1 0 0-.01Z M5 13.25a1.5 1.5 0 1 0 0 .01Z M5 2.75a1.5 1.5 0 1 0 0 .01Z",
  comment:
    "M2.75 4a1.25 1.25 0 0 1 1.25-1.25h8A1.25 1.25 0 0 1 13.25 4v5.5A1.25 1.25 0 0 1 12 10.75H7.5L4.75 13.25v-2.5H4A1.25 1.25 0 0 1 2.75 9.5Z M5.5 5.75h5 M5.5 8h3",
  history: "M2.75 8a5.25 5.25 0 1 0 1.6-3.77 M2.75 2.75v2.5h2.5 M8 5.25V8l1.9 1.4",
  chat: "M3 5.25A2.25 2.25 0 0 1 5.25 3h5.5A2.25 2.25 0 0 1 13 5.25v3.5A2.25 2.25 0 0 1 10.75 11H7l-3 2.25V11.1A2.25 2.25 0 0 1 3 8.75Z M5.75 7h.01 M8 7h.01 M10.25 7h.01",
  download:
    "M8 2.75v7.5 M4.75 7.25 8 10.5l3.25-3.25 M2.75 11v1.25c0 .55.45 1 1 1h8.5c.55 0 1-.45 1-1V11",
  upload:
    "M8 10.5V2.75 M4.75 5.75 8 2.5l3.25 3.25 M2.75 10.5v1.75c0 .55.45 1 1 1h8.5c.55 0 1-.45 1-1V10.5",
  plus: "M8 3.25v9.5 M3.25 8h9.5",
  folderPlus:
    "M2.25 4a1 1 0 0 1 1-1h3.1l1.4 1.5h5a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1Z M8 7v4 M6 9h4",
  settings:
    "M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M8 1.75v1.5 M8 12.75v1.5 M3.58 3.58l1.06 1.06 M11.36 11.36l1.06 1.06 M1.75 8h1.5 M12.75 8h1.5 M3.58 12.42l1.06-1.06 M11.36 4.64l1.06-1.06",
  people:
    "M6 7.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5Z M2 13c.4-2.2 2-3.5 4-3.5s3.6 1.3 4 3.5 M10.5 3a2 2 0 0 1 0 4 M11.75 9.6c1.2.4 2 1.6 2.25 3.4",
  push: "M8 13.25V3.5 M4.5 7 8 3.5 11.5 7 M3 1.75h10",
  pull: "M8 2.75v9.75 M4.5 9 8 12.5 11.5 9 M3 14.25h10",
  external:
    "M9.5 2.75h3.75V6.5 M13.25 2.75 7.5 8.5 M11.5 9.5v3a.75.75 0 0 1-.75.75H3.5a.75.75 0 0 1-.75-.75V5.25a.75.75 0 0 1 .75-.75h3",
  lock: "M4.25 7.25h7.5v6h-7.5Z M5.75 7.25V5.5a2.25 2.25 0 0 1 4.5 0v1.75",
  check: "M3.25 8.5 6.5 11.5l6.25-7",
  refresh: "M13 3.5v3h-3 M12.6 6.5A5 5 0 1 0 13 9",
  terminal: "M2.75 3.25h10.5v9.5H2.75Z M5 6.5 7 8.25 5 10 M8.5 10.25H11",
  search: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z M10.25 10.25l3 3",
  close: "M4 4l8 8 M12 4l-8 8",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 16,
  className = "",
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`shrink-0 ${className}`}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** GitHub's mark (filled). */
export function GithubMark({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden
      className={`shrink-0 ${className}`}
    >
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
      />
    </svg>
  );
}
