# CodeBlocks

[![Latest version](https://img.shields.io/github/v/tag/theonlybex/codeblocks?label=version)](https://github.com/theonlybex/codeblocks/tags)
[![License: MIT](https://img.shields.io/github/license/theonlybex/codeblocks)](LICENSE)

**See your project as a map of features, inside Claude Code.**

CodeBlocks is a Claude Code plugin. It reads your project once, groups the files into
features, and shows them in a pane beside the chat. Each feature shows whether it works, keeps
a log of what was done to it, and can be tested, fixed or made the one place Claude works,
with a button.

There is no website and no server. The map is drawn inside Claude Code, and everything it
knows lives in plain files in your project.

<p align="center">
  <img src="docs/pane.png" width="380" alt="The CodeBlocks pane showing the Working group of a mapped project: three features, each with its parts as green buttons that show their status and file count">
</p>

*The Working group of a mapped project. Each feature shows its parts, its status and how many
files it holds. Needs testing and Broken sit below it, with the buttons to test and fix.*

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [What it does](#what-it-does)
- [Commands](#commands)
- [Where it keeps things](#where-it-keeps-things)
- [Limits](#limits)
- [Updating](#updating)
- [Working on CodeBlocks](#working-on-codeblocks)
- [License](#license)

## Install

Needs Claude Code 2.1.347 or newer.

At the prompt of a terminal session:

```
/plugin install codeblocks-pane --marketplace theonlybex/codeblocks
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install codeblocks-pane --marketplace theonlybex/codeblocks
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then
**Plugins**, **Add marketplace** with `theonlybex/codeblocks`, then **Add plugin**.

## Quick start

1. Open your project in Claude Code and run `/codeblocks map`. Claude reads the project once
   and groups the files into features. With no connection, `/codeblocks map folders` builds
   the map from the folder tree instead.
2. Run `/codeblocks` to open the pane. Every feature starts under **Needs testing**.
3. Press **Test this feature** beside a feature. A background Claude agent runs the project's
   tests for it and moves it to **Working** or **Broken**.
4. Press a feature to see its log, its files and what it is connected to. Press
   **Focus Claude here** to keep Claude's work inside it.

## What it does

### A map with a status on every feature

Features are buttons, sorted into three groups:

| Group | Meaning |
|---|---|
| **Working** (green) | Something was run and it passed |
| **Needs testing** (yellow) | Built, but not proven |
| **Broken** (red) | A test or a command failed |

A feature takes the worst status of its parts. Green does not last forever: when Claude edits
a file of a Working feature, the feature goes back to Needs testing.

Press a feature to see its log, its files and entrypoints, and its connections in plain words:
what it **relies on**, and what **changing it affects**. Each name jumps to that feature.

### Tests, one agent per feature

**Test this feature** starts its own background Claude agent, so you can set several features
testing at once. The agent works out how the project is tested, runs it, and records the
result:

- green, only when something was actually run and passed
- red, with the command that failed
- still yellow, with "Could not test:" and the reason

It tests and reports; it does not change code. **Test all** starts four at a time and keeps the
rest in line. **Stop** ends one test, **Pause** holds the line while the tests in flight
finish, **Continue** resumes it, and **Stop all** ends everything.

Tell the agents how your project is tested in `.codeblocks/notes/testing.md`.

<p align="center">
  <img src="docs/pane-testing.png" width="520" alt="The Needs testing group: a Test all button, one feature with a test running and a Stop button under it, and another feature with a Test this feature button beside it">
</p>

*A test in flight on one feature, with **Stop**, while the next one waits for its
**Test this feature** press.*

### Errors caught for you

When a command Claude runs prints an error that names a file of your project (a failing test,
a compiler error, a stack trace), the feature that owns the file moves to **Broken**. Its
button shows the error line and the place, and its details show the lines around it and the
command it came from.

- **Have Claude fix it** hands Claude the error and the command to run again.
- The mark clears by itself when the same command stops failing there. The feature then waits
  for a test.
- **Dismiss** clears it by hand.
- An error you paste into a message is caught the same way.

<p align="center">
  <img src="docs/pane-broken.png" width="520" alt="The Broken group: a feature with the caught error and the file and line on its button, a Have Claude fix it button, and its details with the error, the place and the command it came from">
</p>

*A caught error on a feature's button, and in its details: the error, the place and the
command it came from.*

### What is happening right now

Beside each feature the pane shows what is going on there as it happens: a test in flight,
Claude reading or editing its files, or its place in line. The top of the pane sums it up.

### Focus

**Focus Claude here** keeps Claude in one feature. Its files, entrypoints and connections are
added beside every prompt, and an edit to a file of an unrelated feature asks you first. Files
of connected features, and new files next to the feature's own, pass without asking.

### Notes that Claude reads only when it needs them

Each feature has a notes file, `.codeblocks/notes/<feature>.md`. Claude is handed a feature's
notes the first time it opens one of that feature's files, so it learns about a feature when
it gets there and never reads the rest. A one-line index of all features comes with the first
prompt of a session.

Claude adds what it learns as it works. You can edit the files by hand, or press
**Have Claude write the notes**.

### A map that keeps up

When Claude edits or creates a file, that feature is tagged `changed` straight away. At the
start of a session and after every Claude turn, the plugin compares the project's files with
the map:

- a new file joins the feature that owns its folder
- a new folder becomes a feature tagged `NEW`
- files that are gone leave the map

**Mark as seen** clears a tag; so does a test. Renaming and regrouping features still takes a
**Re-map**.

### A log per feature

The log records every edit Claude makes to a feature's files, every status change, every
caught error, every note and every focus.

## Commands

| Command | What it does |
|---|---|
| `/codeblocks` | Opens the pane |
| `/codeblocks map` | Reads the project once and asks Claude to group the files into features |
| `/codeblocks map folders` | Builds the map from the folder tree, without Claude |
| `/codeblocks focus <feature>` | Keeps Claude inside one feature (`focus off` to release it) |
| `/codeblocks test <feature>` | Has Claude test a feature and record the result (`test all` for every untested one) |

Claude also gets a tool, `update_blocks`, to record a feature's status, a log note and what
it learned.

## Where it keeps things

Everything is in `.codeblocks/` in your project, as plain files you can read, edit and commit:

| File | Holds |
|---|---|
| `map.json` | Features, their files, status and connections |
| `log.json` | Each feature's log |
| `notes/` | Each feature's notes, and `testing.md` |
| `focus.json` | The focused feature, if any |

A saved map opens with no connection. Building the map with Claude needs one; mapping by
folders does not.

This repository has its own `.codeblocks/` folder, the map of CodeBlocks itself, as an example.

## Limits

- An error that names no file of the project is not caught: there is nothing to say which
  feature it belongs to.
- An error in a terminal or dev server that Claude did not start is not seen, unless you paste
  it into a message.
- A caught error clears by itself only when the same command runs again and passes there.
- A feature is whatever the map says it is. If the grouping is off, press **Re-map**, or edit
  `.codeblocks/map.json`.

## Updating

Claude Code updates plugins by itself only for marketplaces with auto-update on. For one added
from GitHub it is off until you turn it on: `/plugin`, **Marketplaces**, `codeblocks`,
**auto-update**. With it on, new versions arrive at startup.

To update by hand:

```
claude plugin marketplace update codeblocks
claude plugin update codeblocks-pane@codeblocks
```

Either way, the pane looks at GitHub at most once a week and says when a newer version is out.

## Working on CodeBlocks

```
.claude-plugin/marketplace.json
plugins/codeblocks-pane/
  hooks/   register.tsx (the pane and its hooks)  graph.ts (map rules)
           scan.ts  mapping.ts (building the map)
  tests/   pane.test.tsx
  types/   index.d.ts
scripts/release.sh
docs/   the screenshots in this README
.codeblocks/   this project's own map
```

Run the checks:

```
claude plugin test plugins/codeblocks-pane
claude plugin validate .
```

Release a new version:

```
scripts/release.sh 0.5.0 "What changed"
```

It sets the version, runs the checks, commits, tags and pushes. The version number is what
Claude Code compares: changes pushed without a new number reach nobody.

## License

[MIT](LICENSE)
