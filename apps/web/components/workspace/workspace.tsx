"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Role } from "@paircode/protocol";
import { compileTypeScript, setupMonaco } from "@/lib/monaco/setup";
import { runnableFor } from "@/lib/runner/languages";
import { watchPythonDiagnostics } from "@/lib/runner/python-diagnostics";
import { RunController } from "@/lib/runner/run-controller";
import { acquireSandbox } from "@/lib/runner/shared-sandbox";
import { GithubController } from "@/lib/collab/github-controller";
import { WorkspaceController, type WorkspaceState } from "@/lib/collab/workspace-controller";
import { DiffView } from "./diff-view";
import { FileTree } from "./file-tree";
import { GithubPanel } from "./github-panel";
import { GithubMark, Icon } from "./icons";
import { Notices } from "./notices";
import { PresenceBar } from "./presence-bar";
import { PanelButtons, ReviewPanel, useReview } from "./review-panel";
import { RunButton, RunPanel, useRun } from "./run-panel";
import { Breadcrumb } from "./breadcrumb";
import { DEFAULT_SIZES, LIMITS, Resizer, clamp, usePanelSizes } from "./resizer";
import { StatusBar } from "./status-bar";
import { TabsBar } from "./tabs-bar";

const noSubscribe = () => () => {};

function subscribeResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function useWindowWidth(): number {
  return useSyncExternalStore(
    subscribeResize,
    () => window.innerWidth,
    () => 1440,
  );
}

function useWorkspace(c: WorkspaceController | null): WorkspaceState | null {
  return useSyncExternalStore(
    c ? c.subscribe : noSubscribe,
    () => (c ? c.getState() : null),
    () => null,
  );
}

/** Side panels (comments, history, chat) and the diff view, once the controller exists. */
function Review(props: {
  controller: WorkspaceController;
  state: WorkspaceState;
  role: Role;
  slot: "buttons" | "panel" | "diff";
}) {
  const { controller, state, role, slot } = props;
  const review = useReview(controller.review);
  const readOnly = role === "VIEWER";
  const path = controller.pathOf(review.fileId);
  if (slot === "buttons") {
    return (
      <>
        <PanelButtons review={controller.review} state={review} />
        <a
          href={`/api/projects/${controller.projectId}/export`}
          download
          title="Download the project as a zip (saved state)"
          aria-label="Export"
          className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-neutral-400 ring-1 ring-hl/[0.06] transition-colors hover:bg-hl/[0.05] hover:text-neutral-100"
        >
          <Icon name="download" size={13} className="text-azure" />
          <span className="hidden @2xl:inline">Export</span>
        </a>
      </>
    );
  }
  if (slot === "diff") {
    return review.diff && path ? (
      <DiffView controller={controller} diff={review.diff} path={path} readOnly={readOnly} />
    ) : null;
  }
  return (
    <ReviewPanel
      review={controller.review}
      state={review}
      readOnly={readOnly}
      selfUserId={state.selfUserId}
      isOwner={role === "OWNER"}
      filePath={path}
    />
  );
}

/** Run button (top bar) and terminal (right of the editor, once something runs). ADR 0008. */
function Runner(props: {
  controller: WorkspaceController;
  run: RunController;
  state: WorkspaceState;
  slot: "button" | "panel";
  width?: number;
  maxWidth?: number;
  onResize?: (width: number) => void;
}) {
  const { controller, run, state, slot } = props;
  const runState = useRun(run);
  if (slot === "panel") {
    if (!runState.open) return null;
    const width = props.width ?? DEFAULT_SIZES.terminal;
    return (
      <>
        <Resizer
          label="Resize terminal"
          value={width}
          min={LIMITS.terminal.min}
          max={props.maxWidth ?? LIMITS.terminal.max}
          defaultValue={DEFAULT_SIZES.terminal}
          direction="left"
          onChange={(w) => props.onResize?.(w)}
        />
        <RunPanel run={run} state={runState} width={width} />
      </>
    );
  }
  const path = state.activeId ? controller.pathOf(state.activeId) : null;
  return (
    <RunButton
      run={run}
      state={runState}
      disabled={!path || !runnableFor(path)}
      onRun={() => runActive(controller, run)}
    />
  );
}

