"use client";

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { GithubController, GithubState } from "@/lib/collab/github-controller";
import { GithubMark, Icon } from "./icons";

function useGithub(c: GithubController): GithubState {
  return useSyncExternalStore(c.subscribe, c.getState, c.getState);
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 px-3 py-3">
      <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

const field =
  "w-full rounded-lg bg-hl/[0.03] px-2.5 py-1.5 text-xs text-neutral-100 ring-1 ring-hl/[0.08] outline-none placeholder:text-neutral-600 focus:ring-violet/60";

/** The project's GitHub repository: connect one, then push and pull (ADR 0009). */
export function GithubPanel(props: { github: GithubController; projectName: string }) {
  const { github, projectName } = props;
  const state = useGithub(github);
  const { status, busy, error } = state;

  useEffect(() => {
    void github.refresh();
  }, [github]);

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm" data-testid="github-panel">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-hl/[0.06] px-3">
        <span className="flex items-center gap-2 text-[13px] font-semibold text-neutral-100">
          <span className="grid h-5 w-5 place-items-center rounded-md bg-violet/15 text-violet">
            <GithubMark size={12} />
          </span>
          GitHub
        </span>
        <button
          type="button"
          aria-label="Refresh"
          title="Refresh"
          onClick={() => void github.refresh()}
          className="grid h-6 w-6 place-items-center rounded-md text-neutral-400 hover:bg-hl/[0.07] hover:text-neutral-100"
        >
          <Icon name="refresh" size={14} className={busy === "load" ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && (
          <p
            role="alert"
            className="mx-3 mt-3 rounded-lg bg-rose/10 px-3 py-2 text-xs leading-5 text-rose ring-1 ring-rose/25"
          >
            {error}
          </p>
        )}
        {!status ? (
          error ? (
            <button
              type="button"
              onClick={() => void github.refresh()}
              className="mx-3 mt-3 rounded-lg border border-hl/10 px-3 py-1.5 text-xs text-neutral-200 hover:bg-hl/[0.05]"
            >
              Try again
            </button>
          ) : (
            <p className="px-3 py-4 text-xs text-neutral-500">Loading…</p>
          )
        ) : !status.configured ? (
          <Section title="Not set up">
            <p className="text-xs leading-5 text-neutral-400">
              This server has no GitHub OAuth app. Set <code>AUTH_GITHUB_ID</code> and{" "}
              <code>AUTH_GITHUB_SECRET</code> to enable pushing and pulling.
            </p>
          </Section>
        ) : !status.account ? (
          <ConnectAccount github={github} />
        ) : !status.repo ? (
          status.canConnect ? (
            <ChooseRepo github={github} state={state} projectName={projectName} />
          ) : (
            <Section title="Repository">
              <p className="text-xs leading-5 text-neutral-400">
                The project owner hasn&apos;t connected a repository yet.
              </p>
            </Section>
          )
        ) : (
          <Connected github={github} state={state} />
        )}
        {status?.account && (
          <p className="flex items-center gap-1.5 px-3 pt-2 pb-4 text-[11px] text-neutral-500">
            <GithubMark size={11} />
            GitHub: @{status.account.login}
            <button
              type="button"
              onClick={() => void github.disconnectAccount()}
              className="ml-auto text-neutral-500 underline-offset-2 hover:text-neutral-300 hover:underline"
            >
              Disconnect
            </button>
          </p>
        )}
      </div>
    </div>
  );
}

function ConnectAccount({ github }: { github: GithubController }) {
  return (
    <div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-violet/25 to-azure/10 text-neutral-100 ring-1 ring-hl/10">
        <GithubMark size={24} />
      </span>
      <p className="text-[13px] font-medium text-neutral-100">Push and pull with GitHub</p>
      <p className="text-xs leading-5 text-neutral-400">
        Connect your GitHub account to save this project to a repository, or bring in changes made
        there. Signing in stays read-only.
      </p>
      <a
        href={github.connectUrl()}
        data-testid="github-connect"
        className="mt-1 flex items-center gap-2 rounded-lg bg-neutral-100 px-3.5 py-1.5 text-xs font-semibold text-night shadow-sm transition hover:bg-neutral-50"
      >
        <GithubMark size={14} />
        Connect GitHub
      </a>
    </div>
  );
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100) || "paircode-project"
  );
}

