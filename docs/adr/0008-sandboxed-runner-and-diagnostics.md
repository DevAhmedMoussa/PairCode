# ADR 0008: Running code safely, and real diagnostics

Date: 2026-12-13 · Status: accepted

## Context

The owner asked for two things the editor didn't do:

- **Red squiggles**, like any code editor. For example, `cout<<"hi";` in a `.py` file should be flagged.
- **Running code.** This is the spec's first stretch phase ("runner service"), and it raises the question of where the danger is.

### Where the danger is, even with people you invited

Granting someone edit access means trusting them with **text**. Running the code means letting that text **act with the power of whatever runs it**. That is a lot more power, and the risks don't depend on whether your friend is honest:

1. **Server-side execution would expose every user, not just your project.** A runner on our server could read its environment: the database URL, `SYNC_JWT_SECRET` (enough to forge access to any project) and `AUTH_SECRET` (enough to sign in as anyone). It could also read or delete every other user's data, mine cryptocurrency or send spam on our bill and our IP address, and probe our private network. Your trust in your friend doesn't extend to the hundreds of strangers on the same server, and one of them only needs to create their own project to get a runner.
2. **The author and the person pressing Run are different people.** Your friend writes the code; you press Run. Anything it does, it does as you: with your browser session, your cookies, your access to every project you belong to.
3. **The code can change between reading and running.** In a live editor, the 200 lines you reviewed can gain a line 201 while you reach for the button. A compromised account (a stolen GitHub session, a leaked invite link) looks exactly like your friend.
4. **Ordinary bugs.** An infinite loop, or printing a gigabyte, shouldn't freeze your tab or anyone else's.

So the rule is the same as for any website that runs code it didn't write: **assume the code is hostile, and make sure there is nothing worth stealing within its reach.**

## Decisions

**Code runs in the browser of the person who presses Run, never on our server.** Python runs in [Pyodide](https://pyodide.org) (CPython compiled to WebAssembly), and JavaScript runs natively. TypeScript is first compiled to JavaScript by Monaco's TypeScript service.

- Our server never executes user code, so risk 1 disappears: nothing on the server is in reach.
- It also costs nothing to host, which matters on Render's free plan. A server-side runner would need isolated sandboxes (gVisor or Firecracker), which free hosting doesn't offer.

**The browser sandbox has three walls** ([sandbox route](../../apps/web/app/runner/sandbox/route.ts)), against risk 2:

1. **An iframe with `sandbox="allow-scripts"` and no `allow-same-origin`.** The browser gives it a unique, opaque ("null") origin. Code inside can't read our cookies, local storage or IndexedDB, and can't touch the editor's page (`parent.document` throws). It can't open pop-ups or navigate the tab.
2. **A Content-Security-Policy on that page.** Network access is limited to the Pyodide files on the CDN and our `/runner/` assets, so `fetch("/api/…")`, WebSockets and requests to any other host are blocked by the browser. Even if a request got through, it would come from origin `null` without cookies, and our API refuses mutations from foreign origins.
3. **A Web Worker per run, inside the iframe.** User code never runs on a page's main thread, so an infinite loop can't freeze the editor. Each run gets a fresh worker, so no state leaks between runs. The worker is killed after 10 seconds, and output is capped at 1 MB.

**The person who presses Run sees what will run.** The run uses exactly the text in your editor at that moment, and the output panel names the file it came from. (Risk 3 can't be removed in a live editor, but the walls above mean a malicious line can only waste a few seconds of your CPU.)

**What can't be sandboxed in the browser, and isn't attempted:**

- reading keyboard input (`input()`) during a run: it needs cross-origin isolation headers, so it is left for later;
- C, C++, Java, Go and Rust: no small, safe in-browser toolchain exists for them yet. A future server-side runner would need the isolation described in risk 1.

**Diagnostics:**

- **TypeScript and JavaScript:** Monaco's built-in TypeScript language service, in its own worker (it loads only once a `.ts` or `.js` file is open). Every file is its own module, and types assume a Web Worker, which is where the code runs. JavaScript files are type-checked too (`checkJs`), so `cout<<"hi"` in a `.js` file reports `Cannot find name 'cout'`.
- **Python:** [pyflakes](https://pypi.org/project/pyflakes/) running in Pyodide, in a separate worker inside the same sandbox. pyflakes only parses the code and never executes it, but it is third-party code, so it gets the same walls. Its wheel is served from our `/runner/` path, pinned, rather than downloaded from PyPI at run time. `cout<<"hi";` is _valid Python syntax_ (a left shift with a semicolon), so a pure syntax check would miss it; pyflakes reports `undefined name 'cout'`.
- Each person's browser computes its own diagnostics. Nothing is stored or synced.
- **Other languages** (C++, Java, Go, Rust…) keep syntax colouring only. Real diagnostics for them need language servers (clangd, gopls…), which are a server-side project.

## Consequences

- The first Python run or check downloads Pyodide (about 10 MB, cached by the browser afterwards).
- Output is visible only to the person who ran the code. Sharing it (the spec's "shared terminal") is a later step.
- Security tests in Playwright check that code in the sandbox can't call our API, can't read the editor page, and gets stopped by the timeout.
