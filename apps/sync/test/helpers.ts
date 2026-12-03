import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

export type TestClient = {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
  destroy: () => void;
};

/** A real y-websocket client (the same provider the browser uses) running in Node. */
export function connectClient(port: number, room: string, connect = true): TestClient {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${port}`, room, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    disableBc: true,
    connect,
  });
  return {
    doc,
    text: doc.getText("content"),
    provider,
    destroy: () => {
      provider.destroy();
      doc.destroy();
    },
  };
}

export function waitForSynced(client: TestClient): Promise<void> {
  if (client.provider.synced) return Promise.resolve();
  return new Promise((resolve) => {
    const onSync = (synced: boolean) => {
      if (!synced) return;
      client.provider.off("sync", onSync);
      resolve();
    };
    client.provider.on("sync", onSync);
  });
}

export async function waitFor(
  check: () => boolean,
  { timeoutMs = 3000, intervalMs = 5 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

let roomCounter = 0;
/** A fresh, valid room name per test. */
export function uniqueRoom(): string {
  roomCounter += 1;
  return `file:t${process.pid}_${roomCounter}`;
}
