import WebSocket from "ws";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { MessageType, SyncStep, TIMINGS } from "@paircode/protocol";

/**
 * A simulated editor: a real Y.Doc speaking the same y-websocket protocol as the browser
 * (handshake, updates, reconnect with exponential backoff and jitter), without Monaco.
 *
 * Load-balancing is client-side: each client starts on one instance and, when its
 * connection drops, retries the next one in the list. That is what nginx does for browsers
 * in docker compose, without putting a proxy (and its CPU) inside the measurement.
 */
export class SimClient {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("content");
  private ws: WebSocket | null = null;
  private urlIndex: number;
  private attempts = 0;
  private stopped = false;
  private droppedAt: number | null = null;
  synced = false;
  typed = 0;
  readonly reconnectMs: number[] = [];

  constructor(
    private readonly urls: string[],
    startUrl: number,
    private readonly room: string,
    private readonly token: () => Promise<string>,
    /** The character this client types: lets the final check count every client's edits. */
    readonly letter: string,
  ) {
    this.urlIndex = startUrl % urls.length;
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return; // came from the server
      if (this.ws?.readyState !== WebSocket.OPEN) return; // resent by the next handshake
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MessageType.sync);
      syncProtocol.writeUpdate(encoder, update);
      this.ws.send(encoding.toUint8Array(encoder));
    });
  }

  async connect(): Promise<void> {
    if (this.stopped) return;
    const url = `${this.urls[this.urlIndex]}/${encodeURIComponent(this.room)}?token=${await this.token()}`;
    const ws = new WebSocket(url);
    ws.binaryType = "nodebuffer";
    this.ws = ws;

    ws.on("open", () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MessageType.sync);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      ws.send(encoding.toUint8Array(encoder));
    });
    ws.on("message", (data: Buffer) => this.receive(ws, new Uint8Array(data)));
    ws.on("error", () => undefined); // "close" follows
    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      if (this.stopped) return;
      this.droppedAt ??= performance.now();
      this.urlIndex = (this.urlIndex + 1) % this.urls.length;
      // Same policy as the browser: 500 ms doubling to 10 s, with jitter.
      const base = Math.min(TIMINGS.reconnectMaxMs, TIMINGS.reconnectMinMs * 2 ** this.attempts);
      this.attempts += 1;
      setTimeout(() => void this.connect(), base / 2 + Math.random() * (base / 2));
    });
  }

  private receive(ws: WebSocket, data: Uint8Array): void {
    const decoder = decoding.createDecoder(data);
    if (decoding.readVarUint(decoder) !== MessageType.sync) return; // awareness etc.
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MessageType.sync);
    const step = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
    if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder));
    if (step === SyncStep.step2 && !this.synced) {
      this.synced = true;
      this.attempts = 0;
      if (this.droppedAt !== null) {
        this.reconnectMs.push(performance.now() - this.droppedAt);
        this.droppedAt = null;
      }
    }
  }

  /** Types one character at a random position. Returns the struct id it creates. */
  type(): { client: number; clock: number } {
    const clock = Y.getState(this.doc.store, this.doc.clientID);
    this.text.insert(Math.floor(Math.random() * (this.text.length + 1)), this.letter);
    this.typed += 1;
    return { client: this.doc.clientID, clock };
  }

  /** Still waiting to reconnect (for the chaos test's "within 5 s" check). */
  get disconnected(): boolean {
    return this.droppedAt !== null;
  }

  close(): void {
    this.stopped = true;
    this.ws?.close();
    this.doc.destroy();
  }
}
