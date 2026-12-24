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

Features are buttons, in four groups, top to bottom:

| Group | Meaning |
|---|---|
| **New and changed** | Added or edited since you last looked, with the lines added and removed |
| **Broken** (red) | A flag or a command failed |
| **Needs testing** (yellow) | Built, but not proven: no flags yet, or flags that have not run on the code as it stands |
| **Working** (green) | It has checkflags, and every one of them passed |

What needs your eyes comes first and what works comes last. A broken feature stays under
Broken even when it has changes. A feature takes the worst status of its parts. Green does not last forever: when Claude edits
a file of a Working feature, the feature goes back to Needs testing.

Press a feature to see its log, its files and entrypoints, and its connections in plain words:
what it **relies on**, and what **changing it affects**. Each name jumps to that feature.

### Checkflags: unit tests at every moving part

A feature is green only while its **checkflags** pass. A flag is a unit test placed at one
moving part of a feature: a way in, a way out, or one thing it does, bad input included. It
knows what the feature is expected to do there and compares that with what happened. Flags
live in your project's own test files, so they are checked against the real code and cost
nothing to run. Nobody sets green by hand, not you and not Claude. A feature with no flags is
yellow and tagged `no flags`.

**Test this feature** places them. It starts its own background Claude agent, so several
features can be flagged at once. The agent:

- lists the feature's moving parts, starting from the ones the map already knows from the imports
- writes one flag at each, in the test framework your project already uses
- fakes what is outside the feature, so the flags run offline in seconds
- records each flag with what it checks and what it expects, and the one command that runs them

The plugin then runs that command itself and colours the feature from what each flag
reported. Tokens are spent once, when the flags are placed. For a feature that already has
its flags, the same button just runs them, with no agent.

In a feature's details, under **Checkflags**, each flag is a row with its state: `✓ passed`,
`✕ failed`, `○ not run`. Press one to see what it checks and what it expects. A failed flag is
open already, with what it got where it expected something else.

### Details you can scan

Pressing a feature opens a short index, not a long page. There is one line for each kind of
thing known about it, with its headline beside it:

```
▸ CHECKFLAGS       4 of 4 passed
▸ CHANGES          2 files · +40 −3 lines
▸ CONNECTIONS      relies on 2 · affects 1
▸ NOTES            Pure functions only: no state.
▸ LOG              24 Dec 13:02 · Marked working: all 4 flags passed
▸ FILES            6 files · 2 entrypoints
```

Press a line to open what is behind it. What you open stays open on the next feature you
look at and in the next session, so the thing you always check is always there. **Show all**
opens every line. Errors, and flags that failed, are open without a press.

The agent adds test files and reports; it does not change the feature's code. **Test all** starts four at a time and keeps the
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

- **Have Claude fix it** hands Claude the error and starts the fix loop (below).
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

Everything tagged this way is gathered in the first group, **New and changed**, so one look
shows what the agents added. Each feature there shows a count like `+40 −3 lines`, and the
group shows the total. A changed line is one removed and one added, as a diff counts it.
Edits by Claude are counted as they happen. In a git project the count is then measured
against the project as it stood when you last looked, so edits you or a script made are
counted too, and a line rewritten three times counts once.

### Colours that are right when the coding stops

At the end of every turn that changed a feature, CodeBlocks runs that feature's flags again by
itself. There is no agent and no model call, so the feature turns green or red seconds after
Claude stops typing.

- Only the feature that was touched is run. What relies on it is tagged "may be affected".
- Features that share a command share one run.
- A flag that fails moves its feature to Broken, with the flag's name on the button.
- A command runs by itself only once it is allowed on your computer. One that arrives with a
  map from someone else waits until you press **Let them run by itself**.

### The fix loop

**Have Claude fix it** on a broken feature focuses Claude on that feature and hands it only
what failed: what each flag expects, and what it got. When Claude finishes, the flags run
again. While any still fails, Claude is asked again, up to three tries. Then the loop stops
and says so, and the feature stays under Broken. A message of your own, or **Stop**, ends the
loop at any point.

### Send a wave

One button runs every feature's flags again, one feature after the other from the top of the
pane down. While it runs, snow falls behind the pane: small white pixels, each at its own
speed. Features stay where they are and take their new colour as the wave reaches them, then
move to their groups when it is over. Features with no flags are passed over. It costs no
tokens.

### What a change may have reached

When a feature changes, the green features that rely on it are tagged "may be affected by
Cart", with a **Retest** button that runs their flags, until they are tested again. Agents break things one feature
away from where they worked more often than in the feature itself.

### What changed, in plain words

**What changed here** has Claude read a feature's changes and say in a few lines what was
added, what was removed and what looks unfinished or risky. The summary stays on the feature
until it changes again.

### Leftovers

One look over the whole project, with no model, tags each feature with:

- files nothing imports
- lines that say the work is not finished: `TODO`, "not implemented"
- the same code in two files
- a feature that grew by half or more in one go

**Have Claude clean up** hands the list to Claude, with the instruction to check each file is
truly unused before removing it. The look runs after every turn that changed code.

### A report for the day

`/codeblocks report`, or the **Report** button, shows one page: what was asked for and what it
touched, what changed state, and where every feature stands. It is written from the log, so it
costs nothing, and it is saved to `.codeblocks/reports/` at the end of every turn. The next
day's first session offers the one from the day before.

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
| `/codeblocks report` | Shows the day's report: what was done, and where every feature stands |

Claude also gets a tool, `update_blocks`, to record a feature's status, a log note and what
it learned.

## Where it keeps things

Everything is in `.codeblocks/` in your project, as plain files you can read, edit and commit:

| File | Holds |
|---|---|
| `map.json` | Features, their files, status and connections |
| `log.json` | Each feature's log |
| `notes/` | Each feature's notes, and `testing.md` |
| `reports/` | One page per day |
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
- Green is only as good as the flags. A flag that checks too little passes too easily: read
  what each one checks and expects under **Checkflags**.
- A flag's result is found in the test runner's output by the name of its test. Two tests
  with the same name, or a runner that prints no test names when one fails, cannot be told apart.
- A feature that cannot be unit tested at all stays yellow.
- "Nothing imports this file" is a lead, not a verdict: a file a framework, a config or a
  script starts can look unused. Only languages whose imports the scan follows are judged.
- Without git, hand edits to existing files are not seen, and line counts add up over
  Claude's edits.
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
           scan.ts  mapping.ts (building the map)  leftovers.ts (unused, unfinished, copied)
  tests/   pane.test.tsx  more.test.tsx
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
scripts/release.sh 0.6.0 "What changed"
```

It sets the version, runs the checks, commits, tags and pushes. The version number is what
Claude Code compares: changes pushed without a new number reach nobody.

## License

[MIT](LICENSE)
