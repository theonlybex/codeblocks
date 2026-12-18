# How this project is tested

- The plugin's tests run with `claude plugin test plugins/codeblocks-pane`, using Claude Code 2.1.347 or newer.
- The `claude` on this machine's PATH is older (2.1.318) and reports the plugin as failing to load. Use the desktop app's copy instead: it sits under `~/Library/Application Support/Claude/claude-code/<version>/<id>/claude.app/Contents/MacOS/claude`.
- `claude plugin validate .` checks the marketplace file and the plugin's manifest and hooks.
- There is one test file, `plugins/codeblocks-pane/tests/pane.test.tsx`. It covers every feature; the test names say which.
