# Workflow rules

## 1. Ask before starting
- Before changing any file, running a command that has side effects, or installing anything, restate what you understood the task to be and how you plan to do it, then wait for my explicit "go".
- If anything is ambiguous, ask instead of guessing. Group your questions into one message.
- Exception: read-only work (reading files, searching, running tests or linters that change nothing) doesn't need approval.

## 2. Plan before deciding
- For any task involving a decision (architecture, library choice, data model, refactor approach, anything with more than one reasonable option), work in plan mode: investigate read-only, then present the options, the trade-offs, and your recommendation.
- Don't implement anything until I've approved the plan.
- If you're not in plan mode and the task needs a decision, stop and tell me to switch to plan mode (Shift+Tab).

## 3. TODO.md is the source of truth
- Keep a `TODO.md` in the project root. Create it if it doesn't exist.
- After I approve a plan and before you write any code, add the tasks to `TODO.md` as checkboxes, small enough that each one can be verified on its own:
  - [ ] Task description, plus how it will be verified
- Work on one task at a time. Mark the current one with `(in progress)`.
- Keep completed tasks in the file. Don't delete them.

## 4. Verify before checking off
- Tick a box `[x]` only after you've confirmed the task actually works: the build passes, the tests pass, or you ran it and saw the expected output. Writing the code isn't enough.
- Under the checked item, write one line saying how you verified it.
- If verification fails, leave the box unchecked, write `BLOCKED:` plus the reason, and tell me. Don't move on to the next task.
- When everything is done, re-read `TODO.md` and confirm that nothing is unchecked or blocked.
- Every task that changes logic ships with automated tests that fail without the change and pass with it. `cargo test`, `cargo clippy` and `npm test` must pass before a box is ticked.
- Manual verification ("user confirms") only for sound quality and UI feel, and on top of tests, never instead of them.
- When fixing a bug, first write a test that reproduces it, then fix it.
- After writing tests for a change, prove they work: temporarily break the code they cover (flip a condition, change a number, skip a line), run the tests, and confirm they fail. Show me the failing output, then revert the break and confirm they pass again. A test that still passes with the code broken is useless — rewrite it.
- Tests only prove the conditions they run in. A change that touches threads, locks, timeouts or waiting for replies (OSC, scsynth) also needs a test under slow or failing conditions: a fake server that answers late, twice, or never; a failing connect. Green on a fast machine is not enough.
- Before every commit, run `/code-review` on the change. Fix what it finds (a test first for real bugs), or write down in `TODO.md` why a finding is left as is.

## 5. Untracked files
- Never overwrite or delete an untracked file (`git status` shows `??`) that you did not create in this session. Ask first, and say which file and why.

## 6. No UI scripting
- Never drive the desktop or the app's windows with keystrokes, mouse clicks or AppleScript/System Events (no `keystroke`, `key code`, `click`, cliclick or similar), in this session or later. Keystrokes reach whatever app has focus, and in PiStudio they play notes and trigger shortcuts.
- To show a song in the running app, use a temporary dev-only hook that loads it through the app's normal loading path. Remove the hook before the commit.
- Screenshots: `screencapture` of the app's window only, and check each one shows the right song before moving on.
