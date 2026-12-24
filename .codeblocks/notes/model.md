# Map rules

- Pure functions only: no `$`, no state. That is what lets the tests call them directly.
- A block that has sub-blocks and no files of its own takes its status from its parts. One broken part makes it broken; one untested part keeps it from green.
- `computeLevel` shows two levels at once: the blocks under the current view and each one's own blocks. Deeper levels need the view moved.
- `connectionsOf` lifts every connection to the top-most block outside the one asked about, so a feature's ties are named at feature level.
- `outsideFocus` passes a file that belongs to a connected block, and a new file in a folder the focused block already uses. Everything else is "outside".
- `featureIndex` deliberately leaves status out, so the instructions only change when the map does.
- 2026-12-18: `findFaults` has a loose pattern for a command that failed and a strict one for output of a command that exited 0 or text someone typed. In strict mode a line where code sits between the place and the error word is treated as a search result, not a report.
- 2026-12-23: A Python traceback quotes each frame's code, and that code often names an error (`raise ValueError(...)`, a comment). isQuotedCode skips those lines; without it the quoted line was taken as the error text.
- 2026-12-24: readFlagRun finds a flag by its test's name in the runner output. For the reason it failed, it reads the lines under that name up to the next test and prefers Expected/Received lines over a bare error line.
