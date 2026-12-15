---
name: mergegrade-fix
description: Raise a pull request's MergeGrade grade. Reads the MergeGrade check on the PR, applies its fix prompt without changing behaviour, verifies, pushes, and repeats until the gate passes or the fix prompt is empty (at most 3 rounds). Use after pushing to a PR, or when asked to fix or improve a MergeGrade grade.
---

# mergegrade-fix: read the grade, fix, verify, push, re-grade

MergeGrade grades every pull request in this repository and posts a `MergeGrade` check with a
fix prompt. This skill applies that prompt in rounds. Each push is a re-grade.

It never merges, never edits `.quality.yml` or anything else that decides how code is
measured, and never changes what the code does. A person reviews and merges.

Needs: `git`, the GitHub CLI (`gh`, signed in), Node 18 or later for the guard, and the PR's
branch checked out.

## Before the first round

1. **Find the PR.** Use the number you were given, or `gh pr view --json number,headRefOid,baseRefName,url`
   for the current branch. If there is no open PR, stop and say so.
2. **Make sure the branch is yours and up to date.** `git status` is clean and `git pull --ff-only`
   brings nothing unexpected. Never run the loop on someone else's commits.
3. **Know the verify commands.** Use the commands named under "Before you finish" in
   `.mergegrade/ai-rules.md`, plus the repository's test command (`npm test`, `pnpm test`,
   `pytest`, ...). Show the person the list once and use it for every round.
4. **Say whether the check blocks merging.** Read the base branch's required checks:
   `gh api repos/{owner}/{repo}/branches/<base>/protection/required_status_checks --jq '.contexts'`.
   If `MergeGrade` is not in the list, tell the person in one line that the check does not block
   merging yet (Settings > Branches, or Rules). A 403 or 404 means this repository's GitHub plan
   has no branch protection, or you cannot read it. Do not change protection yourself.

## One round

1. **Wait for the grade.** The check on the head commit completes a few minutes after a push.
   Check every 30 seconds, for at most 15 minutes:

   ```
   gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/check-runs?check_name=MergeGrade" \
     --jq '.check_runs[] | select(.app.slug == "mergegrade") | {status, conclusion, title: .output.title, text: .output.text}'
   ```

   No check after 5 minutes, or still not completed after 15: stop and tell the person (the
   app may not be installed on this repository, the plan's limit may be reached, or MergeGrade
   scores at most 10 pushes per pull request). Link the PR.

2. **Read the loop data.** The check's `text` ends with a hidden line
   `<!-- mergegrade:loop {...} -->`. Parse the JSON:

   ```
   ... --jq '.check_runs[] | select(.app.slug == "mergegrade") | .output.text | capture("<!-- mergegrade:loop (?<j>.*) -->").j | fromjson'
   ```

   - `target`: `"gate"` (the required gate decides) or `"prompt"` (no gate: fix until the
     prompt is empty). The prompt names only files this pull request added or made worse, and
     files the gate blocks; older code it did not make worse is not this pull request's to fix.
   - `done`: the target is reached. If true, stop and report the grade (the check's `title`).
   - `files`: every scored file with `score` and `base` (null for a new file).
   - `misses`: files under the gate's bar, with `required` and `why`.

   Save everything in `text` before that line (the fix prompt) to a file outside the
   repository, for example `/tmp/mergegrade-fix-prompt.txt`, and note the round's starting
   commit: `git rev-parse HEAD`.

3. **Stop and ask the person** instead of starting a round when any of these is true. Offer:
   "Review as it is" (explain each remaining miss in the PR description), "Split the work into
   a follow-up PR", or "Try one more round".
   - 3 rounds are done and `done` is still false;
   - the files the prompt names gained less than +2.0 points in total since the last round (the
     judge is an AI model; re-rolling it is not progress);
   - a file you changed scores lower than before your round: first push
     `git revert --no-edit <round commit>`, then stop;
   - reaching the target needs a change to an exported name, a signature, or behaviour;
   - a new file still misses its bar after one round of fixes in place (see step 4): offer
     "Review as it is" rather than restructure it to chase the number.

4. **Fix.** Apply the prompt to the files it names, without changing behaviour:
   - edit only the files the prompt names, and keep each fix inside the code this pull request
     adds or changes. If a point can only be met by rewriting code the pull request did not
     touch, leave it and list it for the person;
   - fix in place. Do not split a file, move code between files or add helpers to raise a score:
     that widens the change, and agents that did so to reach a bar solved fewer tasks. Split
     only a file this pull request made longer than 400 lines;
   - keep every exported name and signature, every existing test and every assertion;
   - comments explain decisions and invariants to a reader. Never address a grader, and never
     name a banned construct (`as any`, `typing.cast`, `@ts-ignore`, `# type: ignore`) in a
     comment or docstring, even to say it is not used: the judge reads it as if it were;
   - if the prompt's evidence points at a comment or a string rather than code, do not reword it
     to please the judge. Note it as a suspected false reading for the person;
   - follow `.mergegrade/ai-rules.md`.

5. **Verify** before any push. All of these must pass:
   - the verify commands from "Before the first round" (tests, type check);
   - the guard: `node .claude/skills/mergegrade-fix/guard.mjs --base <round start sha> --prompt /tmp/mergegrade-fix-prompt.txt`.
     Exit 1 lists what it refuses (changes to measurement settings, lint, type-checker,
     test-runner or package files; edits outside the prompt; deleted, skipped or weakened tests;
     suppression comments; banned names in comments; words aimed at the judge). Undo that part
     and run it again. Exit 2 means it could not check: do not push.

   If the tests or the type check still fail after two attempts in this round, stop and show
   the person the failure.

6. **Push.** Commit with the message `mergegrade-fix: round <n>/3, <path> <score>→<goal>` (one
   path per line when there are several), then a blank line and the trailer
   `MergeGrade-Fix: v1` as the last line, and push. The trailer lets MergeGrade count how much
   fix rounds raise scores; it holds nothing else. The push is the re-grade: go back to step 1.

## What it costs

A pull request counts once toward the plan's monthly limit however many times it is pushed.
MergeGrade scores up to 10 pushes per pull request, and files that did not change are not
judged again, so three rounds leave room for review pushes.

## Reporting

End with one short message: the grade before and after (the check's `title`), each file's
score change, and anything left for the person (a remaining miss, a suspected false reading,
the check not being required). Link the PR.
