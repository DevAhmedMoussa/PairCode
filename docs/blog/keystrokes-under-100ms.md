# How I got remote keystrokes under 100 ms

_PairCode is a real-time collaborative code editor: two or more people type in the same file and see each other's keystrokes live. This post is about the one number that decides whether that feels magical or laggy._

## The target

About 100 ms is where a delay stops feeling instant. So the goal was: **95% of keystrokes appear on everyone else's screen within 100 ms** (p95 < 100 ms), with rooms of 10 people each typing five characters a second.

The path of a keystroke is short on paper. Monaco changes the text, Yjs turns the change into an update of a few bytes, the browser sends it over a WebSocket to a sync server, and the server forwards it to the nine other people in the room. Yjs is a CRDT, so the server never has to decide whose edit comes first: every copy converges on its own. The server is "just" a relay.

## Measuring it honestly

You can't improve what you can't measure, and browser tests don't scale to hundreds of people. So I wrote a load driver: every simulated person holds a **real Yjs document**, types into it, and decodes every update it receives, exactly like a browser would. Latency is measured end to end, from the keystroke on one simulated client until it appears in the documents of all the others.

After every run the driver checks correctness too: every copy identical, every typed character present, and the text in Postgres equal to the live text. A fast server that loses keystrokes isn't fast; it's broken.

Two lessons about measuring came early:

- **Windows lies about sockets.** Every socket write on Windows is unusually expensive, so the servers and the driver run in a Linux container.
- **A busy laptop lies about everything.** My first full battery ran while browser tests were building in the background. Every correctness check passed, but latencies were 5 to 30 times worse. I threw those numbers away and reran on an idle machine.

## The wall at 300 people

The first real runs were disappointing: with only about **300 people** across two server instances, the instances sat at **100% CPU** and p95 was **741 ms**. Seven times over budget.

My guess was Yjs: applying and encoding updates must be expensive. The CPU profile said otherwise. Most of the time went into **`writev`**: the system call that pushes bytes into a socket.

The arithmetic explains it. Each keystroke becomes one WebSocket frame for each of the nine other people in the room. At 300 people typing 5 characters a second, that's about 13,500 frames, and 13,500 system calls, every second. Each one is tiny, but a system call has a fixed cost, and the fixed cost was the whole bill.

## The fix: cork, then uncork at the end of the turn

Node can **cork** a TCP socket: writes pile up in memory until you uncork, then leave in one go. The trick is choosing when to uncork. A timer (say, every 16 ms) would add up to 16 ms of delay to every keystroke, even when the server is idle.

Instead, the server corks a socket on the first write in an event-loop turn, and uncorks it with `setImmediate`, which runs at the end of that same turn:

```ts
let corked = false;
const batchWrites = () => {
  if (corked) return;
  corked = true;
  tcp.cork();
  setImmediate(() => {
    corked = false;
    tcp.uncork();
  });
};
```

The effect adapts to load by itself:

- **When the server is quiet**, a turn handles one message, so the frame leaves immediately. Nothing waits.
- **When it's busy**, one turn handles many incoming messages, and everything headed to the same person leaves in a single write. The busier it gets, the more it saves.

Same test, before and after:

|              | Before | After     |
| ------------ | ------ | --------- |
| Instance CPU | 100%   | 68%       |
| p95 latency  | 741 ms | **13 ms** |

Twelve lines of code, 57 times faster at p95.

## Where it landed

| Sync instances | Concurrent typists with p95 < 100 ms | p95   |
| -------------- | ------------------------------------ | ----- |
| 1              | 600                                  | 87 ms |
| 2              | 500                                  | 52 ms |
| 4              | 400                                  | 32 ms |

The server's own forwarding time stayed at or under **0.5 ms** at p95 in every run. More instances look worse here only because everything (servers, Redis, Postgres and a driver simulating hundreds of people) shares one laptop's 12 threads. At 1,000 simulated people the driver itself fell behind, skipping keystrokes it couldn't send on time, so those numbers measure my laptop rather than the server. I say so in the results instead of hiding the run.

I also killed a server mid-test with no warning. Its 200 clients reconnected to the survivor within **1.7 seconds**, and not a single keystroke was lost.

## A correctness bug caught along the way

Speed is worthless without correctness. While building version history, a named version saved from slightly older data, after a compaction, could become "the latest snapshot" and hide edits the compaction had already folded away. The fix was one rule, applied everywhere: always load the snapshot with the **highest update id**, never the newest row. A regression test pins it.

## What I'd tell someone starting out

1. **Measure end to end, with real clients.** Synthetic pings would have missed both the syscall wall and the snapshot bug.
2. **Profile before guessing.** I'd have spent a week optimising Yjs.
3. **Batch by turn, not by timer.** You get batching under load and zero added delay when idle.
4. **Publish the runs that didn't go well.** The honest numbers are the useful ones.

_Code: [apps/sync/src/connection.ts](../../apps/sync/src/connection.ts). Full results and method: [docs/results.md](../results.md)._
