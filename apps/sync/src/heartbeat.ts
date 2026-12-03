import type { WebSocket, WebSocketServer } from "ws";
import { TIMINGS } from "@paircode/protocol";

/**
 * Pings every client each interval and terminates those that missed `maxMissed` pongs in a
 * row (spec: 25 s, 2 missed). Catches dead connections TCP alone would hold open for minutes.
 * Browsers answer pings automatically; page code never sees them.
 */
export function startHeartbeat(
  wss: WebSocketServer,
  intervalMs: number = TIMINGS.heartbeatIntervalMs,
  maxMissed: number = TIMINGS.missedPongsBeforeDrop,
): () => void {
  const missed = new WeakMap<WebSocket, number>();

  wss.on("connection", (socket) => {
    missed.set(socket, 0);
    socket.on("pong", () => missed.set(socket, 0));
  });

  const timer = setInterval(() => {
    for (const socket of wss.clients) {
      const count = missed.get(socket) ?? 0;
      if (count >= maxMissed) {
        socket.terminate();
        continue;
      }
      missed.set(socket, count + 1);
      socket.ping();
    }
  }, intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
