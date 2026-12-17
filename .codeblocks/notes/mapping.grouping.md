# Grouping

- Asking Claude never falls back to folders by itself. With no answer the mapping fails with a message; the user picks Map by folders explicitly.
- The model answers with folders (`dirs`) and files a block owns. A file nobody claims joins the block that owns most of its folder, and is listed in `autoPlaced`.
- An answer with no HTTP status at all is treated as "offline" and is not retried.
- Statuses survive a re-map only for blocks whose id stays the same.
- 2026-12-17: askModel first asks the 'sonnet' model and, if that fails for a reason other than being offline, retries exactly once with the session's own model ($.session.model()) before giving up with the UNREACHABLE error.
