# Project scan

- Files come from `git ls-files` when the project is a git checkout, otherwise from walking folders. Both skip `node_modules`, build output and `.codeblocks`.
- Import resolution covers JavaScript, TypeScript and Python. Other languages are listed as files but get no connections.
- Stops at 1,500 files and marks the scan as cut. Files over 400,000 characters are listed without being analysed.
- Reads go through `$.fs.read` in batches of 12, so a big project means many small calls.
- 2026-12-18: Test command (run from the project root): "$HOME/Library/Application Support/Claude/claude-code/2.1.347/868551ef31b5/claude.app/Contents/MacOS/claude" plugin test plugins/codeblocks-pane. Takes under a second. The scan's tests are 'the scan resolves aliases and relative imports' (analyze, readAliases directly) plus the three map-building tests that drive scanProject through a mocked `git ls-files`. Not covered by any test: the folder-walk fallback when git is absent, Python import resolution, route extraction, digest's budget trimming, and the 1,500-file cut.
