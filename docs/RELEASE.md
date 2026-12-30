# Releasing `@edge-protocol/sdk` 3.0.0

Run in order, from the repository root, with a clean tree apart from `review.patch`. Stop at the first failure.

**Read first**

- The repository is public. Step 1 discloses the 2.0.0 flaws before a fix is on npm, so do steps 1 to 4 in one sitting.
- Publishing is done by CI when the tag is pushed (`.github/workflows/publish-sdk.yml`). Do not also run `npm publish`.
- Merging to `main` deploys the web demo to Vercel production.
- `main` has no branch protection, and no CI runs on pull requests.

## 0. Preflight

```bash
git fetch origin
git rev-list --left-right --count origin/main...feat/edge-sdk-governance-modernization   # left number must be 0
git tag -l sdk-v3.0.0                                                                    # must print nothing
curl -s https://registry.npmjs.org/@edge-protocol%2Fsdk | grep -c '"3.0.0"'              # must print 0
```

Check the `NPM_TOKEN` repository secret. It was last set on 2026-06-29, and npm write tokens expire. If in doubt, create a new granular token with publish rights for `@edge-protocol/sdk` that works with 2FA in CI, then:

```bash
gh secret set NPM_TOKEN -R fluturecode/edge      # paste at the prompt, not on the command line
```

Undo: set the previous value again if you still have it. GitHub cannot show the old one.

If the release date is no longer 2026-12-30, change the date in `packages/sdk/CHANGELOG.md` and commit.

## 1. Push the branch

```bash
git push -u origin feat/edge-sdk-governance-modernization
```

Undo: `git push origin --delete feat/edge-sdk-governance-modernization`. **This does not undo the disclosure.** Anything pushed to a public repository may already have been copied.

## 2. Open the pull request and check the preview

```bash
gh pr create --base main --head feat/edge-sdk-governance-modernization \
  --title "Release @edge-protocol/sdk 3.0.0" \
  --body "Breaking release. See packages/sdk/CHANGELOG.md and docs/AUDIT.md.

🤖 Generated with [Claude Code](https://claude.com/claude-code)"
gh pr checks --watch
```

Wait for the Vercel preview, if one is created, and open it. A local type-check of the web app passed, but its production build has not been verified.

Undo: `gh pr close <number>`. A pull request can be closed but not deleted by you.

## 3. Merge

Use a merge commit, so the test-then-fix commits stay visible.

```bash
gh pr merge --merge
git switch main && git pull --ff-only
```

Undo: `gh pr revert <number>`, or `git revert -m 1 <merge-sha> && git push`. Both add a commit; history keeps the original. For the demo, also use Instant Rollback on the previous deployment in Vercel.

## 4. Tag, which publishes

```bash
grep '"version"' packages/sdk/package.json        # must show 3.0.0; CI does not compare it with the tag
git tag -a sdk-v3.0.0 -m "@edge-protocol/sdk 3.0.0"
git push origin sdk-v3.0.0
gh run watch "$(gh run list --workflow publish-sdk.yml --branch sdk-v3.0.0 -L 1 --json databaseId --jq '.[0].databaseId')" --exit-status
```

If the run has not appeared yet, wait a few seconds and repeat the last command.

Undo, before the "Publish to npm" step starts: `gh run cancel <run-id>`, then `git push origin --delete sdk-v3.0.0 && git tag -d sdk-v3.0.0`.

If CI fails before publishing: delete the tag as above, fix, merge, and tag again.

**After publishing it cannot be fully undone.** The number 3.0.0 can never be reused. In order of preference:

1. Fix forward with 3.0.1.
2. Point `latest` back: `npm dist-tag add @edge-protocol/sdk@2.0.0 latest` (reverse with `@3.0.0`). This restores the flawed version as the default.
3. `npm unpublish @edge-protocol/sdk@3.0.0`, only within npm's unpublish window (normally 72 hours, with conditions).

## 5. Verify the published package

```bash
npm view @edge-protocol/sdk dist-tags --prefer-online      # latest: 3.0.0
d=$(mktemp -d) && cd "$d" && npm init -y >/dev/null && npm install @edge-protocol/sdk@3.0.0
node -e "require('@edge-protocol/sdk'); console.log('cjs ok')"
node --input-type=module -e "await import('@edge-protocol/sdk'); console.log('esm ok')"
cd -
```

Nothing to undo. Do not continue to step 6 unless both imports work.

## 6. Deprecate 2.0.0

```bash
npm login                      # you are not currently logged in
npm deprecate @edge-protocol/sdk@2.0.0 "Security and correctness fixes in 3.0.0 (breaking): createWithFireblocks could debit twice and did not bind the destination; ESM import fails. See CHANGELOG."
npm view @edge-protocol/sdk@2.0.0 deprecated --prefer-online
```

Undo: `npm deprecate @edge-protocol/sdk@2.0.0 ""`. Warnings already shown to installers are not recalled.

Earlier versions such as 1.0.0 are not deprecated by this command and were not audited.
