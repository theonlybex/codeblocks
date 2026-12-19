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
| `/codeblocks test <feature>` | Has Claude test a feature and record the result (`test all` for every untested one) |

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
- **Test a feature.** Beside every feature in Needs testing is a **Test this feature** button
  (`/codeblocks test <feature>`). Each press starts its own background Claude agent, so you
  can set several features testing at once. The agent works out how the project is tested,
  runs it, and records the result: green only when something was actually run and passed, red
  with the failing command, or still yellow with "Could not test:" and the reason. It tests
  and reports; it does not change code. **Test all** (`/codeblocks test all`) starts four at a
  time and keeps the rest in line. Tell the agents how your project is tested in
  `.codeblocks/notes/testing.md`.
- **Green expires.** When Claude edits a file of a green feature, the feature goes back to
  Needs testing.
- **Now.** Beside a feature's button the pane shows what is being cooked there as it happens:
  a test in flight, Claude reading or editing its files, or its place in line. The top of the
  pane sums it up.
- **Keeps up on its own.** When Claude edits or creates a file, that feature is tagged
  `changed` straight away. At the start of a session and after every Claude turn, the plugin
  compares the project's files with the map: a new file joins the feature that owns its
  folder, a new folder becomes a feature tagged `NEW`, and files that are gone leave the map.
  **Mark as seen** clears a tag; so does a test. Naming and regrouping still take a **Re-map**.
- **Stop, Pause, Continue.** **Stop** beside a feature ends that one test. When Test all has
  features waiting in line, **Pause** lets the tests in flight finish and starts none from
  the line, **Continue** resumes it, and **Stop all** ends everything.
- **Errors.** When a command Claude runs prints an error that names a file of the project (a
  failing test, a compiler error, a stack trace), the feature that owns the file moves to
  **Broken** with the error line and the place on its button, and the lines around it in its
  details. **Have Claude fix it** hands Claude the error. The mark clears by itself when the same
  command stops failing there, and the feature then waits for a test. An error you paste into a
  message is caught the same way. An error that names no project file is not caught, and neither
  is one in a terminal Claude did not run.
- **Updates.** Claude Code updates plugins by itself only for marketplaces with auto-update
  on, and for one added from GitHub it is off until you turn it on: `/plugin`, Marketplaces,
  `codeblocks`, auto-update. With it on, new versions arrive at startup. Either way, the pane
  looks at GitHub at most once a week and says when a newer version is out.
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

## Releasing a new version

```
scripts/release.sh 0.4.0 "What changed"
```

It sets the version, runs the checks, commits, tags and pushes. The version number is what
Claude Code compares: changes pushed without a new number reach nobody. People with auto-update
on get the release at their next startup; the rest see "Version 0.4.0 is out" in the pane
within a week, and update with:

```
claude plugin marketplace update codeblocks && claude plugin update codeblocks-pane@codeblocks
```
