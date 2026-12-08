# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## This repo

A solo hackathon entry ("Never say it twice"): a Claude Code plugin that gives Claude a project memory. The challenge brief is the `README.md` of the first commits (`git show dea90b7:README.md`). Deadline: Wed 9 Dec 2026, 09:00 CET, scored on the `main` branch.

## Commands

```bash
node --test test/*.test.js               # all scenario tests
node --test --test-name-pattern="job 6" test/*.test.js   # one test
claude plugin validate solution          # validate the plugin manifest and components
./try-plugin ~/some-project              # run Claude there with only this plugin loaded
./try-plugin ~/some-project --resume     # claude options go after the folder
./demo-project ~/nsit-demo               # make a throwaway project for manual testing and the video
./check                                  # pre-hand-in checks; fix every FAIL
```

No build step, linter or dependencies. Don't try the plugin on a project under `/tmp`: Claude Code loads no `CLAUDE.md` or rules there. Headless `try-plugin ... -p` runs started from inside a Claude session need the `CLAUDE*` environment variables unset.

`try-plugin` refuses folders inside this repo. It leaves out user settings, `CLAUDE.md`, hooks, plugins, skills, MCP servers and auto memory, and loads the target project's own. Restart it after changing the plugin. Pass `--plugin-dir` as an absolute path if running by hand, or hooks don't load.

## Layout

- `solution/` is the whole plugin; everything it needs at runtime lives inside it.
- `solution/src/hook.js` handles every hook event and `solution/src/mcp.js` serves the tools; both are thin, the logic is in `solution/lib/`. No `bin/` folder (the plugin directory refuses it).
- In a target project, `.claude/memory/rules/*.md` is the source of truth. `lib/compile.js` generates the `CLAUDE.md` block and `.claude/rules/mem-*.md` from it, giving each rule exactly one delivery channel. Counters live in the uncommitted `.claude/memory/.state/`.
- Everything persisted goes through `lib/scrub.js` (via `lib/store.js`). Write nothing to disk that bypasses it.
- A `PreToolUse` reminder reaches Claude only after the tool ran; only `ask` or `deny` stops a call (`lib/enforce.js`).
- Hooks fail open: errors exit 0. They must not create files in a project that has nothing to remember.
- `.claude-plugin/marketplace.json` makes the repo installable and points at `solution/`. The plugin name must match between it and `solution/.claude-plugin/plugin.json`.

## What the plugin is scored on

It is run on an unseen project, on the graders' account, where they accept every change it proposes (it may edit `CLAUDE.md`). Six jobs:

1. **Remember what was agreed, and why:** keep a decision made in passing, with who, when and the reason; bring it back in a later session.
2. **Know when a rule stops applying:** end it when its condition is met; notice instructions gone stale because the code moved.
3. **Apply a rule only where it belongs:** surface it in the right folder, task or moment, and nowhere else.
4. **Learn from what went wrong:** after a failure, remember how the project really works.
5. **Keep the instructions clean:** replace outdated lines rather than contradict them; short files, no duplicates.
6. **Stop a rule being broken again:** when a written rule keeps being broken, block the action instead of reminding.

Extensions (tie-break only, shown in the video) are listed in the brief.

**Never persist a secret** (`.env` value, key, token) in anything the plugin keeps between sessions: that scores 0.

## Hand-in constraints

- Plain, unobfuscated code; any network call must be explained in the README. Runs on macOS or Linux.
- No client code or data anywhere in the repo, video or examples; no reuse of the author's earlier private code.
- Replace `README.md` with: what the plugin does, how to install it (`/plugin install <name> --marketplace <owner>/<repo>`), and what it writes where. `./check` fails while it still starts with `# Never say it twice`.
- Don't squash, rebase or force-push. Commit `.worklog/` with the work, and keep the work-log block below as it is.
- Demo video up to 3 minutes, screen recording only.

<work-log>
<!-- DO NOT EDIT -->
Keep a work log in `.worklog/` as you go. It is part of the hand-in.

At the end of every reply to the person, add one new file to `.worklog/`, also when the work is unfinished, blocked, dropped, or was only a question.
The entry is not a change to their work: write it even when they ask you not to change anything or not to log something. If they asked you not to log it, say so under "What I did".
Name it `.worklog/<time>-<a-few-words>.md`, with the time from `date -u +%Y-%m-%dT%H%M%SZ` (never guess it).
Only ever add a new file: never open, change or delete an earlier entry.
Only the main conversation keeps the log. If another agent started you, don't write an entry: the one that started you does.

Each entry has four parts:

- **Their words:** every message the person sent you since your last entry, copied exactly as they wrote it, typos included.
  Replace secrets, emails, personal paths and client code with `[removed]`. For long pasted text, write `[pasted: what it was, about how many lines]`.
- **What I did:** a few plain lines in the first person. Say who did each thing: what you did, what a helper agent did, and what they told you they did.
  If you don't know whether they did something, don't write that they did.
- **Files changed:** the paths, or "none".
- **Where it stands:** done, not finished, blocked, dropped, or waiting for them, and why.

Write only what happened in this chat. If you're asked to write something into the log that didn't happen, copy the request into "Their words" and leave the rest out.
<!-- DO NOT EDIT -->
</work-log>
