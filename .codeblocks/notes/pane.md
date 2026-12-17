# Pane

- Everything the user sees is drawn by one `ui.render` hook in `register.tsx`. It reads state with `read($, atom)` and never writes while drawing; presses write through `update`.
- Features are grouped by rolled-up status (Working, Needs testing, Broken). A feature's details open under its own group, not at the bottom of the pane.
- Each block is a `Button` whose child is a bordered `Box`. A Button may only hold strings, `Text` and one card `Box`, and needs a `label` when it holds a Box.
- Hooks in this file also log Claude's edits (`tool.call`), hand over notes on first touch (`tool.call`), and ask before unrelated edits while focused (`tool.check`).
- `tool.run` only loads when its matcher names the tool as a string literal. A constant there makes the whole module fail to load.
- State that must survive a reload lives in atoms declared in `types/index.d.ts`. Change an atom's `shape` tag when its fields change.
- The feature index is not put in the system prompt: `prompt.compose` did not reach agents in a live desktop session. It rides with the session's first prompt (`prompt.submit`) for the main conversation, and with a subagent's first opened file.
- Notes handed over are tracked per loop (`main` or the subagent's id), and the main conversation's list is cleared on every new prompt.
