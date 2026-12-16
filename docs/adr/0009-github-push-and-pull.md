# 0009: GitHub repositories: connect, push and pull

## Context

People want to keep a project in a GitHub repository: save it there, and bring in changes
made outside PairCode. Sign-in already uses GitHub, but only reads the profile, and sessions
are JWTs with no stored provider token.

## Decision

- **A separate "Connect GitHub" grant.** Sign-in stays read-only. Pushing needs the `repo`
  scope, asked for only by people who use it (`/api/github/connect` → GitHub →
  `/api/auth/callback/github`, with a state cookie). Connect returns to exactly the
  sign-in callback the OAuth app already registers (GitHub refuses sub-paths when an app
  has several callback URLs), so the app's settings never change; the Auth.js route hands
  the request to Connect only when its `state` matches the Connect cookie. The address
  comes from `APP_ORIGIN`/`AUTH_URL` (behind Render's proxy the request URL is the
  container's). The token is sealed with AES-256-GCM, key
  derived from `AUTH_SECRET` by HKDF (`lib/server/secret-box.ts`); a 401 from GitHub
  forgets it.
- **One repository + branch per project** (`ProjectRepo`), chosen by the owner: an
  existing repository they can push to, or a new one (created with GitHub's README so the
  first push has a parent). Editors push and pull with their own token, so GitHub decides
  what each person may do.
- **Push** reads the saved files (as the zip export does) and makes one commit with the Git
  Data API: only files whose git blob id differs are sent; only `syncedPaths` (text files
  the project shared with the repo at the last sync) can be deleted, so files the project
  never held (images, build output) survive. An empty repository gets its first commit
  through the contents API. **Push is refused while the branch has moved since the last
  sync**: nothing on GitHub is overwritten; the user pulls first. The ref update is not
  forced, so a race also ends in "pull first".
- **Pull** downloads the commit's zipball and returns changed files (GitHub's compare API
  since the last sync; everything on a first pull) and files deleted on GitHub. The server
  does not write them: a sync server may hold those documents in memory (ADR 0006). The
  client applies them to the live documents (minimal diffs, like a version restore, so
  open tabs update for everyone), then confirms; only a confirmed pull moves `syncedSha`.

## Consequences

- Push sees saved state, so the client waits ~700 ms before asking (ADR 0003 flushes every
  500 ms).
- Binary files, files over 1 MB and dependency folders are never pulled (same rules as
  import and upload) and never deleted by a push.
- Pull replaces local unpushed edits to files that changed on GitHub; there is no merge.
  Named versions (ADR 0006) remain the safety net.
- Tests run the real logic against Postgres and an in-memory GitHub (test/fake-github.ts).
