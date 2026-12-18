# agility-cli: notes for Claude

**This repo is public.** Code, comments, test fixtures, commit messages, branch names and PR descriptions are
public forever. Keep customer names, instance GUIDs, internal URLs and secrets out of all of them.

## Opening a pull request

1. Open it as a **draft** while you're still working (`gh pr create --draft`). Drafts need no review, so push
   as often as you like.
2. **Before the PR leaves draft** (opening it as a non-draft PR, or `gh pr ready`), run the **`review-pr`
   skill** from system-overview on the branch. It reviews the diff in a fresh Claude process with no context
   from your session, judged against [REVIEW.md](REVIEW.md), the spec or plan, and this file. Fix what it
   finds, commit, and run it again until it reports no Important findings. Then record it in the PR's
   `## Code review` block, and list any Nits left unfixed, with the reason.
3. A push after the review makes it stale: run it again before marking the PR ready. Docs-only PRs (only
   `.md` files or images) don't need it.

Sessions started in system-overview are held to this by a hook: a non-draft `gh pr create` or `gh pr ready`
is denied until `review-pr` has come back clean on the PR's head.

## Tests

Follow [.claude/agents/test-writer.md](.claude/agents/test-writer.md) for test conventions.
