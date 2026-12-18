#!/usr/bin/env bash
# Release a new version of the CodeBlocks plugin to GitHub.
#   scripts/release.sh 0.4.0 "What changed, in one line"
# It sets the version in the plugin and marketplace manifests, runs the checks,
# commits, tags and pushes. People who installed the plugin then get it at
# startup (auto-update on) or see "Version 0.4.0 is out" in the pane.
set -euo pipefail

VERSION="${1:-}"
NOTE="${2:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: scripts/release.sh <version like 0.4.0> \"<what changed>\"" >&2
  exit 1
fi
cd "$(dirname "$0")/.."

# The plugin needs Claude Code 2.1.347 or newer; set CLAUDE_BIN when the
# `claude` on your PATH is older.
CLAUDE="${CLAUDE_BIN:-claude}"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree has uncommitted changes: they will be part of this release."
fi

python3 - "$VERSION" <<'PY'
import json, sys
version = sys.argv[1]
p = 'plugins/codeblocks-pane/.claude-plugin/plugin.json'
d = json.load(open(p)); d['version'] = version
json.dump(d, open(p, 'w'), indent=2); open(p, 'a').write('\n')
p = '.claude-plugin/marketplace.json'
d = json.load(open(p)); d['metadata']['version'] = version
for plugin in d['plugins']:
    if plugin['name'] == 'codeblocks-pane':
        plugin['version'] = version
json.dump(d, open(p, 'w'), indent=2); open(p, 'a').write('\n')
PY

"$CLAUDE" plugin validate .
"$CLAUDE" plugin test plugins/codeblocks-pane

git add .
git commit -m "Release $VERSION${NOTE:+: $NOTE}"
git tag "v$VERSION"
git push
git push origin "v$VERSION"
echo "Released $VERSION."
