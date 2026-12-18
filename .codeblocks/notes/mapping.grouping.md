# Grouping

- Asking Claude never falls back to folders by itself. With no answer the mapping fails with a message; the user picks Map by folders explicitly.
- The model answers with folders (`dirs`) and files a block owns. A file nobody claims joins the block that owns most of its folder, and is listed in `autoPlaced`.
- An answer with no HTTP status at all is treated as "offline" and is not retried.
- Statuses survive a re-map only for blocks whose id stays the same.
- 2026-12-17: askModel first asks the 'sonnet' model and, if that fails for a reason other than being offline, retries exactly once with the session's own model ($.session.model()) before giving up with the UNREACHABLE error.
- 2026-12-18: Test command (run from the project root): "$HOME/Library/Application Support/Claude/claude-code/2.1.347/868551ef31b5/claude.app/Contents/MacOS/claude" plugin test plugins/codeblocks-pane. Takes under a second. Grouping's tests: 'every file lands in one block, and edges come from imports' (parseDrafts, assemble), 'a large folder is split into its sub-folders' (draftsFromFolders), and the three buildMap tests with model.complete mocked (answered, offline, by folders). Not covered by any test: the retry with the session's own model after a non-offline failure, and the 'Other' block for files with
