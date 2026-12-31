# Publishing checklist

[English](publishing.en.md) | [日本語](publishing.md)

State at preparation time: the rewrite history (this repository) is
fresh, scanned, and public-ready; the repository is **not yet public**
and publishing itself needs a separate owner decision.

## Critical: old history must not enter a public repository

The previous implementation's history contains personal infrastructure
information and a committed debug keystore. Therefore:

- Do **not** keep a backup branch or tag of the old `main` in any
  repository that becomes public — branches and tags are public with
  the repository, including the keystore and personal endpoints.
- Back the old history up to a **private** archive repository or a
  local `git bundle` instead, and verify the public repository's
  refs (`git ls-remote`) contain only the rewrite history before
  flipping visibility.
- If a public repository ever contained the old history, treat the
  debug keystore and any credentials in it as compromised and rotate
  them; deleting refs does not unpublish clones or caches.

## Repository-side checks (done locally, re-run before publishing)

- [ ] `bun run verify` green (includes working-tree public scan)
- [ ] `bash scripts/check-history.sh` green (full-history scan)
- [ ] `bun run verify:android` green
- [ ] README quickstart verified from a clean checkout
- [x] docs/data-sources.md blockers resolved 2026-12-12: Yahoo/JR
      scraping removed (official links only), station coordinates
      N02/CC BY, timetable operator-supplied with labeled sample,
      ODPT attribution/no-warranty/contact UI in Web + Android
- [ ] ODPT operator obligations if enabling: own token, dataset
      license check (JR East data may be challenge-limited),
      `TRASYI_CONTACT_EMAIL` set (required by config when enabled)
- [ ] No keystore, `.env`, or toolchain artifacts tracked
      (`git ls-files | grep -iE 'keystore|\.jks|\.p12|\.pem|\.env$'`)

## GitHub-side settings at publicize time

- [ ] Description + topics (e.g. `transit`, `gps`, `self-hosted`,
      `kotlin`, `bun`); homepage left empty unless a public page is
      intended
- [ ] Secret scanning + push protection enabled
- [ ] Private Vulnerability Reporting enabled (SECURITY.md points to it)
- [ ] Dependabot alerts + security updates enabled
      (.github/dependabot.yml covers bun, gradle, github-actions)
- [ ] Branch protection on `main`: require CI (verify,
      secret-history-scan, android), require signed commits
- [ ] Actions permissions: read-only default token (CI already sets
      `permissions: contents: read`)
- [ ] Wiki/projects/discussions off unless wanted; issues on with the
      provided templates
- [ ] Confirm old-history refs are absent (see above) _before_
      changing visibility

## History note (2026-12-12)

An earlier private history of this rewrite briefly contained the
removed Yahoo/JR scraping code and the bundled real timetable. The
repository history was recreated fresh (single initial commit) before
any publicizing, so neither is present in the current history.
Force-replacing refs does not guarantee GitHub immediately erases old
objects: known old SHAs may remain fetchable for some time by those
with access. The repository stayed private throughout. For a stronger
guarantee before publicizing, delete and recreate the repository and
push the fresh history into the empty repository.