function runActive(controller: WorkspaceController, run: RunController): void {
  const fileId = controller.getState().activeId;
  const path = fileId ? controller.pathOf(fileId) : null;
  const text = controller.session?.activeText();
  if (fileId && path && text != null) void run.run({ fileId, path, text });
}

type View = "files" | "github";

/** The icon rail on the far left: what the left panel shows, plus project settings. */
function ActivityRail(props: {
  view: View;
  onView: (view: View) => void;
  projectId: string;
  repoLinked: boolean;
}) {
  const item = (view: View, label: string, icon: ReactNode, tint: string) => {
    const active = props.view === view;
    return (
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        title={label}
        data-testid={`rail-${view}`}
        onClick={() => props.onView(view)}
        className={`relative grid h-9 w-9 place-items-center rounded-xl transition-colors ${
          active
            ? `${tint} bg-hl/[0.07] ring-1 ring-hl/[0.08]`
            : "text-neutral-500 hover:bg-hl/[0.04] hover:text-neutral-200"
        }`}
      >
        {active && (
          <span
            aria-hidden
            className="absolute top-2 -left-2 h-5 w-[3px] rounded-full bg-current"
          />
        )}
        {icon}
      </button>
    );
  };
  return (
    <nav aria-label="Views" className="flex w-11 shrink-0 flex-col items-center gap-1.5 pt-1 pb-2">
      {item("files", "Explorer", <Icon name="files" size={18} />, "text-sky-400")}
      {item(
        "github",
        "GitHub",
        <>
          <GithubMark size={17} />
          {props.repoLinked && (
            <span
              aria-hidden
              className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-lagoon ring-2 ring-night"
            />
          )}
        </>,
        "text-violet",
      )}
      <a
        href={`/p/${props.projectId}/settings`}
        aria-label="Project settings"
        title="Project settings"
        className="mt-auto grid h-9 w-9 place-items-center rounded-xl text-neutral-500 transition-colors hover:bg-hl/[0.04] hover:text-neutral-200"
      >
        <Icon name="settings" size={18} />
      </a>
    </nav>
  );
}

