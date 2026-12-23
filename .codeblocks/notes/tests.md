# Tests

- Run with the app's own engine, not the older `claude` on the PATH: the PATH one (2.1.318) does not know `tool.run` and reports the module as failing to load.
- Each test stands in for the engine: a call on `$` is answered with `{ value }`, an event with its own result.
- Tests that start a session need `mock.clock(on)` and an `fs.stat` answer, because the pane starts a file watcher.
- 2026-12-18: An endless Progress is drawn by the test kit as a Text reading '<label> Running…'; read strips from Text elements, not from Progress.
- 2026-12-23: Work at the end of a turn runs beside the turn, so a test must wait for what it leaves: `until(settle, () => condition)` in more.test.tsx redraws the pane until the condition holds.
