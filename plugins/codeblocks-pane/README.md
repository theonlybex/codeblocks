# CodeBlocks pane

A Claude Code plugin that shows your project as a map of features in a pane beside the chat.
It runs inside Claude Code itself: no website, no server, no browser.

| Command | What it does |
|---|---|
| `/codeblocks` | Opens the pane |
| `/codeblocks map` | Reads the project once and asks Claude to group the files into features |
| `/codeblocks map folders` | Builds the map from the folder tree, without Claude |
| `/codeblocks focus <feature>` | Keeps Claude inside one feature (`focus off` to release it) |

- **Features are buttons**, sorted into three groups by status: Working (green, tested),
  Needs testing (yellow, built but unproven) and Broken (red). A feature takes the worst
  status of its parts.
- **Press a button** to see that feature's log, its files and entrypoints, and its connections
  in plain words: what it **relies on**, and what **changing it affects**. Each name jumps
  to that feature.
- **The log** records every edit Claude makes to the feature's files (with the request it was
  working on), every status change, every note and every focus.
- **Status** is set by you, with three buttons, or by Claude through the `update_blocks` tool.
- **Focus Claude here** keeps Claude in one feature: its files, entrypoints and connections are
  added beside every prompt, and an edit to a file of an unrelated feature asks you first.
  Files of connected features, and new files next to the feature's own, pass without asking.
- **Offline.** A saved map opens with no connection. Building the map with Claude needs one;
  mapping by folders does not.

State is plain files in your project, under `.codeblocks/`: `map.json` (blocks, files, status,
connections), `log.json` (each block's log) and `focus.json` (the focused block, if any).

## Install

At the prompt of a terminal session:

```
/plugin install codeblocks-pane --marketplace theonlybex/codeblocks
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install codeblocks-pane --marketplace theonlybex/codeblocks
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then
Plugins, Add marketplace with `theonlybex/codeblocks`, then Add plugin.

Needs Claude Code 2.1.347 or newer.
