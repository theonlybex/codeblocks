# Project scan

- Files come from `git ls-files` when the project is a git checkout, otherwise from walking folders. Both skip `node_modules`, build output and `.codeblocks`.
- Import resolution covers JavaScript, TypeScript and Python. Other languages are listed as files but get no connections.
- Stops at 1,500 files and marks the scan as cut. Files over 400,000 characters are listed without being analysed.
- Reads go through `$.fs.read` in batches of 12, so a big project means many small calls.
