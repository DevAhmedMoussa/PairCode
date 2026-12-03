"use client";

import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { bindEditor, randomIdentity, readRemoteUser } from "@paircode/editor";
import { DEMO_FILE_ID, TIMINGS, fileRoom, type AwarenessUser } from "@paircode/protocol";
import { setupMonaco } from "@/lib/monaco/setup";
import { syncUrl } from "@/lib/sync-url";

type Status = "connecting" | "connected" | "disconnected";
type Peer = AwarenessUser & { clientId: number; isSelf: boolean };

const INITIAL_TEXT = `// Welcome to PairCode. Open this page in a second window and type in both.
function greet(name: string): string {
  return \`Hello, \${name}!\`;
}
`;

/** Keeps a generated identity per browser tab (no accounts until Phase 2). */
function tabIdentity(): AwarenessUser {
  const key = "paircode:identity";
  const saved = sessionStorage.getItem(key);
  if (saved) {
    const user = readRemoteUser({ user: JSON.parse(saved) as unknown });
    if (user) return user;
  }
  const user = randomIdentity();
  sessionStorage.setItem(key, JSON.stringify(user));
  return user;
}

export default function CollaborativeEditor() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [peers, setPeers] = useState<Peer[]>([]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const monaco = setupMonaco();
    const user = tabIdentity();
    const doc = new Y.Doc();
    const text = doc.getText("content");
    const room = fileRoom(DEMO_FILE_ID);
    const provider = new WebsocketProvider(syncUrl(), room, doc, {
      maxBackoffTime: TIMINGS.reconnectMaxMs,
    });

    const editor = monaco.editor.create(container, {
      value: "",
      language: "typescript",
      theme: "vs-dark",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      padding: { top: 24 },
    });

    const binding = bindEditor({
      editor,
      doc,
      text,
      awareness: provider.awareness,
      user,
      fileId: DEMO_FILE_ID,
    });

    // Seed the demo text once, only if the server's copy turned out to be empty.
    const onSync = (synced: boolean) => {
      if (synced && text.length === 0) text.insert(0, INITIAL_TEXT);
    };
    provider.on("sync", onSync);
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
    refreshPeers();

    // Exposed for manual and automated checks of convergence in the browser.
    (window as unknown as { __paircode?: unknown }).__paircode = { doc, text, provider, editor };

    return () => {
      provider.awareness.off("change", refreshPeers);
      provider.off("sync", onSync);
      binding.destroy();
      editor.dispose();
      provider.destroy();
      doc.destroy();
    };
  }, []);

  return (
    <div className="flex h-screen flex-col bg-[#1e1e1e] text-neutral-200">
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-2">
        <div className="flex items-center gap-3">
          <span className="font-semibold">PairCode</span>
          <span className="font-mono text-xs text-neutral-400">demo.ts</span>
          <span
            className={`rounded px-2 py-0.5 text-xs ${
              status === "connected"
                ? "bg-emerald-900/60 text-emerald-300"
                : "bg-amber-900/60 text-amber-300"
            }`}
          >
            {status}
          </span>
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
      </header>
      <div ref={containerRef} className="min-h-0 flex-1" />
    </div>
  );
}
