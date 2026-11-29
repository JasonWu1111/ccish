# Sourced, hidden, at the start of every demo tape: `source scripts/demo/env.sh <auto|manual>`.
# A plain prompt; agy and ccish run through masked.mjs; ccish keeps its state in a demo home and
# starts in the given mode; the demo project goes back to its failing state.
export BASH_SILENCE_DEPRECATION_WARNING=1
export PATH="/opt/homebrew/bin:$PATH"
DEMO_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export DEMO_PROJECT="$HOME/.ccish/demo/todo-app"
export CCISH_HOME="$HOME/.ccish/demo/home-$1"
mkdir -p "$CCISH_HOME"
rm -f "$CCISH_HOME/history.jsonl"
if [ "$1" = "auto" ]; then echo '{"agy":{"mode":"auto"}}' > "$CCISH_HOME/preferences.json"; else rm -f "$CCISH_HOME/preferences.json"; fi
AGY_BIN="$(command -v agy)"
agy() { node "$DEMO_REPO/scripts/demo/masked.mjs" "$AGY_BIN" "$@"; }
ccish() { node "$DEMO_REPO/scripts/demo/masked.mjs" node "$DEMO_REPO/dist/ccish.js" "$@"; }
[ -d "$DEMO_PROJECT/.git" ] || bash "$DEMO_REPO/scripts/demo/project.sh" >/dev/null
cd "$DEMO_PROJECT" && git checkout -q -- . && git clean -qfd
export PS1='$ '