function ChooseRepo(props: { github: GithubController; state: GithubState; projectName: string }) {
  const { github, state, projectName } = props;
  const [name, setName] = useState(() => slug(projectName));
  const [isPrivate, setPrivate] = useState(true);
  const [query, setQuery] = useState("");
  const busy = state.busy !== null;

  useEffect(() => {
    if (state.repos === null) void github.loadRepos();
  }, [github, state.repos]);

  const repos = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (state.repos ?? []).filter((r) => `${r.owner}/${r.name}`.toLowerCase().includes(q));
  }, [state.repos, query]);

  return (
    <>
      <Section title="New repository">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void github.create(name.trim(), isPrivate);
          }}
        >
          <input
            aria-label="Repository name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={field}
          />
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-neutral-400">
              <input
                type="checkbox"
                checked={isPrivate}
                onChange={(e) => setPrivate(e.target.checked)}
                className="accent-[var(--lagoon)]"
              />
              Private
            </label>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="ml-auto flex items-center gap-1.5 rounded-lg bg-violet/20 px-3 py-1 text-xs font-semibold text-violet ring-1 ring-violet/30 transition hover:bg-violet/30 disabled:opacity-50"
            >
              <Icon name="plus" size={12} />
              {state.busy === "connect" ? "Creating…" : "Create & connect"}
            </button>
          </div>
        </form>
      </Section>
      <div className="mx-3 border-t border-hl/[0.05]" />
      <Section title="Or connect an existing one">
        <label className="relative">
          <Icon
            name="search"
            size={13}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-500"
          />
          <input
            aria-label="Search your repositories"
            placeholder="Search your repositories"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${field} pl-8`}
          />
        </label>
        {state.repos === null ? (
          <p className="text-xs text-neutral-500">Loading your repositories…</p>
        ) : repos.length === 0 ? (
          <p className="text-xs text-neutral-500">No repositories match.</p>
        ) : (
          <ul className="-mx-1 flex flex-col">
            {repos.slice(0, 50).map((r) => (
              <li key={`${r.owner}/${r.name}`}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void github.connect(r.owner, r.name)}
                  className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-hl/[0.05] disabled:opacity-50"
                >
                  <Icon
                    name={r.private ? "lock" : "branch"}
                    size={13}
                    className={r.private ? "text-amber" : "text-neutral-500"}
                  />
                  <span className="min-w-0 truncate">
                    <span className="text-neutral-500">{r.owner}/</span>
                    <span className="text-neutral-100">{r.name}</span>
                  </span>
                  <span className="ml-auto shrink-0 text-[10px] text-neutral-600 group-hover:text-sky-400">
                    Connect
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function Connected({ github, state }: { github: GithubController; state: GithubState }) {
  const status = state.status;
  const [message, setMessage] = useState("");
  if (!status?.repo) return null;
  const { repo } = status;
  const busy = state.busy !== null;
  return (
    <>
      <div className="m-3 rounded-xl bg-gradient-to-br from-violet/[0.12] via-transparent to-azure/[0.08] p-3 ring-1 ring-hl/[0.07]">
        <a
          href={repo.url}
          target="_blank"
          rel="noreferrer"
          className="group flex items-center gap-2 text-[13px] font-medium text-neutral-100"
          data-testid="github-repo"
        >
          <GithubMark size={15} />
          <span className="min-w-0 truncate">
            <span className="text-neutral-400">{repo.owner}/</span>
            {repo.name}
          </span>
          <Icon
            name="external"
            size={12}
            className="text-neutral-500 group-hover:text-neutral-200"
          />
        </a>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="flex items-center gap-1 rounded-md bg-violet/15 px-1.5 py-0.5 font-mono text-violet">
            <Icon name="branch" size={11} />
            {repo.branch}
          </span>
          {repo.syncedSha ? (
            <span className="flex items-center gap-1 text-neutral-400">
              <Icon name="check" size={11} className="text-sky-400" />
              Synced {repo.syncedSha.slice(0, 7)} · {ago(repo.syncedAt)}
            </span>
          ) : (
            <span className="text-amber">Not synced yet</span>
          )}
        </div>
      </div>
      {status.canSync ? (
        <Section title="Commit">
          <textarea
            aria-label="Commit message"
            placeholder="What changed?"
            rows={2}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className={`${field} resize-none leading-5`}
          />
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="github-push"
              disabled={busy}
              onClick={() => {
                void github.push(message).then(() => {
                  if (!github.getState().error) setMessage("");
                });
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-lagoon px-3 py-1.5 text-xs font-semibold text-on-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] transition hover:brightness-110 disabled:opacity-50"
            >
              <Icon name="push" size={13} />
              {state.busy === "push" ? "Pushing…" : "Push"}
            </button>
            <button
              type="button"
              data-testid="github-pull"
              disabled={busy}
              onClick={() => void github.pull()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-azure/15 px-3 py-1.5 text-xs font-semibold text-azure ring-1 ring-azure/25 transition hover:bg-azure/25 disabled:opacity-50"
            >
              <Icon name="pull" size={13} />
              {state.busy === "pull" ? "Pulling…" : "Pull"}
            </button>
          </div>
          <p className="text-[11px] leading-4 text-neutral-500">
            Push saves every file as one commit. Pull replaces files that changed on GitHub.
          </p>
          {state.last && (
            <p className="flex items-center gap-1.5 text-[11px] text-neutral-300">
              <Icon name="check" size={12} className="text-sky-400" />
              {state.last.url ? (
                <a
                  href={state.last.url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  {state.last.text}
                </a>
              ) : (
                state.last.text
              )}
            </p>
          )}
        </Section>
      ) : (
        <p className="px-3 text-xs text-neutral-500">
          Viewers can see the repository but not push.
        </p>
      )}
      {status.canConnect && (
        <div className="px-3 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  `Disconnect ${repo.owner}/${repo.name}? Nothing on GitHub is deleted.`,
                )
              ) {
                void github.disconnectRepo();
              }
            }}
            className="text-[11px] text-neutral-500 hover:text-rose"
          >
            Disconnect repository
          </button>
        </div>
      )}
    </>
  );
}
