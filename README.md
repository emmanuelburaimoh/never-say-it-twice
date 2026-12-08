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

## Install

```
/plugin install never-say-it-twice --marketplace emmanuelburaimoh/never-say-it-twice
```

Needs git and Node.js on your `PATH` (tested with Node 22, macOS). No packages are installed.

## What it writes, and where

All inside your project, and only once there is something to remember.

| Path | What | Commit it? |
|---|---|---|
| `.claude/memory/rules/*.md` | One file per rule, ended ones included | Yes |
| `.claude/rules/mem-*.md` | Generated folder rules | Yes |
| `CLAUDE.md` | Only the block between `<!-- mem:begin -->` and `<!-- mem:end -->` | Yes |
| `.claude/memory/.state/` | Counters and recent failed commands | No (ignored automatically) |

## Secrets, network and permissions

- Everything is scrubbed before it is written: values from your `.env` files and secret-named environment variables, common key formats and "password is …" phrasing. Prompts and command output are not stored. Claude is stopped from writing a secret into `CLAUDE.md` or the rule files.
- Scrubbing is pattern based. A secret that is in no `.env` file and looks like an ordinary word can get through.
- No network calls and no model calls of its own: it works through the Claude session you are already in.
- It approves its own memory tools without asking. It never approves anything else.

## Development

```
node --test test/*.test.js
./try-plugin ~/some-project
./check
```
