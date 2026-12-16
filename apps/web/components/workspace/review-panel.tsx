"use client";

import { Icon, type IconName } from "./icons";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import type { Panel, ReviewController, ReviewState, Thread } from "@/lib/collab/review-controller";
import { Avatar } from "./avatar";

export function useReview(review: ReviewController): ReviewState {
  return useSyncExternalStore(review.subscribe, review.getState, review.getState);
}

const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

const LABELS: Record<Panel, string> = { comments: "Comments", history: "History", chat: "Chat" };
const ICONS: Record<Panel, { name: IconName; tint: string }> = {
  comments: { name: "comment", tint: "text-azure" },
  history: { name: "history", tint: "text-amber" },
  chat: { name: "chat", tint: "text-violet" },
};

/** The buttons that open the side panels (in the presence bar). */
export function PanelButtons(props: { review: ReviewController; state: ReviewState }) {
  const { review, state } = props;
  return (
    <div className="flex shrink-0 items-center gap-0.5" role="tablist" aria-label="Side panels">
      {(Object.keys(LABELS) as Panel[]).map((panel) => (
        <button
          key={panel}
          type="button"
          role="tab"
          aria-label={LABELS[panel]}
          title={LABELS[panel]}
          aria-selected={state.panel === panel}
          data-testid={`panel-${panel}`}
          onClick={() => review.open(panel)}
          className={`relative flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors ${
            state.panel === panel
              ? "bg-hl/[0.08] text-neutral-50"
              : "text-neutral-400 hover:text-neutral-100"
          }`}
        >
          <Icon
            name={ICONS[panel].name}
            size={13}
            className={state.panel === panel ? ICONS[panel].tint : ""}
          />
          {/* Icon-only when the editor is narrow (see the toolbar's @container). */}
          <span className="hidden @2xl:inline">{LABELS[panel]}</span>
          {panel === "chat" && state.unreadChat > 0 && (
            <span
              data-testid="chat-unread"
              className="absolute -top-1.5 -right-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-sky-400 px-1 text-[10px] font-semibold text-night"
            >
              {state.unreadChat > 99 ? "99+" : state.unreadChat}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** The open side panel (if any). */
export function ReviewPanel(props: {
  review: ReviewController;
  state: ReviewState;
  readOnly: boolean;
  selfUserId: string | null;
  isOwner: boolean;
  filePath: string | null;
}) {
  const { review, state } = props;
  if (!state.panel) return null;
  return (
    <aside
      className="flex w-80 shrink-0 flex-col border-l border-hl/[0.07] bg-night-2 text-sm"
      aria-label={LABELS[state.panel]}
      data-testid="review-panel"
    >
      <header className="flex h-9 shrink-0 items-center justify-between pr-2.5 pl-3">
        <h2 className="text-[11px] font-semibold tracking-[0.08em] text-neutral-400 uppercase">
          {LABELS[state.panel]}
        </h2>
        <button
          type="button"
          aria-label="Close panel"
          onClick={() => review.open(null)}
          className="text-neutral-400 hover:text-neutral-100"
        >
          ✕
        </button>
      </header>
      {state.error && (
        <div role="alert" className="flex gap-2 bg-red-950 px-3 py-2 text-xs text-red-200">
          <span className="flex-1">{state.error}</span>
          <button type="button" onClick={() => review.dismissError()}>
            Dismiss
          </button>
        </div>
      )}
      {state.panel === "comments" && <CommentsPanel {...props} />}
      {state.panel === "history" && <HistoryPanel {...props} />}
      {state.panel === "chat" && <ChatPanel {...props} />}
    </aside>
  );
}

function TextForm(props: {
  placeholder: string;
  submitLabel: string;
  maxLength: number;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel?: () => void;
  autoFocus?: boolean;
  testId?: string;
  multiline?: boolean;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await props.onSubmit(text.trim());
    setBusy(false);
    if (ok) setText("");
  };
  const common = {
    value: text,
    maxLength: props.maxLength,
    placeholder: props.placeholder,
    "aria-label": props.placeholder,
    "data-testid": props.testId,
    autoFocus: props.autoFocus,
    className:
      "w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-sm outline-none focus:border-sky-600",
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      {props.multiline ? (
        <textarea
          {...common}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
            if (e.key === "Escape") props.onCancel?.();
          }}
        />
      ) : (
        <input {...common} onChange={(e) => setText(e.target.value)} />
      )}
      <div className="flex justify-end gap-2">
        {props.onCancel && (
          <button
            type="button"
            onClick={props.onCancel}
            className="px-2 py-1 text-neutral-400 hover:text-neutral-100"
          >
            Cancel
          </button>
        )}
        <button
          disabled={busy || !text.trim()}
          className="rounded bg-lagoon px-2.5 py-1 font-medium text-on-accent hover:brightness-110 disabled:opacity-50"
        >
          {props.submitLabel}
        </button>
      </div>
    </form>
  );
}

// ---------- comments ----------

function CommentsPanel(props: {
  review: ReviewController;
  state: ReviewState;
  selfUserId: string | null;
  readOnly: boolean;
  isOwner: boolean;
  filePath: string | null;
}) {
  const { review, state, filePath } = props;
  if (!state.fileId || !filePath) {
    return <p className="p-3 text-neutral-500">Open a file to see its comments.</p>;
  }
  const threads = review.threads();
  const resolved = review.resolvedCount();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-neutral-800 px-3 py-2 text-xs">
        <span className="truncate font-mono text-neutral-400">{filePath}</span>
        <button
          type="button"
          data-testid="add-comment"
          onClick={() => review.startComment()}
          title="Comment on the current line (Ctrl+Alt+M)"
          className="ml-auto shrink-0 rounded border border-neutral-700 px-2 py-0.5 hover:border-neutral-500"
        >
          + Comment
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {state.draftLine !== null && (
          <div className="rounded-md border border-sky-700 p-2" data-testid="comment-draft">
            <p className="mb-1.5 text-xs text-neutral-400">New comment on line {state.draftLine}</p>
            <TextForm
              multiline
              autoFocus
              testId="comment-input"
              placeholder="Write a comment"
              submitLabel="Comment"
              maxLength={4000}
              onSubmit={(text) => review.addComment(text)}
              onCancel={() => review.cancelDraft()}
            />
          </div>
        )}
        {threads.length === 0 && state.draftLine === null && (
          <p className="text-neutral-500">
            Nothing on this file. <kbd className="font-mono text-neutral-400">Ctrl+Alt+M</kbd> to
            comment on a line.
          </p>
        )}
        {threads.map((thread) => (
          <ThreadView key={thread.root.id} thread={thread} {...props} />
        ))}
      </div>
      {resolved > 0 && (
        <label className="flex items-center gap-2 border-t border-neutral-800 px-3 py-2 text-xs text-neutral-400">
          <input
            type="checkbox"
            checked={state.showResolved}
            onChange={(e) => review.setShowResolved(e.target.checked)}
          />
          Show {resolved} resolved
        </label>
      )}
    </div>
  );
}

function ThreadView(props: {
  review: ReviewController;
  thread: Thread;
  selfUserId: string | null;
  readOnly: boolean;
  isOwner: boolean;
}) {
  const { review, thread, selfUserId, readOnly, isOwner } = props;
  const [replying, setReplying] = useState(false);
  const { root } = thread;
  const canResolve = root.author.id === selfUserId || !readOnly;
  return (
    <article
      data-testid="comment-thread"
      data-line={thread.line ?? ""}
      className={`rounded-md border border-neutral-800 p-2 ${root.resolved ? "opacity-60" : ""}`}
    >
      <div className="mb-1 flex items-center gap-2 text-xs">
        <button
          type="button"
          data-testid="comment-line"
          disabled={thread.line === null}
          onClick={() => thread.line !== null && review.focusLine(thread.line)}
          className="rounded bg-neutral-800 px-1.5 font-mono hover:bg-neutral-700"
        >
          {thread.line === null ? "line ?" : `line ${thread.line}`}
        </button>
        {root.resolved && <span className="text-emerald-400">resolved</span>}
        {canResolve && (
          <button
            type="button"
            onClick={() => void review.updateComment(root.id, { resolved: !root.resolved })}
            className="ml-auto text-neutral-400 hover:text-neutral-100"
          >
            {root.resolved ? "Reopen" : "Resolve"}
          </button>
        )}
      </div>
      {[root, ...thread.replies].map((c) => (
        <div key={c.id} className="flex gap-2 py-1">
          <Avatar user={{ ...c.author, avatarUrl: c.author.avatarUrl ?? "" }} size={20} />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-neutral-400">
              <strong className="text-neutral-200">{c.author.name}</strong> · {time(c.createdAt)}
              {c.editedAt && " · edited"}
            </p>
            <p className="break-words whitespace-pre-wrap" data-testid="comment-body">
              {c.body}
            </p>
            {(c.author.id === selfUserId || isOwner) && (
              <button
                type="button"
                onClick={() => void review.deleteComment(c.id)}
                className="text-xs text-neutral-500 hover:text-red-400"
              >
                Delete
              </button>
            )}
          </div>
        </div>
      ))}
      {replying ? (
        <TextForm
          multiline
          autoFocus
          placeholder="Reply"
          submitLabel="Reply"
          maxLength={4000}
          onSubmit={async (text) => {
            const ok = await review.reply(root.id, text);
            if (ok) setReplying(false);
            return ok;
          }}
          onCancel={() => setReplying(false)}
        />
      ) : (
        <button
          type="button"
          onClick={() => setReplying(true)}
          className="text-xs text-sky-400 hover:text-sky-300"
        >
          Reply
        </button>
      )}
    </article>
  );
}

// ---------- history ----------

function HistoryPanel(props: {
  review: ReviewController;
  state: ReviewState;
  readOnly: boolean;
  filePath: string | null;
}) {
  const { review, state, readOnly, filePath } = props;
  if (!state.fileId || !filePath) {
    return <p className="p-3 text-neutral-500">Open a file to see its history.</p>;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-neutral-800 p-3 text-xs">
        <p className="truncate font-mono text-neutral-400">{filePath}</p>
        <p className="text-neutral-500">
          Saved versions: taken automatically while people edit, plus named ones. The last
          half-second of typing may not be saved yet.
        </p>
        {!readOnly && (
          <TextForm
            testId="version-label"
            placeholder="Name this version"
            submitLabel="Save version"
            maxLength={80}
            onSubmit={(label) => review.nameVersion(label)}
          />
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {state.versions.length === 0 && <li className="p-3 text-neutral-500">No versions yet.</li>}
        {state.versions.map((v) => (
          <li key={v.id}>
            <button
              type="button"
              data-testid="version"
              onClick={() => void review.openDiff(v.id)}
              className="flex w-full flex-col items-start gap-0.5 border-b border-neutral-800 px-3 py-2 text-left hover:bg-neutral-800/60"
            >
              <span className={v.label ? "font-medium" : "text-neutral-300"}>
                {v.label ?? "Automatic snapshot"}
              </span>
              <span className="text-xs text-neutral-500">
                {time(v.createdAt)}
                {v.createdBy && ` · ${v.createdBy.name}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- chat ----------

function ChatPanel(props: {
  review: ReviewController;
  state: ReviewState;
  selfUserId: string | null;
}) {
  const { review, state, selfUserId } = props;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* column-reverse keeps the newest message in view */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto p-3">
        <ol className="space-y-2" aria-label="Messages" data-testid="chat-messages">
          {state.chat.length === 0 && <li className="text-neutral-500">Say hello 👋</li>}
          {state.chat.map((m) => (
            <li key={m.id} className="flex gap-2" data-testid="chat-message">
              <Avatar user={{ ...m.author, avatarUrl: m.author.avatarUrl ?? "" }} size={20} />
              <div className="min-w-0">
                <p className="text-xs text-neutral-400">
                  <strong className="text-neutral-200">
                    {m.author.id === selfUserId ? "You" : m.author.name}
                  </strong>{" "}
                  · {time(m.createdAt)}
                </p>
                <p className="break-words whitespace-pre-wrap">{m.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="border-t border-neutral-800 p-3">
        <TextForm
          testId="chat-input"
          placeholder="Message everyone"
          submitLabel="Send"
          maxLength={2000}
          onSubmit={(body) => review.sendChat(body)}
        />
      </div>
    </div>
  );
}
