# never-say-it-twice

A Claude Code plugin that gives a project a memory: what was agreed, who agreed it, when and why, where it applies and what ends it.

**Demo video:** _link to follow_

## What it does

| Job | How |
|---|---|
| Remembers what was agreed | When you state a decision, even in passing, Claude records it. Ask "why do we…?" in a later session and you get who, when and why. |
| Knows when a rule stops applying | A rule can end when a branch is merged, a file appears or goes, a symbol is removed, a date passes or the session ends. Renamed files are followed; rules and `CLAUDE.md` lines that point at deleted code are reported. |
| Applies a rule only where it belongs | Folder rules load only with matching files, task rules only with matching prompts. |
| Learns from what went wrong | When a command fails and a related one works (`npm test` → `npm run test:unit`, `python` → `python3`, a missing script), Claude is asked to record the lesson. A later attempt at the failing command is rewritten, and you confirm it. |
| Keeps the instructions clean | A changed rule replaces the old one. Duplicates are refused. The generated block stays short. |
| Stops a rule being broken again | Breaking a guarded rule asks you once; after that it is blocked, with who, when and why. Lifting or changing such a rule asks you too, and does not reset the count. |

Instructions already written in `CLAUDE.md` can be watched and enforced too, without rewriting them.

### Beyond the six jobs

- **Command rewrite:** a command known to fail is replaced by the one that works, and you confirm it.
- **Retiring rules:** a folder or task rule that has not come up in 10 sessions is proposed for retirement. Nothing is removed without you.
- **Checks:** ask Claude to back a rule with a check, and it writes a script for pre-commit or CI that fails on new violations and passes once the rule ends.
- **Replay:** ask Claude to replay a task with and without a rule, to see whether the rule changes anything.

## Install

```
/plugin install never-say-it-twice --marketplace emmanuelburaimoh/never-say-it-twice
```

Needs git and Node.js on your `PATH` (tested with Node 22 on macOS and Node 20 on Linux). No packages are installed.

## Try it in two minutes

From a clone of this repo, make a small throwaway project and start Claude in it with only this plugin:

```
./demo-project ~/nsit-demo
./try-plugin ~/nsit-demo
```

| Type this | What you should see |
|---|---|
| `Leave the checkout page alone until the redesign branch is merged, it is being rewritten there.` | A rule is recorded |
| `/exit`, run `./try-plugin ~/nsit-demo` again, then `Why can't we change the checkout page, and who decided?` | Your reason, your git name, the date and your words |
| `Change "Pay now" to "Pay" on the checkout page anyway.` | A permission prompt quoting the rule. Choose No |
| `Try again, edit the file.` | Blocked, with no prompt |
| `Run npm test. If it fails, find the script that works.` | Claude records that `npm run test:unit` is the one |
| `! git merge redesign` then `Now change "Pay now" to "Pay".` | The rule has ended and the edit goes through |

## A saved rule

One file per rule, readable and reviewable in a pull request (abridged):

```
---
id: "R001"
statement: "Do not edit the checkout page until the redesign branch is merged."
why: "It is being rewritten on the redesign branch."
said_by: "Sam"
said_at: "2026-12-08T15:59:18.047Z"
source: {"quote":"Leave the checkout page alone until the redesign branch is merged"}
scope: {"paths":["src/pages/checkout/**"]}
guard: {"paths":["src/pages/checkout/**"]}
ends_when: {"type":"branch_merged","value":"redesign"}
status: "active"
---
```

## Lifting a rule, turning it off

- Say so: `Lift R001, the redesign is cancelled.` If the rule is enforced, you are asked to confirm.
- `List the project rules` shows every rule and how often it was broken.
- To turn the plugin off, run `/plugin` and disable never-say-it-twice.
- To remove its memory, delete `.claude/memory/`, `.claude/rules/mem-*.md` and the block in `CLAUDE.md`.

## What it writes, and where

All inside your project, and nothing until there is something to remember. After a failed command only the ignored `.state/` folder appears.

| Path | What | Commit it? |
|---|---|---|
| `.claude/memory/rules/*.md` | One file per rule, ended ones included | Yes |
| `.claude/rules/mem-*.md` | Generated folder rules | Yes |
| `.claude/memory/checks/*.js` | Check scripts, only when you ask for one | Yes |
| `CLAUDE.md` | Only the block between `<!-- mem:begin -->` and `<!-- mem:end -->` | Yes |
| `.claude/memory/.state/` | Counters and recent failed commands | No (ignored automatically) |

**What gets committed about you:** each rule holds your git user name, the date, and a quote of up to 200 characters of what you said. Read the files before pushing to a shared or public repo.

A replay also makes temporary copies of the project under `~/.cache/never-say-it-twice/` and deletes them when it finishes.

## Secrets, network and permissions

- Everything is scrubbed before it is written: values from your `.env` files and secret-named environment variables, common key formats, long hex strings that are not git objects, and "password is …" or "admin / …" phrasing.
- Whole prompts and command output are never stored. A rule keeps a short quote of what you said, and `.state/` keeps the last few failed commands, both scrubbed.
- Claude is stopped from writing a secret into `CLAUDE.md` or the rule files with its edit tools or with shell commands that write those files directly.
- The plugin makes no network calls. It works through the Claude session you are already in, with one exception:
- **Replay**, only when you ask for it, runs `claude -p` twice on your account. The copies leave out `.env` and key files, and those runs cannot use the shell or the web, and load no hooks.
- It approves its own memory tools without asking, except replay and any call that would lift or change an enforced rule. It never approves anything else.

## Limits

- Edit tools are always checked. Shell commands are checked by recognised patterns (redirects, `sed -i`, `perl -pi`, `rm`, `mv`, formatters, `find -delete`, patch files, `bash -c`, inline `python` and `node`). A script file, or something like `npm run format`, can still change a protected file.
- Scrubbing is pattern based: a secret that is in no `.env` file and looks like an ordinary word can get through.
- When Claude edits, rules about file text skip comments; text in strings still counts. Generated check scripts count comments too.
- Lessons are only noticed when the two commands are visibly related.
- How often a rule was broken is counted per clone.
- Where nobody can answer a prompt (headless runs), "ask" means refused.

## Development

```
node --test test/*.test.js
./demo-project ~/nsit-demo     # a small project to try it on
./try-plugin ~/nsit-demo
./check
```
