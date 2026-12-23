# Pane

- Everything the user sees is drawn by one `ui.render` hook in `register.tsx`. It reads state with `read($, atom)` and never writes while drawing; presses write through `update`.
- Features are grouped by rolled-up status (Working, Needs testing, Broken). A feature's details open under its own group, not at the bottom of the pane.
- Each block is a `Button` whose child is a bordered `Box`. A Button may only hold strings, `Text` and one card `Box`, and needs a `label` when it holds a Box.
- Hooks in this file also log Claude's edits (`tool.call`), hand over notes on first touch (`tool.call`), and ask before unrelated edits while focused (`tool.check`).
- `tool.run` only loads when its matcher names the tool as a string literal. A constant there makes the whole module fail to load.
- State that must survive a reload lives in atoms declared in `types/index.d.ts`. Change an atom's `shape` tag when its fields change.
- The feature index is not put in the system prompt: `prompt.compose` did not reach agents in a live desktop session. It rides with the session's first prompt (`prompt.submit`) for the main conversation, and with a subagent's first opened file.
- Notes handed over are tracked per loop (`main` or the subagent's id), and the main conversation's list is cleared on every new prompt.
- 2026-12-18: $.agent.spawn may answer with no agentId (the test kit never gives one): the started agent is then found in $.agent.list() by its description. The next test is started from a $.clock.after timer, not inside the agent.report hook, so it does not count as nested under the report.
- 2026-12-18: Test with: cd to the project root, then "$HOME/Library/Application Support/Claude/claude-code/2.1.347/868551ef31b5/claude.app/Contents/MacOS/claude" plugin test plugins/codeblocks-pane (about 0.3s, 11 tests). tests/pane.test.tsx has no test for the command.run hook (/codeblocks, /codeblocks map, /codeblocks focus, /codeblocks test): the test kit can drive it with $.command.run({ command: 'codeblocks', args: 'focus cart' }) and read the reply's .text.
- 2026-12-18: There is no call to stop a subagent. Stop works by refusing the agent's tool calls in tool.check (deny), dropping its report in agent.report, and ignoring its update_blocks; the agent ends at its next step.
- 2026-12-18: tests.running is a list of runs, one per block; an agent's run is found with runOf(tests, agentId). Only Test all uses the queue and the cap of four; a single Test press always starts at once.
- 2026-12-18: Caught errors live on the block as `error` (text, file, line, excerpt, from, command). `catchFaults` in register.tsx sets and clears them; `setStatus` always drops `error`, so any verdict from a person, a test or update_blocks replaces a caught error. A fault from a command clears only when the same normalised command (see `sameCommand`) runs again without failing there.
- 2026-12-23: On the desktop app one cell is about 17.5px at 2x: a 28-cell button is ~490px wide with ~24 cells inside its padding, and panes are often only 390-510pt wide. Text beside or inside a button must have a bounded `width` in cells, or it grows the row and the slot wraps under the button.
