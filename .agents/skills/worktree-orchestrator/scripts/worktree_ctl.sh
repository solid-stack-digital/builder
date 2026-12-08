#!/usr/bin/env bash
set -euo pipefail

# Deterministic helper for worktree-orchestrator skill.
# Manages git worktrees, runtime env bootstrap, state tracking in .git/,
# conflict pre-flight checks, safe parent-branch merging, and cleanup.

SCRIPT_NAME="$(basename "$0")"

usage() {
  cat <<EOF
Usage: $SCRIPT_NAME <command> [args]

Commands:
  provision <plan-path> [slug]     Create worktree + branch, bootstrap .env & deps, record state
  resolve-provision <target>       Create a 3rd worktree from parent HEAD & start merging <target> for conflict resolution
  diagnose <target>                Identify causing branches/commits & related plans for a conflicted worker
  update <target> <status> [opts]  Update worker state (--session-id ID, --note TEXT)
  preflight <target>               Run in-worktree conflict check & parent dirty-tree overlap check
  merge <target>                   Run preflight, merge into parent branch, and clean up worktree
  status                           Print current orchestrator state and active worktrees
  cleanup <target>                 Abort/remove worktree and delete branch (--force to drop unmerged)
  prune                            Remove merged/aborted entries from state file

<target> can be a branch name (wt/...) or slug.
EOF
}

die() {
  echo "ERROR: $*" >&2
  exit 1
}

require_repo() {
  REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || die "Not inside a git repository."
  GIT_COMMON_DIR="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
  STATE_FILE="$GIT_COMMON_DIR/worktree-orchestrator-state.json"
  LOG_DIR="$GIT_COMMON_DIR/worktree-logs"
  ORCH_LOG="$GIT_COMMON_DIR/worktree-orchestrator.log"
  RUNBOOK_FILE="$GIT_COMMON_DIR/worktree-workers.md"
  CTL_PATH="$REPO_ROOT/.agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh"
  [ -x "$CTL_PATH" ] || CTL_PATH="$0"
}

log_event() {
  local event="$1"
  local slug="$2"
  local details="${3:-}"
  mkdir -p "$LOG_DIR"
  printf '[%s] [%-15s] slug=%s%s\n' "$(date -Iseconds)" "$event" "$slug" "${details:+ $details}" >> "$ORCH_LOG"
}

render_runbook() {
  python3 - "$STATE_FILE" "$RUNBOOK_FILE" "$ORCH_LOG" "$LOG_DIR" "$CTL_PATH" <<'PY'
import json, os, sys
from datetime import datetime

state_file, runbook_file, orch_log, log_dir, ctl_path = sys.argv[1:]
if not os.path.exists(state_file):
    sys.exit(0)
with open(state_file) as f:
    workers = json.load(f).get("workers", {})

now = datetime.now().astimezone().isoformat(timespec="seconds")
active = {k: v for k, v in workers.items() if v.get("status") not in ("merged", "aborted")}
finished = {k: v for k, v in workers.items() if v.get("status") in ("merged", "aborted")}

lines = [
    "# Worktree Orchestrator — Recovery & Operations Runbook",
    "",
    f"- **Updated:** `{now}`",
    f"- **State JSON:** `{state_file}`",
    f"- **Event Log:** `{orch_log}`",
    f"- **Worker Logs:** `{log_dir}/`",
    "",
    "## Global Commands",
    "```bash",
    f"# Check status of all tracked worktrees",
    f"{ctl_path} status",
    "",
    f"# Tail all worker streams + orchestrator events",
    f"tail -f {orch_log} {log_dir}/*.log",
    "",
    f"# Prune merged/aborted entries from state",
    f"{ctl_path} prune",
    "```",
    "",
    f"## Active Workers ({len(active)})",
    "",
]

if not active:
    lines.append("_No active workers._\n")
else:
    for slug, w in active.items():
        status = w.get("status", "?")
        branch = w.get("branch", "?")
        parent = w.get("parent_branch", "?")
        wt_path = w.get("worktree_path", "?")
        plan_path = w.get("plan_path", "?")
        plan_snapshot = w.get("plan_snapshot", plan_path)
        session_id = w.get("session_id", "unrecorded")
        log_path = w.get("log_path", f"{log_dir}/{slug}.log")
        note = w.get("note", "")
        lines.extend([
            f"### `{slug}` — `{status}`",
            f"- **Branch:** `{branch}` (from `{parent}`)",
            f"- **Worktree:** `{wt_path}`",
            f"- **Plan:** `{plan_path}` (snapshot: `{plan_snapshot}`)",
            f"- **Session ID:** `{session_id}`",
            f"- **Worker Log:** `{log_path}`",
            f"- **Created / Updated:** `{w.get('created_at', '?')}` / `{w.get('updated_at', '?')}`",
        ])
        if note:
            lines.append(f"- **Note:** {note}")
        lines.extend([
            "",
            "**See progress:**",
            "```bash",
            f"tail -f {log_path}",
            f"git -C {wt_path} status -s && git -C {wt_path} log -n 5 --oneline",
            "```",
            "",
            "**Preflight & Merge (if orchestrator is down):**",
            "```bash",
            f"{ctl_path} preflight {slug}",
            f"{ctl_path} merge {slug}",
            "```",
            "",
            "**Kill / Abort:**",
            "- If the orchestrator is alive, ask it to kill subagent session `" + str(session_id) + "`.",
            "- If the orchestrator is down, in-process subagents normally exit with it (or stop via harness UI); for headless CLI workers run `pkill -f \"" + str(wt_path) + "\"`.",
            "- Remove the worktree and branch:",
            "```bash",
            f"{ctl_path} cleanup {slug} --force",
            "```",
            "",
        ])

if finished:
    lines.extend([f"## Finished Workers ({len(finished)})", ""])
    for slug, w in finished.items():
        extra = f" — merge `{w['merge_commit'][:8]}`" if w.get("merge_commit") else ""
        lines.append(f"- `{slug}` (`{w.get('status', '?')}`{extra}) — updated `{w.get('updated_at', '?')}`")
    lines.append("")

tmp = runbook_file + ".tmp"
with open(tmp, "w") as f:
    f.write("\n".join(lines))
os.replace(tmp, runbook_file)
PY
}

