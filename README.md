# never-say-it-twice

A Claude Code plugin that gives a project a memory: what was agreed, who agreed it, when and why, where it applies and what ends it.

## What it does

| Job | How |
|---|---|
| Remembers what was agreed | When you state a decision, even in passing, Claude records it. Ask "why do we…?" in a later session and you get who, when and why. |
| Knows when a rule stops applying | A rule can end when a branch is merged, a file appears or goes, a symbol is removed, a date passes or the session ends. Renamed files are followed; rules and `CLAUDE.md` lines that point at deleted code are reported. |
| Applies a rule only where it belongs | Folder rules load only with matching files, task rules only with matching prompts. |
| Learns from what went wrong | When one command fails and another works, Claude records the lesson. A later attempt at the failing command is rewritten, and you confirm it. |
| Keeps the instructions clean | A changed rule replaces the old one. Duplicates are refused. The generated block stays short. |
| Stops a rule being broken again | Breaking a guarded rule asks you first; from the third time it is blocked, with who, when and why. |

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

## What it writes, and where

All inside your project, and nothing until there is something to remember. After a failed command only the ignored `.state/` folder appears.

| Path | What | Commit it? |
|---|---|---|
| `.claude/memory/rules/*.md` | One file per rule, ended ones included | Yes |
| `.claude/rules/mem-*.md` | Generated folder rules | Yes |
| `.claude/memory/checks/*.js` | Check scripts, only when you ask for one | Yes |
| `CLAUDE.md` | Only the block between `<!-- mem:begin -->` and `<!-- mem:end -->` | Yes |
| `.claude/memory/.state/` | Counters and recent failed commands | No (ignored automatically) |

A replay also makes temporary copies of the project under `~/.cache/never-say-it-twice/` and deletes them when it finishes.

## Secrets, network and permissions

- Everything is scrubbed before it is written: values from your `.env` files and secret-named environment variables, common key formats and "password is …" phrasing. Prompts and command output are not stored. Claude is stopped from writing a secret into `CLAUDE.md` or the rule files.
- Scrubbing is pattern based. A secret that is in no `.env` file and looks like an ordinary word can get through.
- The plugin makes no network calls. It works through the Claude session you are already in, with one exception:
- **Replay**, only when you ask for it, runs `claude -p` twice on your account. The copies leave out `.env` and key files, and those runs cannot use the shell or the web, and load no hooks.
- It approves its own memory tools without asking, except replay. It never approves anything else.

## Development

```
node --test test/*.test.js
./demo-project ~/nsit-demo     # a small project to try it on
./try-plugin ~/nsit-demo
./check
```
