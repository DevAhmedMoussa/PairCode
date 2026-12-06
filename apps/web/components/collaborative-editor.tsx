"use client";

import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { IndexeddbPersistence } from "y-indexeddb";
import { bindEditor, readRemoteUser } from "@paircode/editor";
import { CLOSE_CODES, TIMINGS, fileRoom, type AwarenessUser, type Role } from "@paircode/protocol";
import { setupMonaco } from "@/lib/monaco/setup";
import { syncUrl } from "@/lib/sync-url";

type Status = "connecting" | "connected" | "disconnected";
type Peer = AwarenessUser & { clientId: number; isSelf: boolean };

/** Tokens live 5 minutes; refresh a minute early so reconnects always carry a fresh one. */
const TOKEN_REFRESH_MS = (TIMINGS.wsJwtTtlSeconds - 60) * 1000;

type TokenResponse = { token: string; role: Role; user: AwarenessUser };

async function fetchToken(projectId: string): Promise<TokenResponse | null> {
  const res = await fetch(`/api/projects/${projectId}/ws-token`, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as TokenResponse;
}

export default function CollaborativeEditor(props: {
  projectId: string;
  fileId: string;
  role: Role;
}) {
  const { projectId, fileId } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [cached, setCached] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  const readOnly = props.role === "VIEWER";

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;

    const monaco = setupMonaco();
    const doc = new Y.Doc();
    const text = doc.getText("content");
    const room = fileRoom(fileId);

    // Local cache: content appears from IndexedDB before (or without) the network, and
    // edits made offline are kept across reloads until they reach the server.
    const local = new IndexeddbPersistence(`paircode:${room}`, doc);
    local.on("synced", () => !disposed && setCached(true));

    const provider = new WebsocketProvider(syncUrl(), room, doc, {
      connect: false,
      maxBackoffTime: TIMINGS.reconnectMaxMs,
      params: { token: "" },
    });

    const editor = monaco.editor.create(container, {
      value: "",
      language: "typescript",
      theme: "vs-dark",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      padding: { top: 24 },
      // Comfort only: the sync server is what actually refuses a viewer's edits.
      readOnly,
    });

    let binding: { destroy: () => void } | null = null;

    const refreshToken = async (): Promise<TokenResponse | null> => {
      const result = await fetchToken(projectId);
      if (disposed) return null;
      if (!result) {
        setBlocked("You no longer have access to this project.");
        provider.disconnect();
        return null;
      }
      provider.params = { token: result.token };
      return result;
    };

    // One request gives the token and who we are (the identity the server will enforce):
    // bind the editor with it, then connect.
    const start = async () => {
      const result = await refreshToken();
      if (!result) return;
      binding = bindEditor({
        editor,
        doc,
        text,
        awareness: provider.awareness,
        user: result.user,
        fileId,
      });
      refreshPeers();
      provider.connect();
    };
    const refreshTimer = setInterval(() => void refreshToken(), TOKEN_REFRESH_MS);

    provider.on("connection-close", (event: CloseEvent | null) => {
      if (!event || disposed) return;
      if (event.code === CLOSE_CODES.unauthorized) {
        // Token expired while we were away: get a new one before the next retry.
        void refreshToken();
      } else if (event.code === CLOSE_CODES.forbidden) {
        provider.shouldConnect = false;
        setBlocked(
          "Access to this file was refused (your role may have changed). Reload to retry.",
        );
      }
    });
    provider.on("status", ({ status: s }: { status: Status }) => setStatus(s));

    const refreshPeers = () => {
      const list: Peer[] = [];
      for (const [clientId, state] of provider.awareness.getStates()) {
        const peer = readRemoteUser(state);
        if (peer) list.push({ ...peer, clientId, isSelf: clientId === doc.clientID });
      }
      list.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.clientId - b.clientId);
      setPeers(list);
    };
    provider.awareness.on("change", refreshPeers);
    void start();

    // Exposed for manual and automated checks in the browser.
    (window as unknown as { __paircode?: unknown }).__paircode = {
      doc,
      text,
      provider,
      editor,
      local,
    };

    return () => {
      disposed = true;
      clearInterval(refreshTimer);
      provider.awareness.off("change", refreshPeers);
      binding?.destroy();
      editor.dispose();
      provider.destroy();
      void local.destroy();
      doc.destroy();
    };
  }, [projectId, fileId, readOnly]);

  return (
    <div className="flex h-full flex-col bg-[#1e1e1e] text-neutral-200">
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-mono text-neutral-400">main.ts</span>
          <span
            className={`rounded px-2 py-0.5 ${
              status === "connected"
                ? "bg-emerald-900/60 text-emerald-300"
                : "bg-amber-900/60 text-amber-300"
            }`}
          >
            {status}
          </span>
          {cached && status !== "connected" && (
            <span className="text-neutral-400">showing local copy</span>
          )}
          {readOnly && (
            <span className="rounded bg-neutral-800 px-2 py-0.5 text-neutral-300">view only</span>
          )}
        </div>
        <ul className="flex items-center gap-2" aria-label="People in this file">
          {peers.map((p) => (
            <li
              key={p.clientId}
              className="flex items-center gap-1.5 rounded-full border border-neutral-700 px-2 py-0.5 text-xs"
              title={p.isSelf ? `${p.name} (you)` : p.name}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: p.color }} />
              {p.name}
              {p.isSelf && <span className="text-neutral-500">(you)</span>}
            </li>
          ))}
        </ul>
      </div>
      {blocked && <div className="bg-red-950 px-4 py-2 text-sm text-red-200">{blocked}</div>}
      <div ref={containerRef} className="min-h-0 flex-1" />
    </div>
  );
}