init_state() {
  if [ ! -f "$STATE_FILE" ]; then
    printf '{"workers":{}}\n' > "$STATE_FILE"
  fi
}

# Resolve target (slug or branch) to JSON fields via python3
resolve_worker() {
  local target="$1"
  python3 - "$STATE_FILE" "$target" <<'PY'
import json, sys
state_file, target = sys.argv[1], sys.argv[2]
with open(state_file) as f:
    data = json.load(f)
workers = data.get("workers", {})
w = workers.get(target)
if not w:
    for slug, info in workers.items():
        if info.get("branch") == target or info.get("worktree_path") == target:
            w = info
            break
if not w:
    sys.exit(1)
print(json.dumps(w))
PY
}

state_upsert() {
  local slug="$1"
  local payload_json="$2"
  python3 - "$STATE_FILE" "$slug" "$payload_json" <<'PY'
import fcntl, json, os, sys
state_file, slug, payload = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
lock_file = state_file + ".lock"
with open(lock_file, "w") as lf:
    fcntl.flock(lf, fcntl.LOCK_EX)
    if os.path.exists(state_file):
        with open(state_file) as f:
            data = json.load(f)
    else:
        data = {"workers": {}}
    existing = data.setdefault("workers", {}).get(slug, {})
    existing.update(payload)
    data["workers"][slug] = existing
    tmp = state_file + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, state_file)
PY
  render_runbook
}

derive_slug() {
  local plan_path="$1"
  local base
  base="$(basename "$plan_path" .md)"
  base="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')"
  [ -n "$base" ] || base="plan"
  printf '%s-%s' "$base" "$(date +%H%M%S)"
}

ensure_worktrees_ignored() {
  local wt_dir="$REPO_ROOT/.worktrees"
  if ! git -C "$REPO_ROOT" check-ignore -q "$wt_dir" 2>/dev/null; then
    local exclude_file="$GIT_COMMON_DIR/info/exclude"
    mkdir -p "$(dirname "$exclude_file")"
    if ! grep -qxF ".worktrees/" "$exclude_file" 2>/dev/null; then
      printf '\n.worktrees/\n' >> "$exclude_file"
    fi
  fi
}

link_env_files() {
  local wt_path="$1"
  local linked=()
  shopt -s nullglob dotglob
  for f in "$REPO_ROOT"/.env*; do
    [ -f "$f" ] || continue
    local name
    name="$(basename "$f")"
    case "$name" in
      *.example|*.sample|*.template) continue ;;
    esac
    if [ ! -e "$wt_path/$name" ]; then
      ln -s "$f" "$wt_path/$name"
      linked+=("$name")
    fi
  done
  shopt -u nullglob dotglob
  printf '%s' "${linked[*]:-none}"
}

