---
name: worktree-orchestrator
description: Orchestrate a continuous stream of implementation plans in isolated git worktrees and branches while keeping the human on the parent branch, then gatekeep-merge conflict-free branches sequentially. Use when the user forwards plan files to run concurrently, asks for worktree stream status, or asks to merge/clean up a worker branch.
---

# Worktree Orchestrator

Coordinate a continuous stream of independent plan files without leaving your parent branch. Each incoming plan gets its own isolated `.worktrees/<slug>` directory and `wt/<slug>` branch, runs asynchronously via a sub-agent, and merges back sequentially **only** when conflict-free and safe against parent-branch edits.

**Script path:** `scripts/worktree_ctl.sh` (relative to this skill directory: `.agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh`).
**Runtime state & logs (auto-gitignored inside `.git/`):**
- `.git/worktree-orchestrator-state.json` — machine state for active/finished workers
- `.git/worktree-orchestrator.log` — append-only orchestrator event timeline
- `.git/worktree-workers.md` — auto-regenerated recovery runbook (status, progress commands, merge/kill/cleanup instructions if the orchestrator goes down)
- `.git/worktree-logs/<slug>.log` — per-worker streamed progress & command output log
- `.git/worktree-logs/<slug>.plan.md` — snapshot of the plan at provision time (so uncommitted/untracked plans are always readable by the subagent)

## Core Rules

