# CodeBlocks

See your project as a map of features, inside Claude Code. Every feature shows whether it
works, keeps a log of what was done to it, and can be made the one place Claude works.
There is no website and no server: the map is drawn in a pane beside the chat, and everything
it knows lives in plain files in your project.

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

## Use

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
- **Notes per feature.** Each feature has a notes file, `.codeblocks/notes/<feature>.md`. Claude is
  handed a feature's notes the first time it opens one of that feature's files in a request (the
  parent feature's first), so it learns as it goes deeper and never reads the rest. A one-line
  index of all features comes with the first prompt of a session, and with the first file a
  subagent opens, so Claude can go straight to the right one.
  Claude adds what it learns through the `update_blocks` tool, and you can edit the files by hand
  or press **Have Claude write the notes**.
- **The log** records every edit Claude makes to the feature's files, every status change,
  every note and every focus.
- **Status** is set by you, with three buttons, or by Claude through the `update_blocks` tool
  the plugin gives it.
- **Focus Claude here** adds the feature's files, entrypoints and connections beside every
  prompt, and makes an edit to a file of an unrelated feature ask you first.
- **Offline.** A saved map opens with no connection. Building the map with Claude needs one;
  mapping by folders does not.

## Files

```
.claude-plugin/marketplace.json
plugins/codeblocks-pane/
  hooks/   register.tsx (the pane and its hooks)  graph.ts (map rules)
           scan.ts  mapping.ts (building the map)
  tests/   pane.test.tsx
  types/   index.d.ts
.codeblocks/   map.json  log.json  notes/  focus.json   (this project's own map)
```

## Checks

```
claude plugin test plugins/codeblocks-pane
claude plugin validate .
```

Needs Claude Code 2.1.347 or newer.