detect_pkg_manager() {
  if [ -f "$REPO_ROOT/pnpm-lock.yaml" ]; then
    echo "pnpm"
  elif [ -f "$REPO_ROOT/bun.lockb" ] || [ -f "$REPO_ROOT/bun.lock" ]; then
    echo "bun"
  elif [ -f "$REPO_ROOT/yarn.lock" ]; then
    echo "yarn"
  elif [ -f "$REPO_ROOT/package-lock.json" ]; then
    echo "npm"
  else
    echo "none"
  fi
}

bootstrap_deps() {
  local wt_path="$1"
  local pkg_mgr="$2"
  local strategy="none"

  case "$pkg_mgr" in
    pnpm)
      if command -v pnpm >/dev/null 2>&1; then
        if pnpm --dir "$wt_path" install --offline --frozen-lockfile >/dev/null 2>&1; then
          strategy="pnpm-offline"
        elif [ -d "$REPO_ROOT/node_modules" ] && [ ! -e "$wt_path/node_modules" ]; then
          ln -s "$REPO_ROOT/node_modules" "$wt_path/node_modules"
          strategy="symlink-node_modules"
        fi
      fi
      ;;
    bun)
      if command -v bun >/dev/null 2>&1; then
        if (cd "$wt_path" && bun install --frozen-lockfile --offline >/dev/null 2>&1); then
          strategy="bun-offline"
        elif [ -d "$REPO_ROOT/node_modules" ] && [ ! -e "$wt_path/node_modules" ]; then
          ln -s "$REPO_ROOT/node_modules" "$wt_path/node_modules"
          strategy="symlink-node_modules"
        fi
      fi
      ;;
    yarn)
      if command -v yarn >/dev/null 2>&1; then
        if (cd "$wt_path" && yarn install --offline --frozen-lockfile >/dev/null 2>&1); then
          strategy="yarn-offline"
        elif [ -d "$REPO_ROOT/node_modules" ] && [ ! -e "$wt_path/node_modules" ]; then
          ln -s "$REPO_ROOT/node_modules" "$wt_path/node_modules"
          strategy="symlink-node_modules"
        fi
      fi
      ;;
    npm)
      if [ -d "$REPO_ROOT/node_modules" ] && [ ! -e "$wt_path/node_modules" ]; then
        ln -s "$REPO_ROOT/node_modules" "$wt_path/node_modules"
        strategy="symlink-node_modules"
      elif command -v npm >/dev/null 2>&1; then
        if (cd "$wt_path" && npm ci --offline >/dev/null 2>&1); then
          strategy="npm-ci-offline"
        fi
      fi
      ;;
    none)
      if [ -d "$REPO_ROOT/node_modules" ] && [ ! -e "$wt_path/node_modules" ]; then
        ln -s "$REPO_ROOT/node_modules" "$wt_path/node_modules"
        strategy="symlink-node_modules"
      fi
      ;;
  esac
  echo "$strategy"
}

remove_bootstrap_symlinks() {
  local wt_path="$1"
  shopt -s nullglob dotglob
  for f in "$wt_path"/.env* "$wt_path/node_modules"; do
    if [ -L "$f" ]; then
      rm -f "$f"
    fi
  done
  shopt -u nullglob dotglob
}