1. **Sticky default once used:** Once `worktree-orchestrator` has been invoked in a session, remember to **always use `worktree-orchestrator` by default for any future plan passed to the agent** (even if the plan's header says inline/no subagents), unless the user explicitly tells you not to.
2. **Always commit the passed plan file first.** Before provisioning a worktree or spawning a sub-agent, if `<plan-path>` is untracked or has uncommitted changes on the parent branch, stage and commit **only that specific plan file** with a descriptive commit message (e.g. `docs(plan): add <plan-basename>`). Never stage or commit other files from the parent working tree.
3. **Never edit the parent branch during implementation.** Sub-agents work strictly inside their assigned `.worktrees/<slug>` directory and commit to `wt/<slug>`.
4. **Never block the stream.** After provisioning and dispatching a plan, immediately update state and return control so the user can keep QA-ing or submit the next plan.
5. **Never auto-resolve merge conflicts or overwrite parent edits.** On any conflict or dirty-tree overlap, pause that branch (`conflict_paused`), keep the worktree intact, report the causing branches/plans and exact file paths, and ask before spawning a resolver.
6. **Sequential merge queue.** Merge completed branches one at a time via `worktree_ctl.sh merge <target>`.
7. **Untracked plan files never block merges.** `worktree_ctl.sh preflight` ignores untracked or modified parent files that do not overlap with the worker's changed files.

---

## Commands & Triggers

| User intent | Action |
|---|---|
| *"Orchestrate `<plan.md>`"* / *"Implement `<plan1.md>` and `<plan2.md>`"* | Run Phase 1 + Phase 2 for each plan file |
| *"Status of active worktrees"* | Run `worktree_ctl.sh status` and report |
| *"Merge `<slug-or-branch>` now"* | Run Phase 3 + Phase 4 (`worktree_ctl.sh merge <target>`) |
| *"Cancel and clean up `<slug-or-branch>`"* | Run `worktree_ctl.sh cleanup <target> --force` (confirm if unmerged work exists) |

---

## Execution Pipeline

### Phase 1: Commit Plan, Provision & Bootstrap

For each forwarded plan file (e.g. `plans/auth-modal.md`):

1. **Commit only that specific plan file** on the parent branch if it is untracked or modified (never stage or commit any other files):
   ```bash
   if [ -n "$(git status --porcelain -- "<plan-path>")" ]; then
     git add -- "<plan-path>" && git commit -m "docs(plan): add $(basename "<plan-path>" .md)" -- "<plan-path>"
   fi
   ```
2. Provision the isolated worktree from the resulting `HEAD`:
   ```bash
   .agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh provision "<plan-path>"
   ```

The script deterministically:
- Derives `<slug>` (`<plan-basename>-<HHMMSS>`) and branch `wt/<slug>`.
- Ensures `.worktrees/` is ignored (adding to `.git/info/exclude` if needed).
- Creates `.worktrees/<slug>` from current parent `HEAD`.
- Symlinks `.env*` files (excluding `*.example`/`*.sample`/`*.template`) from the parent root.
- Auto-detects the lockfile (`pnpm-lock.yaml`, `bun.lockb`/`bun.lock`, `yarn.lock`, `package-lock.json`) and installs offline or symlinks `node_modules`.
- Records the worker in `.git/worktree-orchestrator-state.json` with status `running`, snapshots the plan to `.git/worktree-logs/<slug>.plan.md` (`plan_snapshot` in the JSON output), creates `.git/worktree-logs/<slug>.log` (`log_path` in the JSON output), appends to `.git/worktree-orchestrator.log`, and refreshes `.git/worktree-workers.md`.

### Phase 2: Sub-Agent Dispatch

Spawn a background sub-agent scoped strictly to the provisioned `worktree_path`:

- **If your harness has an async sub-agent tool** (e.g. `invoke_subagent`, `Agent`, `Task`): launch it in the background (`Workspace: "inherit"` when the worktree directory was already created by `worktree_ctl.sh`, so it operates directly inside `<worktree_path>`). Set the sub-agent's `Role`/label to include the title part of the plan filename (strip any leading `YYYY-MM-DD-HHMMSS-` prefix and `.md` suffix, e.g., `WT: <plan-title>`) so concurrent workers are easily identifiable.
- **If running headless CLI workers** (`claude`, `codex`, `opencode`, `agy`): launch with `cwd` set to `<worktree_path>`.

Record the returned session/conversation ID:

```bash
.agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh update "<slug>" running --session-id "<id>"
```

#### Sub-Agent Prompt Template

```text
You are implementing a plan in an isolated git worktree.

Worktree directory: <worktree_path>
Branch: <branch>
Plan file: <plan_snapshot>
Log file: <log_path>

Strict rules:
1. Work ONLY inside <worktree_path>. Do NOT read or modify files in the parent repository root.
2. Run all shell commands from <worktree_path> (e.g. `cd <worktree_path> && ...`).
3. Read <plan_snapshot> and implement every requirement cleanly.
4. Run only lightweight/targeted checks specified in the plan; skip heavy full-repo CI/build suites unless the plan explicitly requires them.
5. Stream progress to <log_path> so the user can watch live (`tail -f <log_path>`):
   - Append timestamped milestone lines when starting, beginning/finishing each step, hitting blockers, or committing:
     `printf '[%s] %s\n' "$(date +%H:%M:%S)" "<message>" >> <log_path>`
   - Pipe test/build/check commands through `2>&1 | tee -a <log_path>`.
6. Stage and commit all your changes on branch <branch> before finishing. Never push, merge, or switch branches.
7. Return a concise summary: commit SHA, modified files, and any check results or blockers.
```

Immediately confirm dispatch (`slug`, `branch`, `worktree_path`, `log_path`, `.git/worktree-workers.md` for recovery, plus a rough duration estimate like `~15–25 min` and estimated finish wall-clock time based on plan task count/scope) to the user and end your turn so they can continue working or pass more plans.

### Phase 3 & 4: Merge Pre-Flight, Gatekept Merge, and Cleanup

When a sub-agent completes and reports its commit:

```bash
.agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh merge "<slug>"
```

`merge` runs `preflight` automatically:
1. Verifies the worktree has no uncommitted tracked changes and parent is on `parent_branch`.
2. Dry-merges `parent_branch` inside `.worktrees/<slug>` (`git merge --no-commit --no-ff`) and immediately aborts:
   - **Exit 2 (`CONFLICT_PAUSED`):** Git merge conflict detected. Worktree stays alive, and `preflight` prints `INCOMING_PLAN` plus `CAUSING_CHANGE` lines (`commit`, `branch`, `plan`, `subject`) showing which branches/commits and plans caused the conflict (run `worktree_ctl.sh diagnose <slug>` for full JSON).
   - **Ask the user** if they want to spawn a conflict-resolution sub-agent in a separate third worktree with both plans:
     - If approved:
       1. Run `.agents/skills/worktree-orchestrator/scripts/worktree_ctl.sh resolve-provision "<slug>"` — creates a third worktree `.worktrees/resolve-<slug>-<HHMMSS>` (`wt/resolve-<slug>-<HHMMSS>`) from current `parent_branch` `HEAD` and starts `git merge --no-commit --no-ff wt/<slug>` so conflict markers are materialized there.
       2. Spawn a background sub-agent scoped strictly to `<resolver_worktree_path>` (and record its ID via `worktree_ctl.sh update "<resolver_slug>" running --session-id "<id>"`), passing **both plans** (the incoming plan + the parent causing plan(s) or commit diffs) and the conflicting file paths. Instruct it to resolve all conflicts preserving both plans' intents, run the targeted checks from **both** plans, and commit the merge resolution on `wt/resolve-<slug>-<HHMMSS>`.
       3. When the resolver completes, run `worktree_ctl.sh merge "<resolver_slug>"` — this merges the third branch into `parent_branch` and automatically cleans up both the resolver worktree and the original paused `<slug>` worktree/branch.
3. Checks `git status --porcelain` on the parent branch against `git diff --name-only <parent>...<branch>`:
   - **Exit 3 (`PARENT_OVERLAP_PAUSED`):** Uncommitted/untracked parent edits collide with files the worker changed. Worktree stays alive; notify the user with the overlapping paths.
   - Untracked plan files (e.g. `plans/*.md`) or edits to unrelated files do **not** trigger a pause.
4. **Exit 0 (Clean):** Merges `wt/<slug>` into `parent_branch` with `--no-ff`, removes bootstrap symlinks, removes `.worktrees/<slug>`, deletes `wt/<slug>`, marks state `merged`, and reports the merge commit SHA.

If multiple sub-agents finish around the same time, process `worktree_ctl.sh merge` sequentially one by one.
