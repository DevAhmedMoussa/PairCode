import { CodeSandbox } from "./sandbox-client";

/**
 * One sandbox iframe per page, shared by the runner and Python diagnostics. Created on
 * first use; removed (with every worker inside it) when the last user releases it.
 */
let shared: CodeSandbox | null = null;
let users = 0;

export function acquireSandbox(): { sandbox: () => CodeSandbox; release: () => void } {
  users++;
  let released = false;
  return {
    sandbox: () => (shared ??= new CodeSandbox()),
    release: () => {
      if (released) return;
      released = true;
      if (--users === 0 && shared) {
        shared.destroy();
        shared = null;
      }
    },
  };
}
