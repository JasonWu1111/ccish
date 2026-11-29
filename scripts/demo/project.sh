#!/usr/bin/env bash
# Creates the demo project the tapes record in: a tiny todo list whose test fails.
set -euo pipefail
dir="${DEMO_PROJECT:-$HOME/.ccish/demo/todo-app}"
rm -rf "$dir"
mkdir -p "$dir/src" "$dir/test"
cd "$dir"
cat > package.json <<'EOF'
{
  "name": "todo-app",
  "version": "1.0.0",
  "type": "module",
  "scripts": { "test": "node --test" }
}
EOF
cat > src/todo.js <<'EOF'
/** A small in-memory todo list. */
export class TodoList {
  #items = [];

  add(title) {
    const item = { id: this.#items.length + 1, title, done: false };
    this.#items.push(item);
    return item;
  }

  complete(id) {
    const item = this.#items.find((entry) => entry.id === id);
    if (item) item.done = true;
  }

  /** Items still to do, oldest first. */
  pending() {
    return this.#items.filter((item) => item.done);
  }
}
EOF
cat > test/todo.test.js <<'EOF'
import assert from "node:assert/strict";
import { test } from "node:test";
import { TodoList } from "../src/todo.js";

test("pending lists the items not done yet", () => {
  const list = new TodoList();
  list.add("Write the README");
  list.add("Record the demo");
  list.complete(1);
  assert.deepEqual(
    list.pending().map((item) => item.title),
    ["Record the demo"],
  );
});
EOF
cat > README.md <<'EOF'
# todo-app

A tiny todo list used to try out coding agents.
EOF
git init -q
git add -A
git -c user.name=demo -c user.email=demo@example.com commit -qm "Initial version"
echo "demo project ready: $dir"