cmd_provision() {
  local plan_path="${1:-}"
  local custom_slug="${2:-}"
  [ -n "$plan_path" ] || die "provision requires <plan-path>"

  if [ ! -f "$plan_path" ] && [ -f "$REPO_ROOT/$plan_path" ]; then
    plan_path="$REPO_ROOT/$plan_path"
  fi
  [ -f "$plan_path" ] || die "Plan file not found: $plan_path"
  plan_path="$(cd "$(dirname "$plan_path")" && pwd -P)/$(basename "$plan_path")"

  local slug
  if [ -n "$custom_slug" ]; then
    slug="$custom_slug"
  else
    slug="$(derive_slug "$plan_path")"
  fi

  local branch="wt/$slug"
  local wt_path="$REPO_ROOT/.worktrees/$slug"
  local parent_branch
  parent_branch="$(git -C "$REPO_ROOT" branch --show-current)"
  [ -n "$parent_branch" ] || die "Parent repo is in detached HEAD state; check out a branch first."
  local base_commit
  base_commit="$(git -C "$REPO_ROOT" rev-parse HEAD)"

  ensure_worktrees_ignored
  mkdir -p "$REPO_ROOT/.worktrees"

  [ ! -e "$wt_path" ] || die "Worktree path already exists: $wt_path"
  git -C "$REPO_ROOT" worktree add -b "$branch" "$wt_path" HEAD >&2

  local env_linked pkg_mgr dep_strategy now_iso log_path plan_snapshot
  env_linked="$(link_env_files "$wt_path")"
  pkg_mgr="$(detect_pkg_manager)"
  dep_strategy="$(bootstrap_deps "$wt_path" "$pkg_mgr")"
  now_iso="$(date -Iseconds)"
  mkdir -p "$LOG_DIR"
  log_path="$LOG_DIR/$slug.log"
  plan_snapshot="$LOG_DIR/$slug.plan.md"
  cp "$plan_path" "$plan_snapshot"
  printf '[%s] [PROVISION] slug=%s branch=%s worktree=%s plan=%s snapshot=%s\n' "$now_iso" "$slug" "$branch" "$wt_path" "$plan_path" "$plan_snapshot" > "$log_path"

  local payload
  payload="$(python3 - "$slug" "$branch" "$wt_path" "$parent_branch" "$base_commit" "$plan_path" "$plan_snapshot" "$pkg_mgr" "$dep_strategy" "$log_path" "$now_iso" <<'PY'
import json, sys
slug, branch, wt_path, parent_branch, base_commit, plan_path, plan_snapshot, pkg_mgr, dep_strategy, log_path, now_iso = sys.argv[1:]
print(json.dumps({
    "slug": slug,
    "branch": branch,
    "worktree_path": wt_path,
    "parent_branch": parent_branch,
    "base_commit": base_commit,
    "plan_path": plan_path,
    "plan_snapshot": plan_snapshot,
    "pkg_manager": pkg_mgr,
    "dep_strategy": dep_strategy,
    "log_path": log_path,
    "status": "running",
    "created_at": now_iso,
    "updated_at": now_iso,
}))
PY
)"
  log_event "PROVISION" "$slug" "branch=$branch wt=$wt_path plan=$plan_path"
  state_upsert "$slug" "$payload"

  echo "$payload" | python3 -m json.tool
}

cmd_update() {
  local target="${1:-}"
  local new_status="${2:-}"
  shift 2 || die "update requires <target> <status>"
  local session_id=""
  local note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --session-id) session_id="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "Unknown option for update: $1" ;;
    esac
  done

  local wjson slug
  wjson="$(resolve_worker "$target")" || die "Worker not found: $target"
  slug="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["slug"])' "$wjson")"

  local payload
  payload="$(python3 - "$new_status" "$session_id" "$note" "$(date -Iseconds)" <<'PY'
import json, sys
status, session_id, note, now_iso = sys.argv[1:]
d = {"status": status, "updated_at": now_iso}
if session_id:
    d["session_id"] = session_id
if note:
    d["note"] = note
print(json.dumps(d))
PY
)"
  log_event "UPDATE" "$slug" "status=$new_status${session_id:+ session_id=$session_id}${note:+ note=$note}"
  state_upsert "$slug" "$payload"
  echo "Updated $slug -> $new_status"
}

