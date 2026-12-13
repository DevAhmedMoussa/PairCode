/** Which runner (if any) handles a file, by extension. Shared by the Run button and tests. */
export type Runnable = "python" | "javascript" | "typescript";

export function runnableFor(path: string): Runnable | null {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  switch (ext) {
    case ".py":
      return "python";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".ts":
    case ".mts":
    case ".cts":
      return "typescript";
    default:
      return null;
  }
}

/** Monaco marker range for a diagnostic (1-based lines, 0-based columns in, 1-based out). */
export function markerRange(
  d: { line: number; col: number; endLine?: number | null; endCol?: number | null },
  lineCount: number,
  lineLength: (line: number) => number,
  wordEnd: (line: number, column: number) => number | null,
): { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } {
  const line = Math.min(Math.max(d.line, 1), lineCount);
  const maxCol = lineLength(line) + 1;
  const startColumn = Math.min(d.col + 1, maxCol);
  if (d.endLine && d.endCol != null && d.endLine >= line) {
    const endLine = Math.min(d.endLine, lineCount);
    const endColumn = Math.min(d.endCol + 1, lineLength(endLine) + 1);
    if (endLine > line || endColumn > startColumn) {
      return { startLineNumber: line, startColumn, endLineNumber: endLine, endColumn };
    }
  }
  // No end given: underline the word there, or at least one character.
  const end = wordEnd(line, startColumn) ?? startColumn + 1;
  return {
    startLineNumber: line,
    startColumn,
    endLineNumber: line,
    endColumn: Math.max(end, startColumn + 1),
  };
}
