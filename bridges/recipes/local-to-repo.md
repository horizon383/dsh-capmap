# Recipe: local file → GitHub repository file

This is the orchestration bridge behind the most common gap:
`path@local-file` → `path@repo-file` plus `content`. It is a recipe, not a
bridge: it needs repository coordinates, credentials, and a conflict policy.

## Graph facts it relies on

| step | tool | edge into it | required fields |
|---|---|---|---|
| 1 | `read` | user-provided `file_path` | `file_path` |
| 2 | `join-lines` (bridge) | `read.lines` | — |
| 3 | `text-to-file-content` (bridge) | text | — |
| 4 | `path-scope-map` (bridge) | `read.path` | `root` |
| 5 | `mcp:github.create_or_update_file` | path + content + message + branch + owner + repo | `owner`, `repo`, `path`, `content`, `message`, `branch` |

Today's graph has `read → github.create_or_update_file` only as `type-only`
(`path@local-file` vs `path@repo-file`), and it still misses `owner`, `repo`,
`message`, `branch`, and `content`. The three data bridges close `path` and
`content`; the rest are parameters this recipe supplies.

## Steps

1. **Read.** Call `read` with the user's absolute `file_path`. Capture
   `lines[]`, `path`, `totalLines`.
2. **Join.** `joinLines(read.lines, { trailingNewline: true })`.
   Losses to acknowledge: `read` strips terminators, so CRLF/BOM/final-newline
   are gone. If the file must round-trip byte-exactly, use `join-lines` only for
   LF files or re-read the raw bytes through another path.
3. **Normalize for the destination.** `toFileContent(text, { eol: 'lf',
   finalNewline: 'ensure', stripBom: true })` — GitHub stores the bytes as sent;
   LF is the repository norm.
4. **Map the path.** `toRepoPath(read.path, { root: REPO_CHECKOUT, kind: 'file' })`.
   Fails closed (`outside-root`) when the file is not inside the checkout.
5. **Resolve coordinates.** `owner`, `repo`, `branch` are **not** in the graph;
   they come from configuration. `message` defaults to
   `update <repoPath>`.
6. **Check existence.** Call `mcp:github.get_file_contents` with the same
   `owner/repo/path`. If it exists, keep its `sha` and previous content for
   rollback; if it 404s, this is a create.
7. **Write.** `mcp:github.create_or_update_file` with `owner`, `repo`, `path`,
   `content`, `message`, `branch`, and `sha` when updating. This tool is
   `network` + remote write; it is not `destructive` but it is not undoable
   without the previous blob.
8. **Verify.** `mcp:github.get_file_contents` again; compare the returned
   content bytes with what step 3 produced. Only then report success.

## Failure and rollback

- **Step 4/5 fails**: nothing was written; report the missing coordinate.
- **Step 7 fails**: no change landed (the API is atomic per file); report the
  error and keep the local file untouched.
- **Step 8 mismatches**: re-fetch; if the content differs, restore the previous
  blob captured in step 6 with another `create_or_update_file` using the old
  `sha`, then report both the failure and the rollback.
- **Create on a branch that does not exist**: `create_branch` first; if the
  branch was created by this recipe, delete it during rollback (the graph has
  `delete_file` and `create_branch` but no `delete_branch`).

## What is reusable

- `bridges/join-lines.mjs`, `bridges/text-to-file-content.mjs`,
  `bridges/path-scope-map.mjs` — pure, unit-tested.
- `bridges/cap.mjs`-style chains still cannot express the parameter injection;
  the orchestration layer is the missing piece, not the schema.

## What is still missing

1. **Parameter injection**: `owner`, `repo`, `branch`, `message` are constants
   of the deployment, not values from the graph. A composition engine needs a
   "bindings" concept.
2. **A blob-read tool**: `get_file_contents` returns text plus a `sha`; the
   recipe must never lose `sha` between steps 6 and 7.
3. **A diff/verify step**: comparing bytes needs a helper (`Buffer.equals` in a
   bridge), which the graph does not model.
4. **Scope conversion is one-way**: repo→local mapping exists in
   `path-scope-map.fromRepoPath`, but pulling a repo file down needs a fetch
   tool plus a write-to-local step.
5. **No policy gate for scope crossing**: moving local content into a repo is a
   trust decision (`text-scope-adapter`), and should require explicit approval.