/** The project page: file tree, tabs, editor, presence and follow mode. */
export default function Workspace(props: { projectId: string; role: Role; projectName?: string }) {
  const { projectId, role } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<WorkspaceController | null>(null);
  const [run, setRun] = useState<RunController | null>(null);
  const state = useWorkspace(controller);
  const readOnly = role === "VIEWER";
  const [sizes, setSize] = usePanelSizes();
  const github = useMemo(
    () => (controller ? new GithubController(projectId, controller) : null),
    [controller, projectId],
  );
  const githubState = useSyncExternalStore(
    github ? github.subscribe : noSubscribe,
    () => github?.getState() ?? null,
    () => null,
  );
  useEffect(() => {
    void github?.refresh(); // for the rail's "repository connected" dot
  }, [github]);
  // Back from GitHub's consent page: open the GitHub view and say how it went.
  const [view, setView] = useState<View>(() =>
    new URLSearchParams(window.location.search).has("github") ? "github" : "files",
  );
  useEffect(() => {
    if (!controller) return;
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("github");
    if (!outcome) return;
    url.searchParams.delete("github");
    window.history.replaceState(null, "", url);
    if (outcome === "connected") controller.showToast("GitHub connected");
    else if (outcome === "denied") controller.showToast("GitHub access wasn't granted");
    else controller.showToast("Couldn't connect GitHub. Try again.");
  }, [controller]);
  const windowWidth = useWindowWidth();
  // Clamp at render too: a saved layout from a wider screen must not squeeze the editor.
  const filesMax = Math.min(LIMITS.files.max, windowWidth * 0.4);
  const filesWidth = clamp(sizes.files, LIMITS.files.min, filesMax);
  const terminalMax = Math.min(
    LIMITS.terminal.max,
    windowWidth - filesWidth - LIMITS.editorMin - 56, // 44 px rail + seams
  );
  const terminalWidth = clamp(sizes.terminal, LIMITS.terminal.min, terminalMax);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const monaco = setupMonaco();
    const c = new WorkspaceController(projectId, readOnly, monaco, container);
    setController(c);
    void c.start();
    // Code runner and Python diagnostics share one sandbox iframe (ADR 0008).
    const sandbox = acquireSandbox();
    const runner = new RunController(monaco, sandbox.sandbox, compileTypeScript);
    setRun(runner);
    const stopDiagnostics = watchPythonDiagnostics(monaco, sandbox.sandbox);
    c.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () =>
      runActive(c, runner),
    );
    // Exposed for manual and automated (Playwright) checks.
    (window as unknown as { __paircode?: unknown }).__paircode = c;
    return () => {
      runner.cancel();
      stopDiagnostics();
      sandbox.release();
      setRun(null);
      c.destroy();
      setController(null);
    };
  }, [projectId, readOnly]);

  return (
    <div className="flex h-full flex-col text-neutral-200">
      <div className="flex min-h-0 flex-1">
        <ActivityRail
          view={view}
          onView={setView}
          projectId={projectId}
          repoLinked={Boolean(githubState?.status?.repo)}
        />
        {/* One frame: the panes meet at hairline seams instead of floating as cards. */}
        <div className="flex min-w-0 flex-1 overflow-hidden rounded-tl-lg border-t border-l border-hl/[0.07] bg-night-2">
          <aside
            className="flex shrink-0 flex-col bg-night-2"
            style={{ width: filesWidth }}
            aria-label="Files"
          >
            {controller && state && view === "files" && (
              <FileTree controller={controller} state={state} readOnly={readOnly} />
            )}
            {github && view === "github" && (
              <GithubPanel github={github} projectName={props.projectName ?? "project"} />
            )}
          </aside>
          <Resizer
            label="Resize files"
            value={filesWidth}
            min={LIMITS.files.min}
            max={filesMax}
            defaultValue={DEFAULT_SIZES.files}
            direction="right"
            onChange={(w) => setSize("files", w)}
          />
          <main className="@container flex min-w-0 flex-1 flex-col bg-night-2">
            {controller && state && (
              <>
                <PresenceBar controller={controller} state={state} readOnly={readOnly}>
                  {run && <Runner controller={controller} run={run} state={state} slot="button" />}
                  <Review controller={controller} state={state} role={role} slot="buttons" />
                </PresenceBar>
                {state.blocked && (
                  <div className="bg-red-950 px-4 py-2 text-sm text-red-200" role="alert">
                    {state.blocked} Reload to retry.
                  </div>
                )}
                <TabsBar controller={controller} state={state} />
                <Breadcrumb controller={controller} state={state} />
              </>
            )}
            <div className="relative min-h-0 flex-1">
              <div ref={containerRef} className="absolute inset-0" data-testid="editor" />
              {controller && state && (
                <Review controller={controller} state={state} role={role} slot="diff" />
              )}
              {state && state.tabs.length === 0 && (
                <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-neutral-500">
                  {state.entries.length === 0 ? "Loading…" : "Open a file from the tree"}
                </p>
              )}
            </div>
          </main>
          {controller && run && state && (
            <Runner
              controller={controller}
              run={run}
              state={state}
              slot="panel"
              width={terminalWidth}
              maxWidth={terminalMax}
              onResize={(w) => setSize("terminal", w)}
            />
          )}
          {controller && state && (
            <Review controller={controller} state={state} role={role} slot="panel" />
          )}
        </div>
      </div>
      {controller && state && (
        <StatusBar
          controller={controller}
          state={state}
          branch={githubState?.status?.repo?.branch ?? null}
        />
      )}
      {controller && state && <Notices controller={controller} state={state} />}
    </div>
  );
}