attribute_conflicts() {
  local target="$1"
  local conflicts_nl="${2:-}"
  local wjson
  wjson="$(resolve_worker "$target")" || die "Worker not found: $target"
  python3 - "$REPO_ROOT" "$STATE_FILE" "$wjson" "$conflicts_nl" <<'PY'
import json, os, re, subprocess, sys

repo, state_file, wjson, conflicts_nl = sys.argv[1:]
w = json.loads(wjson)
with open(state_file) as f:
    workers = json.load(f).get("workers", {})

branch = w["branch"]
parent_branch = w["parent_branch"]
base_commit = w.get("base_commit") or subprocess.check_output(
    ["git", "-C", repo, "merge-base", parent_branch, branch], text=True
).strip()
conflicts = [c for c in conflicts_nl.splitlines() if c.strip()]

if not conflicts:
    # Re-run dry check if caller didn't pass conflict list
    wt_path = w["worktree_path"]
    if os.path.isdir(wt_path):
        p = subprocess.run(
            ["git", "-C", wt_path, "merge", "--no-commit", "--no-ff", parent_branch],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        if p.returncode != 0:
            out = subprocess.check_output(
                ["git", "-C", wt_path, "diff", "--name-only", "--diff-filter=U"],
                text=True,
            )
            conflicts = [c for c in out.splitlines() if c.strip()]
        subprocess.run(
            ["git", "-C", wt_path, "merge", "--abort"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )

parent_causes = []
if conflicts:
    log_out = subprocess.check_output(
        ["git", "-C", repo, "log", "--format=%H\t%s", f"{base_commit}..{parent_branch}", "--", *conflicts],
        text=True,
    )
    seen = set()
    for line in log_out.splitlines():
        if "\t" not in line:
            continue
        sha, subj = line.split("\t", 1)
        if sha in seen:
            continue
        seen.add(sha)
        source_branch = None
        plan_path = None
        plan_snapshot = None
        m = re.match(r"^Merge plan:\s*(\S+)", subj)
        if m:
            other_slug = m.group(1)
            other = workers.get(other_slug)
            if other:
                source_branch = other.get("branch")
                plan_path = other.get("plan_path")
                plan_snapshot = other.get("plan_snapshot")
        if not plan_path:
            # Also check if this commit or its merge parent touched a plan file
            files_out = subprocess.check_output(
                ["git", "-C", repo, "diff-tree", "--no-commit-id", "--name-only", "-r", sha],
                text=True,
            )
            for fp in files_out.splitlines():
                if fp.endswith(".md") and ("/plans/" in fp or fp.startswith("plans/")):
                    plan_path = os.path.join(repo, fp)
                    break
        parent_causes.append({
            "commit": sha,
            "subject": subj,
            "source_branch": source_branch or parent_branch,
            "plan_path": plan_path,
            "plan_snapshot": plan_snapshot,
        })

print(json.dumps({
    "slug": w["slug"],
    "branch": branch,
    "parent_branch": parent_branch,
    "base_commit": base_commit,
    "incoming_plan": w.get("plan_snapshot") or w.get("plan_path"),
    "incoming_plan_path": w.get("plan_path"),
    "conflicting_files": conflicts,
    "parent_causes": parent_causes,
}, indent=2))
PY
}

cmd_diagnose() {
  local target="${1:-}"
  [ -n "$target" ] || die "diagnose requires <target>"
  attribute_conflicts "$target" ""
}

cmd_resolve_provision() {
  local target="${1:-}"
  [ -n "$target" ] || die "resolve-provision requires <target>"

  local attr_json
  attr_json="$(attribute_conflicts "$target" "")"

  local orig_slug orig_branch parent_branch incoming_plan incoming_plan_path
  read -r orig_slug orig_branch parent_branch incoming_plan incoming_plan_path < <(python3 -c '
import json, sys
d = json.loads(sys.argv[1])
print(d["slug"], d["branch"], d["parent_branch"], d.get("incoming_plan") or "", d.get("incoming_plan_path") or "")
' "$attr_json")

  local current_parent
  current_parent="$(git -C "$REPO_ROOT" branch --show-current)"
  [ "$current_parent" = "$parent_branch" ] || die "Parent repo is on '$current_parent', expected '$parent_branch'"

  local ts slug branch wt_path base_commit
  ts="$(date +%H%M%S)"
  slug="resolve-${orig_slug}-${ts}"
  branch="wt/$slug"
  wt_path="$REPO_ROOT/.worktrees/$slug"
  base_commit="$(git -C "$REPO_ROOT" rev-parse HEAD)"

  ensure_worktrees_ignored
  mkdir -p "$REPO_ROOT/.worktrees"
  [ ! -e "$wt_path" ] || die "Worktree path already exists: $wt_path"

  git -C "$REPO_ROOT" worktree add -b "$branch" "$wt_path" HEAD >&2

  local env_linked pkg_mgr dep_strategy now_iso log_path
  env_linked="$(link_env_files "$wt_path")"
  pkg_mgr="$(detect_pkg_manager)"
  dep_strategy="$(bootstrap_deps "$wt_path" "$pkg_mgr")"
  now_iso="$(date -Iseconds)"
  mkdir -p "$LOG_DIR"
  log_path="$LOG_DIR/$slug.log"
  printf '[%s] [RESOLVE_PROVISION] slug=%s branch=%s resolves=%s (%s)\n' "$now_iso" "$slug" "$branch" "$orig_slug" "$orig_branch" > "$log_path"

  # Start the merge inside the 3rd worktree so conflict markers are materialized for the resolver subagent
  git -C "$wt_path" merge --no-commit --no-ff "$orig_branch" >/dev/null 2>&1 || true

  local payload
  payload="$(python3 - "$slug" "$branch" "$wt_path" "$parent_branch" "$base_commit" "$incoming_plan_path" "$incoming_plan" "$pkg_mgr" "$dep_strategy" "$log_path" "$now_iso" "$orig_slug" "$orig_branch" "$attr_json" <<'PY'
import json, sys
(
    slug, branch, wt_path, parent_branch, base_commit,
    incoming_plan_path, incoming_plan, pkg_mgr, dep_strategy,
    log_path, now_iso, orig_slug, orig_branch, attr_json
) = sys.argv[1:]
attr = json.loads(attr_json)
print(json.dumps({
    "slug": slug,
    "branch": branch,
    "worktree_path": wt_path,
    "parent_branch": parent_branch,
    "base_commit": base_commit,
    "plan_path": incoming_plan_path,
    "plan_snapshot": incoming_plan,
    "resolves_slug": orig_slug,
    "resolves_branch": orig_branch,
    "conflicting_files": attr.get("conflicting_files", []),
    "parent_causes": attr.get("parent_causes", []),
    "pkg_manager": pkg_mgr,
    "dep_strategy": dep_strategy,
    "log_path": log_path,
    "status": "running",
    "created_at": now_iso,
    "updated_at": now_iso,
}))
PY
)"
  log_event "RESOLVE_PROVISION" "$slug" "branch=$branch resolves=$orig_slug wt=$wt_path"
  state_upsert "$slug" "$payload"
  echo "$payload" | python3 -m json.tool
}

cmd_preflight() {
  local target="${1:-}"
  [ -n "$target" ] || die "preflight requires <target>"

  local wjson slug branch wt_path parent_branch
  wjson="$(resolve_worker "$target")" || die "Worker not found: $target"
  read -r slug branch wt_path parent_branch < <(python3 -c '
import json, sys
w = json.loads(sys.argv[1])
print(w["slug"], w["branch"], w["worktree_path"], w["parent_branch"])
' "$wjson")

  [ -d "$wt_path" ] || die "Worktree directory missing: $wt_path"

  # 1. Check worker worktree has no uncommitted tracked changes
  if [ -n "$(git -C "$wt_path" status --porcelain --untracked-files=no)" ]; then
    echo "PREFLIGHT_FAIL: Uncommitted changes remain in worktree $wt_path" >&2
    git -C "$wt_path" status --short >&2
    return 4
  fi

  # 2. Check current parent branch matches
  local current_parent
  current_parent="$(git -C "$REPO_ROOT" branch --show-current)"
  if [ "$current_parent" != "$parent_branch" ]; then
    echo "PREFLIGHT_FAIL: Parent repo is on '$current_parent', expected '$parent_branch'" >&2
    return 4
  fi

  # 3. In-worktree dry merge test against parent branch
  local merge_head_path
  merge_head_path="$(git -C "$wt_path" rev-parse --git-path MERGE_HEAD)"
  if ! git -C "$wt_path" merge --no-commit --no-ff "$parent_branch" >/dev/null 2>&1; then
    local conflicts attr_json
    conflicts="$(git -C "$wt_path" diff --name-only --diff-filter=U || true)"
    git -C "$wt_path" merge --abort >/dev/null 2>&1 || true
    attr_json="$(attribute_conflicts "$slug" "$conflicts")"
    log_event "CONFLICT_PAUSED" "$slug" "conflicts=$conflicts"
    state_upsert "$slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"conflict_paused","note":sys.argv[1],"updated_at":sys.argv[2]}))' "Git conflict on: $conflicts" "$(date -Iseconds)")"
    echo "CONFLICT_PAUSED: Git merge conflict between $branch and $parent_branch:"
    printf '%s\n' "$conflicts"
    python3 - "$attr_json" <<'PY'
import json, sys
info = json.loads(sys.argv[1])
if info.get("incoming_plan"):
    print(f"INCOMING_PLAN: {info['incoming_plan']}")
for p in info.get("parent_causes", []):
    plan = p.get("plan_path") or "(no linked plan)"
    src_branch = p.get("source_branch") or info.get("parent_branch")
    print(f"CAUSING_CHANGE: commit={p['commit'][:8]} branch={src_branch} plan={plan} subject={p['subject']}")
PY
    return 2
  fi
  if [ -f "$merge_head_path" ]; then
    git -C "$wt_path" merge --abort >/dev/null 2>&1 || true
  fi

  # 4. Parent dirty-tree overlap check (ignores untracked plans & non-overlapping files)
  local overlaps
  overlaps="$(python3 - "$REPO_ROOT" "$parent_branch" "$branch" <<'PY'
import subprocess, sys
repo, parent, branch = sys.argv[1:]
worker_files = set(
    subprocess.check_output(
        ["git", "-C", repo, "diff", "--name-only", f"{parent}...{branch}"],
        text=True,
    ).splitlines()
)
if not worker_files:
    sys.exit(0)
raw = subprocess.check_output(["git", "-C", repo, "status", "--porcelain=v1", "-z"])
entries = raw.split(b"\0")
dirty = set()
i = 0
while i < len(entries):
    e = entries[i]
    if not e:
        i += 1
        continue
    status = e[:2].decode("utf-8", errors="replace")
    path = e[3:].decode("utf-8", errors="replace")
    dirty.add(path)
    if "R" in status or "C" in status:
        i += 1
        if i < len(entries) and entries[i]:
            dirty.add(entries[i].decode("utf-8", errors="replace"))
    i += 1
for p in sorted(worker_files & dirty):
    print(p)
PY
)"

  if [ -n "$overlaps" ]; then
    log_event "OVERLAP_PAUSED" "$slug" "parent_dirty_overlap"
    state_upsert "$slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"conflict_paused","note":sys.argv[1],"updated_at":sys.argv[2]}))' "Parent dirty-tree overlap" "$(date -Iseconds)")"
    echo "PARENT_OVERLAP_PAUSED: Parent working tree has uncommitted/untracked edits colliding with $branch:"
    printf '%s\n' "$overlaps"
    return 3
  fi

  log_event "PREFLIGHT_OK" "$slug" "branch=$branch into=$parent_branch"
  state_upsert "$slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"ready_to_merge","note":"","updated_at":sys.argv[1]}))' "$(date -Iseconds)")"
  echo "PREFLIGHT_OK: $branch -> $parent_branch is conflict-free."
  return 0
}

cmd_merge() {
  local target="${1:-}"
  [ -n "$target" ] || die "merge requires <target>"

  cmd_preflight "$target"

  local wjson slug branch wt_path parent_branch resolves_slug resolves_branch
  wjson="$(resolve_worker "$target")"
  read -r slug branch wt_path parent_branch resolves_slug resolves_branch < <(python3 -c '
import json, sys
w = json.loads(sys.argv[1])
print(w["slug"], w["branch"], w["worktree_path"], w["parent_branch"], w.get("resolves_slug") or "", w.get("resolves_branch") or "")
' "$wjson")

  git -C "$REPO_ROOT" merge --no-ff "$branch" -m "Merge plan: $slug"
  local merge_sha
  merge_sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"

  remove_bootstrap_symlinks "$wt_path"
  git -C "$REPO_ROOT" worktree remove "$wt_path"
  git -C "$REPO_ROOT" branch -d "$branch"

  log_event "MERGED" "$slug" "branch=$branch into=$parent_branch commit=$merge_sha"
  [ -f "$LOG_DIR/$slug.log" ] && printf '[%s] [MERGED] commit=%s into=%s\n' "$(date -Iseconds)" "$merge_sha" "$parent_branch" >> "$LOG_DIR/$slug.log"
  state_upsert "$slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"merged","merge_commit":sys.argv[1],"updated_at":sys.argv[2]}))' "$merge_sha" "$(date -Iseconds)")"
  echo "MERGED: $branch into $parent_branch ($merge_sha) and cleaned up $wt_path."

  # If this was a conflict-resolution branch, also mark/clean up the original paused worker
  if [ -n "$resolves_slug" ]; then
    local orig_json orig_wt orig_br
    if orig_json="$(resolve_worker "$resolves_slug" 2>/dev/null)"; then
      read -r orig_wt orig_br < <(python3 -c '
import json, sys
w = json.loads(sys.argv[1])
print(w.get("worktree_path") or "", w.get("branch") or "")
' "$orig_json")
      if [ -n "$orig_wt" ] && [ -d "$orig_wt" ]; then
        remove_bootstrap_symlinks "$orig_wt"
        git -C "$REPO_ROOT" worktree remove --force "$orig_wt"
      fi
      if [ -n "$orig_br" ] && git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$orig_br"; then
        git -C "$REPO_ROOT" branch -D "$orig_br"
      fi
      log_event "MERGED_VIA_RESOLVER" "$resolves_slug" "resolver=$slug commit=$merge_sha"
      state_upsert "$resolves_slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"merged","merge_commit":sys.argv[1],"note":sys.argv[2],"updated_at":sys.argv[3]}))' "$merge_sha" "Resolved via $slug" "$(date -Iseconds)")"
      echo "RESOLVED_CLEANED_UP: $resolves_slug ($orig_br) merged via $slug."
    fi
  fi
}

cmd_status() {
  python3 - "$STATE_FILE" "$REPO_ROOT" <<'PY'
import json, os, subprocess, sys
state_file, repo = sys.argv[1], sys.argv[2]
with open(state_file) as f:
    workers = json.load(f).get("workers", {})
if not workers:
    print("No tracked worktree workers.")
    sys.exit(0)
wt_out = subprocess.check_output(["git", "-C", repo, "worktree", "list", "--porcelain"], text=True)
live_wts = {line.split(" ", 1)[1] for line in wt_out.splitlines() if line.startswith("worktree ")}
print(f"{'SLUG':<32} {'STATUS':<16} {'BRANCH':<34} {'WT_EXISTS':<9} {'PLAN'}")
print("-" * 115)
for slug, w in workers.items():
    wt_exists = "yes" if w.get("worktree_path") in live_wts else "no"
    plan = os.path.basename(w.get("plan_path", ""))
    print(f"{slug:<32} {w.get('status','?'):<16} {w.get('branch','?'):<34} {wt_exists:<9} {plan}")
    if w.get("note"):
        print(f"  note: {w['note']}")
PY
}

cmd_cleanup() {
  local target="${1:-}"
  local force="${2:-}"
  [ -n "$target" ] || die "cleanup requires <target>"

  local wjson slug branch wt_path
  wjson="$(resolve_worker "$target")" || die "Worker not found: $target"
  read -r slug branch wt_path < <(python3 -c '
import json, sys
w = json.loads(sys.argv[1])
print(w["slug"], w["branch"], w["worktree_path"])
' "$wjson")

  if [ -d "$wt_path" ]; then
    remove_bootstrap_symlinks "$wt_path"
    if [ "$force" = "--force" ]; then
      git -C "$REPO_ROOT" worktree remove --force "$wt_path"
    else
      git -C "$REPO_ROOT" worktree remove "$wt_path"
    fi
  fi

  if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch"; then
    if [ "$force" = "--force" ]; then
      git -C "$REPO_ROOT" branch -D "$branch"
    else
      git -C "$REPO_ROOT" branch -d "$branch"
    fi
  fi

  log_event "ABORTED" "$slug" "branch=$branch force=${force:-no}"
  [ -f "$LOG_DIR/$slug.log" ] && printf '[%s] [ABORTED] branch=%s\n' "$(date -Iseconds)" "$branch" >> "$LOG_DIR/$slug.log"
  state_upsert "$slug" "$(python3 -c 'import json,sys; print(json.dumps({"status":"aborted","updated_at":sys.argv[1]}))' "$(date -Iseconds)")"
  echo "CLEANED_UP: $slug ($branch)"
}

cmd_prune() {
  python3 - "$STATE_FILE" <<'PY'
import fcntl, json, os, sys
state_file = sys.argv[1]
with open(state_file + ".lock", "w") as lf:
    fcntl.flock(lf, fcntl.LOCK_EX)
    with open(state_file) as f:
        data = json.load(f)
    before = len(data.get("workers", {}))
    data["workers"] = {
        k: v for k, v in data.get("workers", {}).items()
        if v.get("status") not in ("merged", "aborted")
    }
    after = len(data["workers"])
    tmp = state_file + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, state_file)
print(f"Pruned {before - after} finished worker(s); {after} active.")
PY
  log_event "PRUNE" "all" "pruned_finished"
  render_runbook
}

main() {
  local cmd="${1:-}"
  [ -n "$cmd" ] || { usage; exit 1; }
  shift

  require_repo
  init_state

  case "$cmd" in
    provision)         cmd_provision "$@" ;;
    resolve-provision) cmd_resolve_provision "$@" ;;
    diagnose)          cmd_diagnose "$@" ;;
    update)            cmd_update "$@" ;;
    preflight)         cmd_preflight "$@" ;;
    merge)             cmd_merge "$@" ;;
    status)            cmd_status ;;
    cleanup)           cmd_cleanup "$@" ;;
    prune)             cmd_prune ;;
    -h|--help|help)    usage ;;
    *) die "Unknown command: $cmd" ;;
  esac
}

main "$@"
