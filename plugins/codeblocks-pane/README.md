# CodeBlocks pane

A Claude Code plugin that shows your project as a map of features in a pane beside the chat.
It runs inside Claude Code itself: no website, no server, no browser.

| Command | What it does |
|---|---|
| `/codeblocks` | Opens the pane |
| `/codeblocks map` | Reads the project once and asks Claude to group the files into features |
| `/codeblocks map folders` | Builds the map from the folder tree, without Claude |
| `/codeblocks focus <feature>` | Keeps Claude inside one feature (`focus off` to release it) |
| `/codeblocks test <feature>` | Has Claude test a feature and record the result (`test all` for every untested one) |
| `/codeblocks report` | Shows the day's report: what was done, and where every feature stands |

- **Features are buttons**, in four groups, top to bottom: New and changed (what was added or
  edited since you last looked, with the lines added and removed), Broken (red), Needs testing
  (yellow, built but unproven) and Working (green, tested). A feature takes the worst status of
  its parts. A broken feature stays under Broken even when it has changes.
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
- **The log** records every edit Claude makes to the feature's files (with the request it was
  working on), every status change, every note and every focus.
- **Status.** A feature is green only while its checkflags pass. Nobody sets green by hand,
  not you and not Claude. You can mark a feature as needing a test or as broken.
- **Checkflags.** A flag is a unit test placed at one moving part of a feature: a way in, a way
  out, or one thing it does, bad input included. It knows what the feature is expected to do
  there and compares that with what happened. Flags live in your project's own test files.
  A feature with no flags is yellow and tagged `no flags`.
- **Test a feature.** Beside every feature in Needs testing is a **Test this feature** button
  (`/codeblocks test <feature>`). For a feature with no flags it starts a background Claude
  agent that places them: it lists the feature's moving parts, writes one flag at each, fakes
  what is outside the feature so the flags run offline in seconds, and records them with the
  one command that runs them. The plugin then runs that command itself and colours the
  feature from what each flag reported. For a feature that already has its flags, the button
  just runs them: no agent, no tokens. **Test all** (`/codeblocks test all`) starts four at a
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
- **Lines added and removed.** Each new or changed feature shows a count like `+40 −3 lines`,
  and the New and changed group shows the total. A changed line is one removed and one added,
  as a diff counts it. Edits by Claude are counted as they happen and add up until the feature
  is tested or marked as seen; a file that appears on disk some other way is counted whole.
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
- **May be affected.** When a feature changes, the green features that rely on it are tagged
  "may be affected by Cart", with a **Retest** button that runs their flags, until they are tested again.
- **In the details.** Pressing a feature opens a short index, not a long page: one line for
  each kind of thing known about it (Checkflags, Changes, Leftovers, Connections, Notes, Log,
  Files), with its headline beside it, like `4 of 4 passed` or the latest log entry. Press a
  line to open what is behind it. What you open stays open on the next feature and in the
  next session; **Show all** opens everything. Errors, and flags that failed, are open
  already. Each flag is a row with its state (`✓ passed`, `✕ failed`, `○ not run`); press one
  to see what it checks and what it expects, and for a failed one what it got.
- **Flags run by themselves.** At the end of every turn that changed a feature, CodeBlocks
  runs that feature's flags again: no agent and no model call, so the colours are right
  seconds after the coding stops. Only the feature that was touched; what relies on it is
  tagged "may be affected". A command runs by itself only once it is allowed on your
  computer; one that arrives with a map from someone else waits for **Let them run by itself**.
- **The fix loop.** **Have Claude fix it** on a broken feature focuses Claude there and hands it
  only what failed: what each flag expects and what it got. When Claude finishes, the flags
  run again. While any still fails Claude is asked again, up to three tries, then the loop
  stops and says so. A message of your own, or **Stop**, ends it.
- **Send a wave.** One button runs every feature's flags again, one feature after the other
  from the top of the pane down. While it runs, snow falls behind the pane: small white
  pixels, each at its own speed. Features stay where they are and take their new colour as
  the wave reaches them. Features with no flags are passed over. No tokens.
- **Hand edits count.** In a git project, changes are measured against the project as it stood
  when you last looked, so edits you or a script made are counted too, with true line counts.
- **What changed here.** One press has Claude read a feature's changes and say in a few plain
  lines what was added, what was removed and what looks unfinished or risky.
- **Leftovers.** One look over the project, with no model, tags each feature with files nothing
  imports, lines that say the work is unfinished (`TODO`, "not implemented") and code that is
  in two files. It also flags a feature that grew by half or more in one go. **Have Claude
  clean up** hands the list over, with the instruction to check before removing anything.
- **Report.** `/codeblocks report`, or the **Report** button: one page for the day with what
  was asked for and what it touched, what changed state, and where every feature stands. It is
  written from the log at the end of every turn to `.codeblocks/reports/<day>.md`, and offered
  at the start of the next day.
- **Updates.** Claude Code updates plugins by itself only for marketplaces with auto-update
  on, and for one added from GitHub it is off until you turn it on: `/plugin`, Marketplaces,
  `codeblocks`, auto-update. With it on, new versions arrive at startup. Either way, the pane
  looks at GitHub at most once a week and says when a newer version is out.
- **Focus Claude here** keeps Claude in one feature: its files, entrypoints and connections are
  added beside every prompt, and an edit to a file of an unrelated feature asks you first.
  Files of connected features, and new files next to the feature's own, pass without asking.
- **Offline.** A saved map opens with no connection. Building the map with Claude needs one;
  mapping by folders does not.

State is plain files in your project, under `.codeblocks/`: `map.json` (blocks, files, status,
connections), `log.json` (each block's log), `notes/` (each block's notes), `reports/` (a page per
day) and `focus.json` (the focused block, if any).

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
