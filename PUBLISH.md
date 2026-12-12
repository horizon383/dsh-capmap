# Publishing checklist

This directory is prepared as a repository: files, tests, license, CI workflow.
It has **no `.git` directory**: the machine that assembled it has no `git`
binary. Nothing here has a remote, a credential, or a pushed commit.

## 0. Create the local history first

Run this once in the repository root (4 semantic commits):

```bash
git init -b main
git config user.name "dsh-capability-map authors"
git config user.email "noreply@example.com"

git add README.md LICENSE .gitignore package.json test .github
git commit -m "chore: repository skeleton, license, offline CI"

git add capabilities.json capabilities.md edges.json lib docs/REPORT*.md docs/BRIDGE-GAPS.md \
        tools/cap.mjs tools/scan-capabilities.mjs tools/edges.mjs tools/verify-schemas.mjs
git commit -m "feat: capability ledger, composition graph and query tooling"

git add bridges
git commit -m "feat: semantic gap analysis and three validated data bridges"

git add chains recipes tools/run-spec.mjs tools/render-recipe.mjs docs/SPEC.md
git commit -m "feat: chain specs, offline runner and recipe renderer"
```

## What the user must provide

- A GitHub account with permission to create a repository (personal or an
  organization).
- The repository name (`dsh-capability-map` by default) and visibility
  (public or private).
- Authentication, one of:
  - browser login for the web path;
  - `gh auth login` for the CLI path;
  - a token with `repo` scope for the API path (pass it through the environment,
    never commit it and never paste it into a chat).

## Create the repository — pick one path

### A. Web

1. Open <https://github.com/new>.
2. Name it `dsh-capability-map`, choose visibility, do **not** initialize with a
   README, .gitignore or license (this repo already has them).
3. Copy the SSH or HTTPS URL shown.

### B. GitHub CLI

```bash
gh repo create <owner>/dsh-capability-map --private --source . --remote origin --push
```

(`--public` for a public repository.) This creates the remote and pushes the
current branch in one step.

### C. REST API

```bash
curl -sS -X POST https://api.github.com/user/repos \
  -H "Authorization: Bearer $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -d '{"name":"dsh-capability-map","private":true,"description":"Capability ledger and composition map for a DeepSeek Harness host"}'
```

Then add the remote and push as in the next section.

## Push

```bash
git remote add origin git@github.com:<owner>/dsh-capability-map.git
git branch -M main
git push -u origin main
```

The four commits above are the intended history; do not squash them.

## Tag the first release

```bash
git tag -a v0.1.0 -m "dsh-capability-map v0.1.0"
git push origin v0.1.0
```

Optionally create a GitHub Release from the tag and paste the highlights from
`docs/REPORT6.md`.

## Verify after the first publish

1. **CI is green.** The `test` workflow runs `npm test` on `ubuntu-latest` with
   Node 24; it must pass without any DSH installation or network access.
2. **Local test is green.** `npm test` in a fresh clone (Node 24 only).
3. **Sanitation survived.** In the clone:
   - `git grep -niE 'admin[a-z]*'` → no matches;
   - `git grep -nE 'link[a-z]*:'` → no install-spec matches;
   - `git grep -n "@deepseek-ai"` only matches package names, never a
     `node_modules/...` path;
   - no `raw/` directory is present.
4. **Rendering.** README, LICENSE, `docs/*.md`, `recipes/*.md` render on GitHub;
   relative links resolve.
5. **Secrets.** `git grep -nE "(ghp_|github_pat_|sk-[A-Za-z0-9]{20,})"` → no
   matches. `.gitignore` covers `node_modules/`, `chains/out/` and `*.log`.
6. **Tag** exists and points at the commit CI proved.

## Notes

- No remote is configured and nothing was pushed from this workspace.
- The scanner (`npm run scan`) needs a live DSH installation plus local `raw/`
  snapshots; neither is shipped, so the published repo is reproducible only for
  the offline parts. Refresh instructions live in the README and `docs/`.
- If you publish under an organization, replace `<owner>` above and confirm the
  organization allows repository creation by your account.
