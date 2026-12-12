# Publishing checklist

This directory is a git repository with `origin` configured; the commit history
is already split by theme. Never commit a credential. The commands below cover
re-creating the history from scratch and publishing future changes.

## 0. If you ever need to recreate the local history

The repository already has this history; the recipe is kept for recovery only.
Add whole directories rather than file lists, so a new file cannot be forgotten:

```bash
git init -b main
git config user.name "dsh-capability-map authors"
git config user.email "noreply@example.com"

git add README.md LICENSE PUBLISH.md .gitignore .gitattributes package.json test .github
git commit -m "chore: repository skeleton, license, offline CI"

git add capabilities.json capabilities.md edges.json capmap.manifest.json lib tools docs
git commit -m "feat: capability ledger, composition graph, manifest and query tooling"

git add bridges
git commit -m "feat: semantic gap analysis, three validated data bridges and scanners"

git add chains recipes
git commit -m "feat: chain specs, offline runner and recipe renderer"
```

`git add -A` after each thematic edit is also fine; the rule is one commit per
theme, never a single squashed commit.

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

## Create the repository —pick one path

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
`docs/history/REPORT6.md`.

## Verify after the first publish

1. **CI is green.** The `test` workflow runs `npm test` on `ubuntu-latest` with
   Node 24; it must pass without any DSH installation or network access.
2. **Local test is green.** `npm test` in a fresh clone (Node 24 only).
3. **Sanitation survived.** In the clone:
   - `git grep -niE 'admin[a-z]*'` → no matches;
   - `node tools/scrub-local-paths.mjs --check` → "capabilities.json has no
     drive-letter absolute paths";
   - `git grep -nE '(^|[^A-Za-z0-9])[A-Za-z]:[\\/]'` → only the generic examples
     (`C:/work/...`, `Z:\example\...`) that the test allowlist lists, never a
     real directory;
   - `git grep -nE 'link:[A-Za-z]:'` → no install spec pointing at a local
     directory (`link:<LOCAL_CHECKOUT>/...` placeholders are expected and carry no
     machine information);
   - `git grep -n "@deepseek-ai"` only matches package names, never a
     `node_modules/...` path;
   - no `raw/` directory is present.
4. **Rendering.** README, LICENSE, `docs/*.md`, `recipes/*.md` render on GitHub;
   relative links resolve.
5. **Secrets.** `git grep -nE "(ghp_|github_pat_|sk-[A-Za-z0-9]{20,})"` → no
   matches. `.gitignore` covers `node_modules/`, `chains/out/` and `*.log`.
6. **Tag** exists and points at the commit CI proved.

## Notes

- The repository already has an `origin` remote. Credentials are never stored in
  the repository; authenticate with your own account before pushing.
- The scanner (`npm run scan`) needs a live DSH installation plus local `raw/`
  snapshots; neither is shipped, so the published repo is reproducible only for
  the offline parts. Refresh instructions live in the README and `docs/`.
- If you publish under an organization, replace `<owner>` above and confirm the
  organization allows repository creation by your account.
