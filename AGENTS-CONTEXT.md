# Arondo – Project Context

## Coding Rules

1. **Mobile-first**: The core purpose of this project is to enable iterating on projects anytime, anywhere, unconstrained by a specific machine. Mobile usability is always the top priority.

2. **Minimal comments**: Only write comments when they carry information that the code itself cannot express. A good comment explains *why* or provides domain knowledge not visible in the code:
   ```python
   # Type 1 is A record, Type 28 is AAAA record
   if answer.get("type") in (1, 28):
   ```
   A comment that merely restates what the code does is noise and must be omitted:
   ```go
   // run the command with bash   ← redundant, delete it
   cmd := exec.Command("bash", "-c", command)
   ```

3. **1000-line file limit**: No file should exceed 1000 lines. If a file grows beyond that, refactor it — extract shared logic into a common library or split by responsibility.

4. **No defensive exception handling**: Do not speculatively catch exceptions just because a function *might* throw. Let errors surface naturally and fix them when they actually occur.

5. **No dead code**: If you find unused dead code, delete it immediately. Do not keep it.

6. **Settings vs Admin Settings Separation**: `/settings` is accessible to all users for device-level and personal preferences (such as enabling Web Push notifications on the current device). All server-level settings and configuration file modifications (`arondo.json`, `web-push.json`, agent models, tokens, global rules, etc.) must strictly be implemented in `/admin/settings` (Admin role only).

7. **Sync CLI Skill Documentation**: Whenever modifications, new flags, new subcommands, or behavioral changes are made to the Arondo CLI (`cli/`) or its documentation in `README.md`, always update `skills/arondo-cli/SKILL.md` to keep the bundled agent skill documentation in sync.

---

Before starting work, ensure you have read the `README.md` in current directory to understand the project's background, objectives, and overall architecture. If a `README.md` exists in your current working directory (the project subdirectory you are modifying), refer to it for specific instructions and project details.

## Overview
Arondo is a Next.js full-stack application that enables mobile-first software development
by delegating coding tasks to AI agents across multiple machines via Go-based Runners.

## Architecture

```
Browser (Next.js UI)  <--ws /ws-->  Server (Next.js + tsx)  <--ws /runner-->  Runner (Go binary)
```

- **Runner** (`runner/`): Go binary connecting to the server via WebSocket. Handles all execution: agent commands, PTY scripts, filesystem browsing, git operations. Stateless — all persistent state lives on the server.
- **Server**: Coordinates Runners, routes operations, manages state. Two WebSocket endpoints: `/ws` (browser) and `/runner` (runners).
- **Frontend**: React SPA with runner selection, remote file browsing, chat, terminal modals, and task queue.

All execution goes through a Runner — there is no local fallback on the server.

## Key Architecture

```
server.ts               # Custom HTTP server wrapping Next.js with WebSocket upgrade at /ws and /runner
runner/                  # Go runner binary
  main.go               # Entry point: CLI flags, connection-check mode, signal handling
  logger.go             # Level-filtered stdout logger (info/debug) with date+time prefix
  client.go             # WebSocket client: connect, reconnect (exponential backoff), heartbeat, graceful remote shutdown
  check_connection.go   # --check-connection: authenticated WebSocket Ping/Pong without registration, 10-second timeout
  protocol.go           # Message envelope struct (id, type, method, payload), constructors
  handler.go            # Request dispatcher by method string, response helpers, runner.shutdown
  handler_update.go     # runner.update: log a notice or schedule explicitly enabled automatic updating
  updater.go            # Download, version/connection preflight, cancellation, and update preparation
  lifecycle.go          # Main-loop update coordination and exec after tasks finish
  task_activity.go      # Atomic task admission and process/callback accounting during updates
  shell_idle.go         # Idle interactive shell detection and pre-exec cleanup (with shell_idle_linux.go / shell_idle_other.go)
  update_apply.go       # Serialize binary replacement, keep backup, and restore on exec failure
  handler_exec.go       # exec.agent, exec.script, exec.cancel, exec.restart (all PTY-based)
  handler_skills.go     # skills.install, skills.list, and skills.uninstall: global skill installation, listing, and removal across agents
  handler_fs.go         # fs.list, fs.read (byte chunks & line ranges), fs.search, fs.infos, fs.upload, fs.mkdir, fs.mkdtemp
  handler_git.go        # git.status (with branch/statusText), git.diff, git.log (with tag decorations), git.tag
  handler_pty.go        # pty.input (write to PTY), pty.resize
  pty.go                # TaskManager: spawn processes with PTY, scrollback buffer, auto-cleanup on exit
cli/
  main.go               # Dependency-free Go CLI: send/decide/gen/get-messages/get-sessions/get-projects/get-agents/get-runners/get-quota/update-quota
app/
  page.tsx              # Main UI (runner selector, chat, status tracking, terminal modals, 3-dot dropdown)
  login/
    page.tsx            # Login UI page
  runners/
    page.tsx            # Standalone page for monitoring, disconnecting, and deleting runners, and viewing quota details
  settings/
    page.tsx            # Standalone page for user/device-level preferences (e.g. Web Push toggle, test push, reset service worker)
  admin/
    settings/
      layout.tsx        # Shared admin authorization, header, and return navigation
      page.tsx          # Section index linking to dedicated administration subpages
      */page.tsx        # Session/file settings, agent models, automodel keys, VAPID contact, commands, global rules, system/runner tokens, and runner access
  tasks/
    page.tsx            # Tasks management page (session list, shell terminal, status monitoring)
  layout.tsx            # Root layout
  manifest.ts            # Web app manifest (PWA name, icons, standalone display)
  globals.css           # Design system
  api/
    runners/
      route.ts          # GET: list all known runners (connected + disconnected, with lastSeenAt)
    settings/
      route.ts          # GET/POST: retrieve and update global app settings (e.g., sessionArchiveDays, automodel API keys)
    sessions/
      route.ts          # POST: create session & run agent via runner (supports "automation" and "noProject" to generate a runner-side workspace via fs.mkdtemp, with random runner selection when omitted; default agentType is "auto"); GET: list active sessions
      archived/
        route.ts        # GET: list archived sessions
      [id]/
        route.ts        # GET: fetch session status (automation polling); DELETE: delete session (moves to ~/.arondo/deleted-sessions/)
        archive/
          route.ts      # POST: archive a session manually
        unarchive/
          route.ts      # POST: unarchive a session manually
        view/
          route.ts      # POST: mark session as viewed (updates lastViewedAt)
        todo-messages/
          route.ts      # POST: queue a new todo message on an existing session (e.g. afterSession follow-up)
          [messageId]/
            route.ts    # PATCH: cancel / send-now / change-trigger actions on a pending todo message
        diff/
          route.ts      # GET: generate and serve visual HTML diff via runner + diff2html
        html/
          route.ts      # GET/POST: retrieve, render (with runner file-link verification), and cache agent output HTML
        log/
          route.ts      # GET: fetch run log for specific messageId
        git-status/
          route.ts      # GET: check git changes via runner
        path-status/
          route.ts      # GET: check session repository path existence on runner
        messages/
          route.ts      # POST: add user follow-up message & trigger agent via runner
        detached-agent-runs/
          route.ts      # POST: run a review or side question in a fresh agent context
        run-script/
          route.ts      # POST: run a project script via runner PTY
        restart-script/
          route.ts      # POST: restart a specific script task in-place via exec.restart
        rerun-agent/
          route.ts        # POST: re-run the agent from scratch for a session (isResume: false)
    projects/
      route.ts          # GET: list all projects
      [id]/
        script-history/
          route.ts      # GET: fetch a project's "!" command history; ?validate=1&limit=8 filters to runnable commands
        run-script/
          route.ts      # POST: run a history-backed project-scoped command via runner PTY
        diff/
          route.ts      # GET: generate and serve visual HTML diff for the project's working tree via runner + diff2html
        git-status/
          route.ts      # GET: check project-level git changes via runner (sessionless, backs the project three-dot "Show Changes" entry)
    agent-commands/
      route.ts          # GET/POST/DELETE: manage custom agent slash commands
    agents/
      info/
        route.ts        # GET: fetch quota status for agents on all runners
    skills/
      install/
        route.ts        # Admin-only GET: installation history; POST: start a background skill installation
      installed/
        route.ts        # Admin-only GET: fetch globally installed skills for a specific runner via runner skills.list and update cache
        cache/
          route.ts      # Admin-only GET: read cached per-runner installed global skills from ~/.arondo/cache/skills/runners/<runnerId>/installed.json
      uninstall/
        route.ts        # Admin-only POST: uninstall one or more skills from all agents across all connected runners and update cache
      update/
        route.ts        # Admin-only POST: update one or more installed skills from their repository sources across selected runners
    tasks/
      route.ts        # GET: list all tasks (active + retained, excluding tasks belonging to hidden automation sessions or archived sessions)
      kill/
        route.ts        # POST: kill a running task by sessionId + messageId
    todo-messages/
      route.ts          # GET: flat list of every session's pending todo messages with session/project names (read-time join, excluding those belonging to hidden automation sessions; backs the Tasks dashboard "Upcoming" section and the app-header To-Do Messages modal)
    messages/route.ts   # GET: list messages for a session
    fs/route.ts         # GET: browse directories on a runner
    fs/file/route.ts    # GET: read file content from runner (JSON chunk mode, or raw binary/streaming and HTTP 206 Range for images/videos/audio)
    fs/infos/route.ts   # POST: batch check path existence and git diff status on the runner (used for markdown file link verification and inline diff triggering)
    notifications/
      vapid-public-key/
        route.ts        # GET: retrieve server VAPID public key for Web Push registration
      subscribe/
        route.ts        # POST: register or update a client Web Push subscription
      unsubscribe/
        route.ts        # POST: unregister a client Web Push subscription
      test/
        route.ts        # POST: trigger an immediate or delayed (e.g. 30s) test push notification
    auth/
      client-tokens/
        route.ts        # GET/POST/PUT/DELETE: manage client access tokens (admin role only)
      runner-tokens/
        route.ts        # GET/POST/PUT/DELETE: manage per-runner access tokens (admin role only); POST returns the generated token and its id
      verify/
        route.ts        # POST: verify token validity
    gen/
      route.ts          # GET/POST: experimental Gen Main Agent global chat, memory state, and sub-agent delegation
public/
  sw.js                 # Service Worker: background Web Push notification display, notificationclick deep-linking, and lifecycle events
components/
  GenView.tsx           # Experimental Gen Main Agent chat interface with active sub-agent status banner and inline sub-agent cards
  admin/
    SettingsForm.tsx    # Shared local drafts, Save/Cancel actions, error handling, and return navigation
    SettingsForm.module.css # Scoped admin form, card, token row, and responsive styles
    TokenSettings.tsx   # Deferred token creation, renaming, and revocation for client and runner tokens
    RunnerSettings.tsx  # Deferred runner access and global rule synchronization settings
    GeneratedTokensProvider.tsx # Keeps generated tokens visible in a dialog after returning to the index
  Terminal.tsx          # xterm.js terminal component (live WS mode + history replay mode)
  ShellTerminal.tsx     # Interactive shell terminal component (spawns server-side PTY via WebSocket)
  UserAgentCommandCard.tsx # Exec card representing a user-initiated agent slash command in the timeline
  ClientInit.tsx        # Performs client-side session token checking, service worker registration, and login redirects
  UserMessageCard.tsx   # Card component to render user chat messages (also reused for Gen replies) with a Copy action
  ScheduleDateTimeInputs.tsx # Shared separate date+time picker (not a single datetime-local field), used by draft creation, chat input scheduler, and todo card trigger change
  modals/
    ProjectNotReadyModal.tsx # Modal shown when creating a session on a dirty codebase or running agent
lib/
  auth.ts               # Core authentication library (token verification, UUID lookup, token generation/migration)
  config.ts             # Configuration helpers, resolves data directory (defaults to ~/.arondo)
  fileLock.ts           # Per-path write serialization (process singleton) and atomic temp-file+rename writes for config/data files
  store.ts              # File-based JSON storage (sessions, messages, logs, projects, scripts)
  agentCommands.ts      # Merges built-in and user-defined agent slash commands, resolves matches
  agentCommands.server.ts # Loads stored default/project commands and resolves API input
  notification.ts       # Client-side Web Push helper: subscription, permission management, service worker reset, test push trigger
  web-push-server.ts    # Server-side Web Push notifications: VAPID key generation, persistent subscription storage, delivery via web-push
  remarkFileLinks.ts    # Custom remark plugin to scan, verify, and linkify file paths inside markdown output
  renderHtml.ts         # Server-side Markdown-to-HTML renderer with syntax highlighting and verified file-link rendering
  event-bus.ts          # In-memory pub/sub (singleton on `process` for cross-context sharing)
  runner-manager.ts     # Manages runner connections, task routing, task persistence, and push notification dispatch on task completion
  runner-server.ts      # WebSocket handler for /runner endpoint (registration, heartbeat)
  ws-server.ts          # WebSocket handler for /ws endpoint: event bus broadcast + PTY I/O + shell PTY bridging
  project-readiness.ts  # Utility to check project readiness (uncommitted changes, running agents)
  heartbeat.ts          # Periodic 1-minute background job scanning active sessions for quota errors, refreshing stale quota info (>5m), and scheduling auto-retries at reset time + 5m
  scheduler.ts          # Polls sessions' pending "user-todo" messages and dispatches them once their trigger (at, afterSession, quotaAvailable, codebaseReady) is satisfied
  autoagent.ts          # Auto Mode agent selector; reads quota from ~/.arondo/autoagent/agent/quota.json and returns agent plus allowed model options
  project-actions.ts    # Extracted action helpers for executing project-scoped scripts
  session-actions.ts    # Extracted action helpers for session messages, normal agent runs, and detached review/side-question runs
  skills.ts             # Skill agent groups, input validation, and grouped history results
  skill-install-jobs.ts # Persistent background skill installation jobs and Runner dispatch
  gen/
    store.ts            # Persistent storage for Gen Main Agent messages and self-compacting memory under ~/.arondo/gen/
    tools.ts            # Read-only Runner inspection tools for Gen (list_files, read_file, search_code, git_status, git_diff, git_log, git_tag), with a tool-call recorder used for evidence validation
    decision.ts         # Gen Main Agent multi-step ReAct decision loop (generateText + Runner tools + heuristic fallback), evidence-validated retry, and sub-session reuse checks
    orchestrator.ts     # Server-side Gen Main Agent orchestrator (project inference/clarification, sub-agent delegation via autoagent/automodel, completion callback, and Web Push notification)
  llm/
    index.ts            # Re-exports LLM configuration and model creation helpers
    config.ts           # Pure LLM provider/key lookup: resolves env var names from arondo.json settings (ENV_*), reads values from process.env, fixed provider priority/model/timeout
    model.ts            # Model creation via @ai-sdk providers (createLlmModel)
    automodel/
      index.ts          # Vercel AI SDK structured-output classifier that chooses model/effort from caller-provided options only
      types.ts          # Shared automodel provider, model option, and decision types
    quota/
      index.ts          # LLM interactive loop decision logic (decideQuotaStep) with agent-specific Zod schemas
  agents/
    base.ts             # Abstract BaseAgent interface
    antigravity.ts      # Antigravity CLI (agy) adapter
    claude.ts           # Claude Code CLI adapter (supports --session-id and --resume for session continuity)
    opencode.ts         # OpenCode CLI adapter
    pi.ts               # Pi CLI adapter
    index.ts            # AgentFactory (add new agents here)
scripts/
  run.server.sh         # Start the Next.js dev server
  run.runner1.sh        # Start Go runner 1 in dev mode (connects to localhost:3251)
  run.runner2.sh        # Start Go runner 2 in dev mode (connects to localhost:3251)
.github/workflows/
  build-binaries.yml    # Builds runner and CLI binaries for tagged releases
tests/                  # Playwright integration tests
  global-setup.ts       # Test environment initialization (builds Go runner, writes dummy tokens)
  global-teardown.ts    # Cleanup of temporary config and build artifacts
  server/               # Test suites for Server API endpoints
    auth.spec.ts        # RBAC and token validation tests
    runners.spec.ts     # Runner registration and authorization management
    global-rules.spec.ts # Reading and writing global agent rules
    skills-install.spec.ts # Grouped installation, partial failure/retry, duplicate skipping, and admin access
    sessions.spec.ts    # Session lifecycle (create, update, delete) integration
    detached-agent-runs.spec.ts # Detached review and side-question agent integration
    web-push.spec.ts    # Web Push (VAPID) API and settings integration test suite
    gen.spec.ts         # Experimental Gen Main Agent integration test suite
    server.spec.ts      # Health check and basic connectivity tests
  runner/               # Test suites for Go Runner handler capabilities
    fs.spec.ts          # File browsing and read capability tests
    git.spec.ts         # Git status and visual diff generation tests
    exec.spec.ts        # PTY script execution and lifecycle tracking
    runner.spec.ts      # Runner connection and handshake tests
~/.arondo/              # Runtime configuration & data directory (overridden by ARONDO_CONFIG_DIR)
  arondo.json           # Unified runtime config: access tokens and top-level setitngs
  web-push.json         # Web Push VAPID keys, contactEmail, and registered device subscriptions
  agent-commands.json   # Persisted custom agent slash commands
  global-rules.md       # Global agent rules written from Settings
  skill-installations/   # Per-job installation history and logs (<jobId>.json, results[].output)
  agent-sessions.json  # Agent session map: { "agy": {}, "codex": {}, "opencode": {} }
  cache/
    skills/runners/<runnerId>/installed.json # Cached per-runner global skills snapshot populated on manual refresh
    skills/runners/<runnerId>/descriptions.json # Runner-side mtime/size-keyed cache of parsed SKILL.md descriptions (runnerId sent by the server in skills.list)
    once/               # Cached outputs for single-use sessions (keyed by prompt SHA-256, expire after 7 days; metadata in ${hash}.meta.json)
  sessions/
    [sessionId]/
      session.json      # Session metadata (status, agent, repoPath, runnerId)
      messages.json     # Message history within the session
      logs/
        [messageId].log        # Stdout execution log bound to specific system message ID
        [messageId].stderr.log # Stderr execution log for piped agent runs
  projects/
    [projectId]/
      project.json      # Project metadata (id, repoPath, runnerId, createdAt, updatedAt)
      script-history.json # Usage counts of ad-hoc/history "!" commands, keyed by command string
      logs/
        [taskId].log        # Project-scoped stdout execution logs
        [taskId].stderr.log # Project-scoped stderr execution logs
  deleted-sessions/     # Soft-deleted sessions moved here upon deletion
  archived/
    sessions/
      [sessionId]/      # Archived sessions are moved here (idle or manually archived)
  gen/                  # Experimental Gen Main Agent data directory (isolated per client)
    [clientId]/         # Client/user isolated Gen workspace
      messages.json     # Client-specific Gen conversation timeline and inline sub-agent execution metadata
      memory.json       # Client-specific Gen self-managed and auto-compacted memory state (absence claims such as "has no tags" are dropped when persisting)
      sessions/
        [gen-sub-id]/   # Sub-agent sessions and logs created by Gen for this client
```

## Runner Protocol

All messages use a JSON envelope: `{ id, type, method, payload }`.

**Message types:**
- `request` (Server → Runner): expects a `response` with the same `id`
- `response` (Runner → Server): correlates with a request by `id`
- `stream` (Runner → Server): continuous data (e.g., `exec.output`)
- `event` (Runner → Server): one-shot notifications (e.g., `exec.exit`, `register`, `task.status`)

**Methods:**
| Method | Direction | Description |
|---|---|---|
| `register` | R→S event | Runner registration on connect |
| `task.status` | R→S event | Report running/exited tasks (used on reconnect) |
| `shell.status` | R→S event | Report interactive shell busy/idle transitions and foreground command |
| `shell.sync` | R→S event | Reconcile currently non-idle interactive shells on reconnect |
| `exec.agent` | S→R request | Start agent command (PTY mode) |
| `exec.script` | S→R request | Start script (PTY mode) |
| `exec.cancel` | S→R request | Kill a running task (SIGTERM/SIGKILL) |
| `exec.restart` | S→R request | Kill current process and re-spawn with new command in the same task slot; shows ─── restarting ─── separator |
| `runner.shutdown` | S→R request | Log the payload's `reason`, acknowledge, then stop the runner and its active tasks |
| `runner.update` | S→R request | Acknowledge `{ version, downloadUrl }`; log only by default, or download/preflight and replace/exec when idle with `--auto-update=true` |
| `exec.output` | R→S stream | Stdout/stderr data (base64-encoded) |
| `exec.exit` | R→S event | Process exited with exit code |
| `pty.input` | S→R request | Write stdin data to PTY |
| `pty.resize` | S→R request | Resize PTY terminal |
| `fs.list` | S→R request | List directories at a path |
| `fs.read` | S→R request | Read file content (supports offset/length chunked reads and base64 encoding for binary/media files) |
| `fs.upload` | S→R request | Upload base64 file to a temporary directory on the runner |
| `fs.infos` | S→R request | Batch check path existence and git diff status |
| `fs.mkdtemp` | S→R request | Create a workspace directory on the runner (used by `automation` and `noProject` session creation) |
| `git.status` | S→R request | Run `git status --porcelain` |
| `git.diff` | S→R request | Run `git diff HEAD` |
| `git.tag` | S→R request | List repository tags newest-first (`git tag --list --sort=-v:refname`, capped at 1000 with total count) |
| `rules.sync` | S→R request | Write global agent rules block into `~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, and `~/.pi/agent/AGENTS.md` |
| `rules.remove` | S→R request | Strip the previously synced rules block from the same five files |
| `skills.install` | S→R request | Install a named skill globally with Skills CLI (`skills@latest`); deduplicated locations, success/skipped/failed results, explicit replacement policy |
| `skills.list` | S→R request | Query globally installed skills on the runner (`npx skills list -g --json`) with cached `SKILL.md` descriptions |
| `skills.uninstall` | S→R request | Remove one or more skills globally from all agents (`npx skills remove --global --yes --skill ...`) |
| `info.fetch` | S→R request | Request quota/info fetch for an agent binary on the runner (includes `method: "AUTO" \| "LLM"`) |
| `quota.interactiveStep` | R→S request | Runner sends captured terminal screen during LLM interactive quota loop; server returns action decision (`need_action` with keysToSend, `quota_extracted`, `failed`) |
| `quota.update` | R→S event | Runner reports parsed quota data to server |

## Skill Installation API

`GET /api/skills/install` and `POST /api/skills/install` require an admin client token (for example, `x-arondo-token`). Non-admin or invalid tokens receive `403`.

POST accepts one or more skills per job and automatically targets all agent groups (`codex`, `claude-code`, `antigravity-cli`, covering Codex/OpenCode/Pi, Claude Code, and Antigravity CLI) across all connected Runners with `skills.install` capability (offline Runners are ignored):

```json
{
  "source": "owner/repo",
  "skill": "skill-name",
  "replace": false
}
```

- `source` accepts a Git source or a Runner-local path; `skill` (or `skills`) selects the individual skill(s) by their `SKILL.md` name. The server constructs `targets` from all connected compatible Runners and all `SKILL_INSTALL_GROUPS`.
- POST returns `202` with the job (`id`, `createdAt` in Unix milliseconds, input fields, and `results`). Each result contains `runnerId`, `runnerName`, a representative `agent`, `status` (`running`, `success`, `skipped`, or `failed`), and `output`. Poll GET for completion; it returns jobs newest first. Invalid input receives `400`; having no connected compatible Runners or an installation already running on a connected Runner receives `409`.
- Jobs and logs persist on the server as one JSON file per job in `${ARONDO_CONFIG_DIR}/skill-installations/<jobId>.json`. Logs live in `results[].output`; CLI stdout and stderr each retain their last 32 KiB. Creating a job retains the latest 20 jobs plus any older jobs still running. Existing installations return `skipped` without modification unless `replace` is enabled. Interrupted jobs are marked failed with an unknown-outcome explanation on server restart and require manual inspection/retry.
- `POST /api/skills/update` requires an admin token and accepts `{ skills: [{ name, source }], runnerIds? }`. For each connected selected Runner with `skills.install`, it reinstalls each skill with `replace: true` across all agent groups and returns per-runner success/failure results; the Installed Skills UI then refreshes runner data and reports any failures.

## Runner Manager

`lib/runner-manager.ts` is the central coordinator. Key responsibilities:

- **Connection management**: Tracks connected runners (including IP address). Runner IDs are stable across reconnections (derived from `name@hostname`). `RunnerInfo.lastSeenAt` is stamped on both connect and disconnect. Tracks connection start time with `RunnerInfo.connectedAt` to display runner connection time in the UI. `RunnerInfo.agents` is the runner-reported list of installed agent binaries, while `RunnerInfo.quotaAgents` persists the quota account and plan references used to look up aggregate quota data.
- **Task routing**: Maps `taskId` → `TaskContext` (sessionId, messageId, runnerId, type, pid, completedAt, exitCode, stoppedByUser). Task types include normal agents, scripts, and detached agents; a detached-agent exit creates a `detached-agent-return` message without changing the parent session's conversation state. Maps `sessionId:messageId` → `taskId` for PTY input routing. Stopped/completed retained tasks can be deleted via `DELETE /api/tasks/[taskId]`, which marks the backing message as `taskDeleted`.
- **Task persistence & retention**: Active task contexts are persisted by saving execution metadata directly to `messages.json` (for both sessions and projects). Active session scripts are derived from unmatched `script-run` messages rather than a separate session field. Completed tasks are retained for 3 days (`TASK_RETENTION_MS`), then purged on startup. On server restart, active tasks are restored and re-associated to the reconnecting runner.
- **Task cleanup**: `removeTasksForSession()` cleans up tasks when a session is deleted. `getAllTasks()` returns all tasks (active + retained). `purgeExpiredTasks()` removes completed tasks older than 3 days.
- **Runner discovery**: `getAllKnownRunners()` returns both connected runners and disconnected runners persisted on disk, used by the `/api/runners` route.
- **Runner shutdown**: `shutdownRunner()` sends `runner.shutdown` with a reason; the runner logs it and acknowledges before closing. Admin Disconnect identifies the administrator action. A new registration with the same token replaces the active connection and sends shutdown directly to the previous connection, with a replacement reason.
- **Runner connection check**: `--check-connection` branches before the normal client is initialized. It uses the normal URL/token flags and environment fallback, verifies the authenticated WebSocket handshake and a matching Pong within 10 seconds, then exits with code 0 or 1. It never registers, binds a token, reports tasks, or retries, and leaves any Runner already using the same token connected. No application protocol or server changes are needed.
- **Runner automatic updates**: On registration, `lib/runner-server.ts` compares the runner's semantic version against `package.json` via `lib/version.ts`. Older runners receive `runner.update`; the server expands `setitngs.runnerDownloadUrl` using `${version}`, `${os}` (`darwin` → `macos`), and `${arch}`. Defaults and validation live in `lib/runner-update-settings.ts`; comparison and expansion live in `lib/runner-updates.ts`. Automatic updating defaults to false: the runner only logs the target version and URL unless started with `--auto-update=true`. When enabled, the runner downloads without forwarding its token, validates `--version`, then runs `--check-connection` with original args/env. The opt-in flag is preserved across exec. The main lifecycle waits for task operations, non-idle processes, and exit callbacks to finish before atomically freezing launches/restarts; idle interactive shells (`shell.spawn` with no foreground/child programs past a brief grace period) do not block updates and are closed with `SIGHUP` (escalating to `SIGKILL` if needed) right before `execve`. Replacement keeps `<executable>.previous`, uses a cross-process file lock, and executes the new binary with the original args/env and inherited standard streams. The current connection remains open until exec, so ordinary exec failure can restore the backup and resume work. New-version crashes after successful exec do not automatically roll back. Duplicate in-flight updates are ignored; failed same-version attempts are limited to once per minute on later instructions. Local and release builds inject the package version through `runner/build.sh`; there is no development-mode exception.
- **Task restart**: `restartTask()` sends `exec.restart` to the runner, killing the current process and re-spawning it with a new command within the same task slot.
- **Runner resolution**: `resolveRunnerId()` falls back to any connected runner when a session's stored runnerId is stale.
- **Global rules sync toggle**: `updateRunnerSyncGlobalRules()` persists a per-runner `syncGlobalRules` flag (`RunnerInfo.syncGlobalRules`, cached in `cachedSyncGlobalRules`, default `true`). Enabling it re-syncs rules via `syncGlobalRulesToRunner()`; disabling it calls `removeGlobalRulesFromRunner()` (sends `rules.remove`) to strip the previously written block from the runner's `GEMINI.md`/`CLAUDE.md`. `syncGlobalRulesToRunner()` is a no-op when the flag is `false`.
- **Stream/event handling**: Routes `exec.output` streams to the correct session's log file and event bus. Handles `exec.exit` to update session status and add completion messages.
- **Disconnect cleanup**: When a runner disconnects, its active tasks stay open and are marked `logsMayBeIncomplete`, since the runner drops output and exit events sent while disconnected. A task that the reconnected runner no longer reports, or a task of a deleted runner, is finalized with `runnerLost` and no exit code. A real exit reported later corrects that task's return message with `statusOverride`.

Uses the `process` singleton pattern (shared across tsx and Turbopack contexts).

## Adding a New Agent
1. Create `lib/agents/<name>.ts` implementing `BaseAgent`
2. Register it in `lib/agents/index.ts` AGENTS map

## Development
```bash
./scripts/run.server.sh      # Start server via tsx watch (dev: port 3251, prod: port 3250)
./scripts/run.runner1.sh     # Start runner 1 connecting to localhost:3251
./scripts/run.runner2.sh     # Start runner 2 connecting to localhost:3251
cd cli && go build -o arondo-cli . && cd ..  # Build the Go CLI
```

The CLI reads connection settings in this order: command flags (`--server`, `--client-token`), then `ARONDO_SERVER` / `ARONDO_CLIENT_TOKEN`, then `cli.server` / `cli.clientToken` in `~/.arondo/arondo.json`. `gen` asks the Gen Main Agent to infer and delegate a task, shares the web Gen conversation/memory for the same token, waits for the Sub Agent by default (`--no-wait` returns after dispatch), accepts `--runner-id`/`--runner-name` as inference hints, and prints the conversation and memory when called without a message. `send` targets a runner via `--runner-id` or `--runner-name` (returning an error advising `--runner-id` when multiple runners share the same name). `send --automation` creates a project-free session marked `automation: true`, hidden by default via `showAutomationSessions`, with a dedicated Runner-side workspace under its configuration directory’s `automation-workspaces/` (UTC datetime + random suffix). Workspaces persist until manually removed; decision agents do not allocate a workspace. `send` creates or resumes sessions and waits for completion (`--once` restricts `--automation` sessions to a single message, and `--cache on` caches output by prompt hash—or by a prompt+attachment-content key when `--attach` is used—for seven days). `decide` executes fast categorical decisions using Jev System One without spawning an agent. `get-sessions` lists active sessions, `get-projects` lists accessible projects, `get-runners` lists all accessible runners including offline ones with a connection summary and relative last-seen time, `get-agents` reports Antigravity, Claude, Codex, OpenCode, and Pi availability per runner, `get-quota` renders recorded quota ratios as progress bars (raw values with `--output json`), and `update-quota` queues an asynchronous quota refresh via `/api/agents/quota`.

Agent Command resolution also runs on the server for CLI/API inputs: `POST /api/sessions` expands `prompt` when no separate display `message` is supplied; the session messages and todo-messages endpoints expand `message` when no explicit `prompt` is supplied. Project definitions override default custom commands, which override built-ins. Original commands remain as display messages, while expanded prompts are stored for immediate or queued execution.

## Real-time Communication

Two WebSocket endpoints:
- `/ws` — Browser ↔ Server (UI events, terminal I/O)
- `/runner` — Runner ↔ Server (execution protocol)

- **Runner Connection Stability (Heartbeat & Dead Link Detection)**: The Go runner client (`runner/client.go`) maintains a persistent connection with the server via periodic heartbeats. It detects dead connections using WebSocket ping/pong and a read deadline, automatically initiating reconnection with exponential backoff if the connection is lost.
- **WebSocket Reconnection Optimization**: The browser WebSocket hook (`lib/hooks/useWebSocket.ts`) uses a ref for the selected session ID, avoiding redundant WebSocket reconnections when switching sessions.

**Browser WebSocket protocol (`/ws`):**
- Server → Client: `session:updated`, `message:added`, `session:deleted`, `terminal:output`, `terminal:exit`, `gen:updated`
- Client → Server: `terminal:input`, `terminal:resize`, `terminal:attach`
- Shell PTY (remote runner-side terminals managed via RunnerManager):
  - Client → Server: `shell:spawn` (includes `runnerId`, `sessionId`, `cwd`, etc.), `shell:input`, `shell:resize`, `shell:kill`
  - Server → Client: `shell:spawned`, `shell:output` (includes `runnerId`), `shell:exit` (includes `runnerId`)

**Cross-context singleton pattern:** The event bus, runner manager, and per-path file lock registry (`lib/fileLock.ts`) use `process` (not `global`) as the singleton carrier. This is required because `server.ts` runs via `tsx` while API routes run via Next.js Turbopack — they share the same `process` object but have separate `global` scopes.

## Multi-User Token-Based Authentication

The application enforces token-based authentication on all API routes and WebSocket connections to restrict access.

- **Tokens Registry (`arondo.json`)**: Stored in `~/.arondo/arondo.json` with the following structure:
  ```json
  {
    "clients": [
      {
        "tokenHash": "sha256:64-character-hex-digest",
        "tokenPrefix": "3-char-prefix",
        "uuid": "canonical-uuid-string",
        "name": "User Name",
        "type": "admin",
        "color": "#3b82f6"
      }
    ],
    "runners": [
      {
        "id": "token-id",
        "tokenHash": "sha256:64-character-hex-digest",
        "tokenPrefix": "3-char-prefix",
        "name": "Runner Token Name",
        "createdAt": 1720000000000,
        "lastUsedAt": 1720000100000,
        "boundRunnerId": "server-generated-runner-id"
      }
    ],
    "setitngs": {
      "sessionArchiveDays": 7,
      "automationSessionRetentionHours": 72,
      "showHiddenFiles": true,
      "showAutomationSessions": false,
      "enableAutomodel": false,
      "llmApiKeys": {
        "ENV_TYPESAFE_API_KEY": "TYPESAFE_API_KEY",
        "ENV_ANTHROPIC_API_KEY": "ANTHROPIC_API_KEY",
        "ENV_OPENAI_API_KEY": "OPENAI_API_KEY",
        "ENV_GOOGLE_GENERATIVE_AI_API_KEY": "GOOGLE_GENERATIVE_AI_API_KEY",
        "ENV_GOOGLE_TTS_API_KEY": "GOOGLE_TTS_API_KEY"
      },
      "agentModels": {
        "antigravity": {
          "gemini": {
            "defaultModel": "Gemini 4 Hydrogen (Medium)",
            "availableModels": ["Gemini 4 Neon (Low)", "Gemini 4 Neon (Medium)", "Gemini 4 Carbon (Medium)", "Gemini 4 Hydrogen (Medium)", "..."]
          },
          "other": {
            "defaultModel": "Claude Sonnet 5.5 (Medium)",
            "availableModels": ["Claude Opus 5.5 (Low)", "Claude Sonnet 5.5 (Medium)", "..."]
          }
        },
        "claude": {
          "defaultModel": "opus",
          "availableModels": ["opus", "fable", "sonnet", "haiku"]
        },
        "codex": {
          "defaultModel": "gpt-6.2-sol",
          "availableModels": ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"]
        }
      }
    }
  }
  ```
- **Automatic Initialization**: On server startup (after `runMigrations()`), `initializeAuth()` in `lib/auth.ts` verifies if at least one token of type `admin` exists in `clients`. If not, it automatically generates a 32-character hexadecimal token with a default color (`#3b82f6`), writes only its SHA-256 hash (`tokenHash`) and 3-character `tokenPrefix` to `arondo.json`, and outputs the plaintext token once to the server console. Token management `GET` endpoints (`/api/auth/client-tokens`, `/api/auth/runner-tokens`) strip `tokenHash` and return only public metadata (`uuid`/`id`, `name`, `tokenPrefix`, etc.), while `POST` returns the generated plaintext token once on creation.
- **Runner Connection Authentication (per-runner tokens)**:
  - Each runner authenticates with its own individually generated token, created and managed in **Admin Settings → Runner Tokens** via `/api/auth/runner-tokens`, stored alongside client tokens under `runners` in `arondo.json` (`tokenHash` + `tokenPrefix`).
  - The token is sent only via the `x-runner-token` header (no longer accepted as a URL query param) and verified by hashing with SHA-256 and comparing against `tokenHash` using a constant-time check (`timingSafeEqualStrings()` in `lib/auth.ts`, same as client tokens).
  - A runner token **locks to the first runner identity** that successfully registers with it (`boundRunnerId`), so a leaked token can't be replayed to impersonate a different, already-registered runner. Revoking a token disconnects its bound runner immediately. Deleting a disconnected runner clears `boundRunnerId` on its token so a future reconnect starts as a fresh identity.
  - The runner binary has no `--name` flag; it has no notion of its own display name. The bound runner token's own `name` (configured by an admin in Settings) is the runner's display name everywhere in the system (`RunnerInfo.name`, session/project lists, Runners dashboard).
  - The runner client can configure its token via the `--token` CLI flag or the `ARONDO_RUNNER_TOKEN` environment variable. Invalid or missing tokens result in a `401 Unauthorized` connection rejection.
  - Registration is asynchronous; messages arriving before the registration ack (e.g. the `task.status` event sent immediately after registering) are queued on the runner client and replayed once registration completes, avoiding a race where they'd be rejected as out-of-order.
- **Roles & Permissions**:
  - `admin`: Has unrestricted access to all runners, settings, custom agent commands, global rules, and user token management (generating, renaming, deleting user tokens).
  - `user`: Restricted role. Can only access sessions, projects, and runners that they are explicitly allowed to access.
- **Granular Access Control**:
  - Admins can configure runner-specific access control lists in the Settings dashboard. Each runner maintains an `allowedUserTokenUuids` list containing UUIDs of authorized user tokens.
  - The API router verifies permissions via `verifyRunnerPermission()`, `verifySessionPermission()`, and `verifyProjectPermission()` in `lib/auth.ts` using the client's token.
- **Secure WebSocket Authentication**:
  - To prevent exposing sensitive authentication tokens in query strings or server reverse-proxy logs, the browser client passes the token inside the standard `Sec-WebSocket-Protocol` subprotocol header (`arondo-token`) during the handshake.
  - The WebSocket server on `/ws` parses this subprotocol, extracts the token, and validates it before accepting the connection.

## Core Logging & Session Lifecycle Features
- **Message-specific execution logs**: Every agent or script execution creates a specific system message (e.g., `Executing command...`). The resulting terminal outputs are streamed via the runner and stored in `~/.arondo/sessions/[sessionId]/logs/[systemMsgId].log`. Agent runs that use piped stdout/stderr also write stderr to `~/.arondo/sessions/[sessionId]/logs/[systemMsgId].stderr.log`.
- **Interactive Terminal (PTY) & Mobile Keyboard Bar**: Script execution uses Go's `creack/pty` on the runner for full pseudo-terminal support (stdin, ANSI colors, cursor control). The frontend renders output via `xterm.js` (`components/Terminal.tsx`) in two modes: live (WebSocket-connected for running scripts, with historical log pre-loaded) and history (loads saved log data for completed scripts). It includes a mobile-specific special-keys bar (`components/TerminalKeyboardBar.tsx`) containing ESC/TAB/CTRL/ALT, arrow keys, and an FN layer (F1-F12), dynamically positioning itself above the mobile software keyboard to prevent obstruction.
- **Task Queue & Log Popup**: Tasks are tracked in a global header queue grouped by session, with session names always visible. The header also has a To-Do Messages icon to the left of the Task Queue icon with a pending-count badge; tapping it opens a modal listing pending todo messages across all sessions with project and session names, trigger status, and Send Now / Change Trigger / Cancel actions, closing when tapping outside the modal. Completed tasks are retained for 3 days. Clicking any task switches to its session and opens the log modal. Each running task has a kill button that sends SIGTERM via the runner, and stopped/completed retained tasks can be deleted from their three-dot menu (the delete button only shows for project-scoped tasks, since session-scoped tasks are cleaned up with their session). In the Tasks dashboard, users can toggle to display only non-completed tasks (active/running/stopped) and view execution logs inline. Non-idle interactive terminals (`shell.spawn` sessions actively running foreground/child programs) are also tracked in real time via `shell.status`/`shell.sync`, exposed from `GET /api/tasks` as `type: "terminal"`, and displayed in the Task Queue with "Open Terminal" (attaching to the live shell) and "Stop Task" actions. Archiving a session (manual or auto-archive-on-idle) removes its completed tasks from the in-memory task map so they stop showing up in the queue; `GET /api/tasks` also filters out any task whose session is archived as a safety net. Tasks and todo messages belonging to automation sessions are also filtered out from the active queue and Tasks dashboard by default.
- **User-stopped vs Failed distinction**: When a task is killed via the UI, `TaskContext.stoppedByUser` is set, producing a 🛑 "Stopped by user" completion message and `errorMessage` instead of an ❌ error. The terminal shows a “─── stopped by user ───” separator.
- **Dedicated Execution Cards, Rich Markdown & Inline Logs**: Unified `ExecCard` is split into `ScriptExecCard` (using `xterm.js` for interactive output, and supporting inline log streaming for quick-run commands) and `AgentExecCard` (rendering outputs in Markdown with syntax highlighting and clickable file/URL links). Chat cards support rendering user messages with distinct token-based colors and sender avatars. Clicking verified file paths opens them in the Remote File Browser. If a file has git modifications, a diff button is displayed next to the path to trigger an inline visual diff viewer modal. Card rendering performance is optimized by caching generated HTML to the backend on the first render. Users can toggle between Markdown and raw text views, inspect Stderr via Show Stderr, and check execution status and raw exit codes via Show Status. On entering a session, the chat area automatically scrolls to the latest message instantly, while normal updates use smooth scrolling. Because execution cards load content asynchronously and grow, a ResizeObserver and MutationObserver monitor the card elements for 2 seconds after session entry to keep the viewport pinned to the bottom.
- **Restart/Retry actions**: `ScriptExecCard` shows a Restart button for script tasks (calls `restart-script` API → `exec.restart` on the runner) and `AgentExecCard` shows a Retry button for failed agent tasks (calls `rerun-agent` API). The terminal/view shows a “─── restarting ───” separator inline in the existing log.
- **Read Aloud (Text-to-Speech)**: The `AgentExecCard` menu starts with "Read Aloud" for finished results. `extractSpeechParagraphs()` (`lib/speechText.ts`) reads the rendered output without code blocks, inline code, file links, or round parentheses, detects language (`ja-JP`, `cmn-CN`, or `en-US`), and splits output into paragraph chunks. Each paragraph in the card also displays an inline speaker icon allowing individual paragraph playback on click, while "Read Aloud" plays all paragraphs sequentially. `useSpeech` (`lib/hooks/useSpeech.ts`) posts each chunk to `/api/tts`, which calls Google Cloud Text-to-Speech with a Chirp 3: HD voice (Despina) and returns MP3. Each chunk's audio is cached on disk as `<sha256(lang, voice, text)>.mp3` under `sessions/<sessionId>/tts/` (`projects/<projectId>/tts/` for sessionless project cards), so replaying a result or paragraph makes no Google call and uses no quota; the cache moves with the session on archive. Only one card reads at a time. The route needs `GOOGLE_TTS_API_KEY` (read from `process.env`, optionally mapped via `setitngs.llmApiKeys.ENV_GOOGLE_TTS_API_KEY`), a key distinct from the Gemini key whose project has the Text-to-Speech API enabled; without it the route returns 501 and `SpeechErrorModal` points to Admin Settings.
- **Slash commands & Quick Exec Triggers**: Slash commands are config-driven and customizable (stored in `~/.arondo/agent-commands.json`). Custom slash commands display as blue `UserAgentCommandCard` nodes in the session timeline and track both the raw command and resolved prompt separately. Built-in slash commands like `/new [name]`, `/delete` (to delete the current session), and `/rename <name>` to rename the current session are supported. Agent Commands also appear in the command menu on the New Session page; there, selecting one fills the input with the command, and submitting creates the session with the command expanded to its prompt, while the session-only `/new`, `/delete`, and `/rename` are hidden. Additionally, users can use `!` in the chat input to execute project-scoped scripts or arbitrary shell commands inline, including while creating a new session as long as its runner and repository path are selected. Execution logs stream directly within the card. The `!` command menu lists up to 8 most-used history commands (sorted by usage) that pass runner-side validation — path-like entries must exist and be executable, plain command names must resolve in the runner shell, and compound/ambiguous commands are kept — recorded to `~/.arondo/projects/[projectId]/script-history.json` (`GET /api/projects/[id]/script-history`; `?validate=1&limit=8` returns the filtered list) whenever a command is run this way, and finally a "Select…" entry that opens the chat file browser to run a picked file directly as a shell command.
- **Tab Completion, Keyboard UX & Drafts**: Chat input supports Tab completion to cycle through slash commands. Send messages via `Enter` (on desktop), and insert a newline via `Ctrl+Enter` / `Meta+Enter` or `Shift+Enter`; on mobile devices, standalone `Enter` inserts a newline to prevent accidental sends from virtual keyboards (consistent across Session and Gen chats). Chat drafts are persisted in `localStorage` per session and for the Gen Main Agent chat to survive navigation and reloads, clearing only upon successful send (HTTP 200) and automatically restoring input on delivery failure. Additionally, a global keyboard reload shortcut (`F5` or `Ctrl+R` / `Cmd+R`) is registered for PWA/standalone app wrappers to reload the client. Manual "Refresh App" buttons are also provided in the app header, Settings, and Tasks pages.
- **Session Navigation & Shell Terminal**: The three-dot dropdown in a session includes an "Open Terminal" option to open a `ShellTerminal` modal, and a "Go to Project" button to navigate back to the parent project interface.
- **Real-time Streaming**: Both agent and script output stream via WebSocket `terminal:output` (base64-encoded PTY data), forwarded through the event bus. The frontend renders script logs via xterm.js and agent logs via the plain wrapped text view.
- **Concurrency**: Multiple background scripts can run concurrently in a single session. The chat prompt stays active during execution. Also allows running project scripts while an agent is executing.
- **Task Persistence**: Active task contexts survive server restarts by restoring metadata from session and project `messages.json` files and dynamically restored on server restart. Active session scripts are derived from unmatched `script-run` messages. Runner IDs are stable across reconnections.
- **Runner Disconnect Handling**: When a runner disconnects, its active tasks are not failed. After the runner reconnects, its `task.status` report decides the outcome: a reported exit finalizes the task, while a task the runner no longer reports is recorded as `runnerLost` (no exit code). Failure classification receives `exitCodeSynthetic` and `logsMayBeIncomplete` hints so Jev does not treat a synthetic code or dropped output as agent failure.
- **Agent Session Continuity (Session Resume)**: Retains conversation context for AI agents across different runs. Agent session mappings are stored in `~/.arondo/agent-sessions.json` as `{ "agy": {}, "codex": {}, "opencode": {} }`.
  - **Claude Code**: Supports `--session-id` (bound to the session) and `--resume` flags for native session continuity.
  - **Codex CLI**: Uses `codex exec` with sandbox/approval bypass flags before the optional `resume` subcommand, stores returned Codex session IDs in the shared agent session map, and passes the resolved prompt from `ARONDO_PROMPT_FILE`.
  - **OpenCode CLI**: Uses `opencode run` with target session title, fetches session list remotely to extract OpenCode session IDs to map and reuse on subsequent `--session` runs.
  - **Pi**: Uses `pi -p` with `--session-id <id>` for session continuity, and `--thinking` for reasoning effort.
  - **Antigravity CLI (agy)**: On task exit, the Go runner scans its local logs via process ID (`detectAgyConvIdByPid`) to extract the generated conversation UUID. This UUID is passed back in the `exec.exit` event and saved by the server. Subsequent runs of `agy` within the same session will automatically pass `--conversation <uuid>` to resume the session.
- **Global Agent Rules Sync**: Settings screen allows specifying global agent rules. These are stored in `~/.arondo/global-rules.md` and automatically synced to `~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, and `~/.pi/agent/AGENTS.md` on runners upon connection. Each runner has a per-runner sync toggle (checked by default for new runners) in Settings; unchecking it stops future syncs to that runner and removes the previously synced block via a `rules.remove` runner method (`runner/handler_rules.go`).
- **Recent Sessions, Pinning, Filtering & Three-dot Menu**: The sidebar focuses on recent sessions and shows a lightweight Archived Sessions hint rather than a separate Projects tab. Running sessions (`running` or `script-running`) are prioritized above pinned sessions so users can switch between active tasks easily. Important sessions can be pinned to the top (ordered by pinned timestamp), and active/archived list items display tags for Jev (`Jev`), automation (`Automation`), and single-use (`Once`) sessions. When sessions span multiple projects, horizontally scrollable project filter chips appear in the sidebar. The active list's runner and project filters are mirrored to the URL query (`?runner=`, `?project=`) via `lib/hooks/useSidebarFilters.ts` using `replaceState`, so they survive refresh and back/forward, and are also kept in tab-scoped `sessionStorage` so they survive navigation to other pages; stale IDs that no longer exist are cleared. The archived view keeps a separate in-memory runner/project filter, so opening or closing archived sessions never clears or overwrites the active list's filters, and archived filters are not written to the URL. A per-session three-dot menu in the sidebar and detailed session view provides quick access to Pin, Rename, Archive, and Delete actions.
- **Project Page Navigation & Three-dot Menu**: The Project Page header includes a back button to return to the previous session (with the previous session highlighted in the project's session list) and exposes a three-dot menu (`components/ProjectPanel.tsx`) with File Browser, Open Terminal, Show Changes, and Delete Project (moved into the menu, placed last) entries. "Show Changes" mirrors the session-level diff viewer but is sessionless — it checks/diffs the project's working tree directly via `GET /api/projects/[id]/git-status` and `GET /api/projects/[id]/diff`, and is disabled with "No Changes" when the tree is clean. `DiffModal` renders the project diff when no session is selected. The page's Scripts section displays running project-scoped scripts inline with live status, streaming logs, and stop controls.
- **Session Archive Day Override**: The Settings screen allows users to customize the number of idle days before active sessions are auto-archived. This overrides the default value defined by the `ARONDO_SESSION_ARCHIVE_DAYS_DEFAULT` environment variable and is persisted as `sessionArchiveDays` under `~/.arondo/arondo.json`'s top-level `setitngs` field. Pinned sessions are exempted from auto-archiving. Unarchiving is disabled for sessions whose projects have been deleted. Deleting a project warns the user in the confirmation dialog if it has archived sessions that would become unusable.
- **Hidden Files Visibility Setting**: The runner's `fs.list` handler (`runner/handler_fs.go`) unconditionally skipped dotfiles/dot-directories until a `showHidden` flag was added to the request. The Settings screen exposes a "Show hidden files" toggle (persisted as `showHiddenFiles` under `~/.arondo/arondo.json`'s top-level `setitngs` field, admin-only) that controls whether the Remote File Browser and the `@` path selector modal show entries starting with `.`. When unset, it falls back to the `ARONDO_FILE_SHOW_HIDDEN_DEFAULT` environment variable (defaults to `true`). `GET /api/fs` reads this setting server-side and passes it through to the runner on every `fs.list` request.
- **Maintenance Timer**: `startMaintenance()` in `server.ts` owns the server's single periodic maintenance timer (`lib/maintenance.ts`). It runs once after startup recovery and then every minute; an in-progress tick is never overlapped by another one. Each tick runs `processQuotaErrorRetries()` to create scheduled retries for quota-exhausted sessions, then `processPendingTodoMessages()` to evaluate and dispatch eligible pending todo messages. As a result, `at`, `afterSession`, `quotaAvailable`, and `codebaseReady` todo triggers can be delayed by up to one minute; `manual` todos are never auto-dispatched. The same timer aggregates quota information every 6 hours and purges completed tasks older than the retention period every hour. On startup, `recoverInterruptedTodoDispatches()` marks any todo left in `triggered` state by an interrupted server process as failed. The former scheduler event-bus fast path was intentionally removed, so `session_updated` events update clients only and do not dispatch todos immediately.
- **Independent Timers**: WebSocket ping timers in `lib/ws-server.ts` and `lib/runner-server.ts` remain separate because they maintain connection liveness rather than run maintenance work. The quota aggregator's `setTimeout` queue also remains separate because it spaces initial runner quota fetches for rate limiting; request-triggered quota refreshes are not periodic jobs.
- **Quota & Session Limit Detection**: Automatically detects AI agent API limits (such as Claude's session limit hit, Codex limits, or `agy` quota errors including individual quota exhaustion and subscription upgrade warnings by scanning both stdout and stderr logs) and displays human-readable error messages.
- **Quota Error Handling (Scheduled Retries)**: When an agent run hits a quota limit, it immediately exits with an error status and marks the session with a quota error message. The maintenance service (`lib/maintenance.ts`, running every minute via `startMaintenance()` in `server.ts`) runs `processQuotaErrorRetries()` against all active non-archived sessions. For any session in a quota-error state without pending todos:
  1. It checks the last updated time of the agent's quota info in `quota.json`. If the data is older than 5 minutes, it sends an `info.fetch` request to the runner to refresh the quota and exits without further action on that tick.
  2. Once the quota data is fresh (updated within 5 minutes), it converts the user prompt into a scheduled message (`user-todo` with `trigger: { kind: "at", timestamp: scheduledTime, reason: "quotaRetry", agentType, agyQuotaGroup }`). The scheduled time is set to `resetTime + 5 minutes` (or falls back to `now + 5 minutes` if the reset time is missing or in the past). The `UserTodoMessageCard` shows a "Switch agent / model" hint (`components/QuotaSwitchHint.tsx`) for these retries; selecting an agent/model PATCHes the session so the scheduled retry runs with that choice. OpenCode free models (`isOpencodeFreeModel`) are skipped by `processQuotaErrorSession()` because they use daily limits rather than periodic quota resets; instead, manually selected free model runs that fail with `quota_exhausted` render `QuotaSwitchHint` directly on the latest `AgentExecCard` with a post-switch `Retry` button (`useSessionAgent: true` on `POST /api/sessions/[id]/rerun-agent`).
  3. When the scheduled timestamp is reached, the scheduler (`lib/scheduler.ts`) automatically dispatches the follow-up message and resumes the agent.
- **Invalid Model Selection Error Detection**: Scans Antigravity execution logs for `invalid model selection` errors (such as when an unsupported or renamed model is passed to `agy`). When detected, the session status is set to `error` and users are presented with a clear, actionable message: `⚠️ Invalid model selection for Antigravity — please update the model in Settings, or temporarily switch away from Auto mode.`
- **Agent Models & Defaults Configuration**: In **Admin Settings → Agent Models & Defaults**, admins can customize the default model and available model choices for Antigravity (split into **Gemini Group** and **Others Group**), Claude Code, Codex CLI, OpenCode, and Pi. Stored in `~/.arondo/arondo.json` (`setitngs.agentModels`). The **Auto Agent** section has per-agent checkboxes, all checked by default. Unchecking an agent adds it to `agentModels.autoAgentExcluded` (values `agy`, `claude`, `codex`, `opencode`, `pi`), which temporarily removes it from Auto Mode choice selection in `selectAgentFromQuota`; directly selected agents are unaffected. If unconfigured, Arondo populates the default models automatically. Both direct agent selections and Auto Mode choices (Choices A–D, F, G, including locked follow-ups, retries, and detached runs) always resolve to the configured `defaultModel` when no explicit model is specified, omitting `--model` on the command line only when `defaultModel` is empty. On every agent invocation, if a session's configured, locked, or previous model is no longer in the agent's `availableModels` list, `resolveAgentType` automatically falls back to the agent's configured `defaultModel`.
  - **Codex presets**: The default is `gpt-6.2-sol`. The built-in list contains GPT-6.3 Astra, GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra, GPT-6.1 Sol, GPT-6 Astra, GPT-6 Sol, and GPT-6 Luna. Auto selection uses the same list when no model options are configured. GPT-6.3 Astra and GPT-6.2 Astra support the existing low/medium/high/xhigh/max effort routing; Ultra and Persistent modes are not exposed by this routing.
  - **Codex configuration migration**: On startup, `migration/2026-12-18-update-codex-default-model.mjs` changes an existing Codex configuration's missing or `gpt-6-sol` default to `gpt-6.2-sol`, adding that model to its saved list if needed. Other defaults, including an explicitly empty default, are preserved. Saved lists are not replaced with the new presets; to adopt the full list, use **Reset** in the Codex group under **Admin Settings → Agent Models & Defaults**, then save.
  - **OpenCode model groups**: `lib/agentModels.ts` separates **Go / Pay-as-you-go** and **Free** models for Admin Settings and model dropdowns. `opencode.freeModels` stores the editable free list; missing lists use built-in defaults. Existing `availableModels` entries with a `-free` suffix or the `big-pickle` ID are grouped as free, preserving variants and deduplicating model IDs. Free models retain their provider prefix: `opencode-go/` requires a subscription. The Free group has no Go quota bars. On runners without an active Go subscription (`Plan: "Free"` or `unauthenticated`), model dropdown menus present only free models under `opencode/`.
- **AI Agent Quota Monitoring**: Runners collect agent quota usage from Claude, Antigravity, and Codex via tmux pane capture, and OpenCode Go via `opencode api GET /api/experimental/usage/limits`. Aggregated quota is saved under `${ARONDO_CONFIG_DIR}/autoagent/agent/quota.json` on the server and displayed in the Runners dashboard. When `data.go` is present, the Runner uses the workspace ID as `Account` and the fixed label `Plan: "Go"` for all Go-family tiers, without distinguishing Go, Go Plus, or Go Teams. Usage percentages become remaining ratios and millisecond reset times become Unix seconds. API-key billed accounts are identified so they are not presented as exhausted subscription quotas; unavailable readings are displayed as unknown rather than fabricated values.
  - **OpenCode billing states**: The Runner always reports an OpenCode quota record so the server stops re-requesting usage for an installation that cannot report Go quota. The Runner reads the stored OpenCode Console credential (`opencode api GET /api/integration`) to tell the billing modes apart: a Go subscription reports `Plan: "Go"` with usage windows, a Console account without Go (or an unconfigured installation with no credentials) reports `Plan: "Free"` with no windows, and an installation with an API-key credential reports `Plan: "API Key"` with `IsAPIKey: true`. A usage response that carries no `data` reports `Plan: "Unknown"` so the Runner page still lists OpenCode with an explicit "could not be read" message. Only the `Go` plan is eligible for Auto Mode's OpenCode fallback.
  - **New Session Quota Display**: The Agent dropdown fetches the selected Runner's latest recorded quota through `/api/agents/info?runnerId=...` and shows known hourly and weekly remaining quota as progress bars. Antigravity shows Gemini and Other groups, also displayed in its Model dropdown group headings. Claude and Codex quota appears only in the Agent dropdown. `lib/agent-quota-display.ts` shares the quota color calculation with the Runners page, and `components/DropdownQuotaBars.tsx` renders the dropdown bars. Missing data and API-key billing are labeled explicitly.
  - **Quota account identity**: Quota records use `Type_Account_Plan` keys. For all quota-reporting agents, `lib/runner-manager.ts` replaces missing, blank, `unknown`, or `unauthenticated` accounts with the Runner ID before saving both the quota record and the Runner's `quotaAgents` reference. Placeholder matching ignores case and surrounding whitespace. Known accounts continue to share quota records across Runners when their agent type and plan match. Existing unidentified references switch on each Runner's next quota refresh.
  - **Codex status parsing**: The normal Runner parser supports both older boxed `/status` output and the v0.178.0 tabbed screen without an `Account:` line. Polling completes when a primary 5-hour or weekly remaining percentage can be parsed. Account identity comes from the authentication file, and a plan absent from the screen stays `unknown`; the `Server` value is never used as account identity. Regression fixtures cover both layouts, including a tmux fetch test with LLM disabled.
  - **LLM-assisted Quota Extraction**: When default regex matching fails (or when forced via configuration) and a server-side LLM API key is present, the Runner falls back to an interactive LLM loop (`quota.interactiveStep`). The runner sends captured pane text to the server, and the server LLM analyzes the terminal screen to dismiss welcome prompts, disclaimers, or workspace trust dialogs, send slash commands (e.g. `/usage`, `/status`), and extract structured quota data using agent-specific Zod schemas (`lib/llm/quota/`). For Codex, the request optionally includes `accountId` read from authentication metadata without sending tokens; the response schema requires that exact account ID when supplied. Without it, the LLM uses an explicit on-screen account or `unknown`, never the `Server` label. Missing subscription plans remain `unknown`.
  - **ARONDO_INNER_RUNNER_QUOTA_METHOD**: Controls runner quota extraction method on the server (`AUTO` [default] vs `LLM`). When set to `LLM`, the runner skips the regex fast path and starts directly with the interactive LLM loop from the initial screen upon agent launch. This setting is strictly configured via server environment variable (validated on startup, throwing an error if set to an invalid value) and propagated to runners in the `info.fetch` request payload.
- **Secure Prompt Passing**: The Runner writes prompts to temporary files and stores the file path in `ARONDO_PROMPT_FILE`. Agent commands load the contents using quoted shell expansion `"$(< "$ARONDO_PROMPT_FILE")"`, so prompt contents are not interpreted as shell code. Claude, Codex, OpenCode, and Pi place `--` after all CLI options (and any Codex resume subcommand/session ID) and before the prompt to preserve messages beginning with a hyphen. This applies to fresh and resumed runs. The expanded prompt remains a process argument, subject to operating-system argument size limits and argument visibility. The UI "Show Prompt" panel displays the real resolved prompt instead of the original raw inputs.
- **autoagent (Auto Mode)**: Automatically selects the best agent based on hourly and weekly quota availability retrieved from the runner, then optionally lets `automodel` choose the model/effort from the selected choice's allowed model options. New chat sessions default to using the Auto agent mode.
  - **Choices**:
    - **Choice A**: Antigravity (`agy`) Gemini model group (Quota: `GeminiHourRemain`, `GeminiWeeklyRemain`; default fallback model configured in `agentModels.antigravity.gemini.defaultModel`, e.g. `Gemini 4 Hydrogen (Medium)`)
    - **Choice B**: Antigravity (`agy`) non-Gemini model group (Quota: `OtherHourRemain`, `OtherWeeklyRemain`; default fallback model configured in `agentModels.antigravity.other.defaultModel`, e.g. `Claude Sonnet 5.5 (Medium)`; model options are drawn from `agentModels.antigravity.other.availableModels`)
    - **Choice C**: Claude (`claude`) (Quota: `HourRemain`, `WeekRemain`; default fallback model configured in `agentModels.claude.defaultModel`, e.g. `opus`)
    - **Choice D**: Codex (`codex`) (Quota: `FiveHourRemain`, `WeeklyRemain`; default fallback model configured in `agentModels.codex.defaultModel`, e.g. `gpt-6.2-sol`)
    - **Choice F**: OpenCode Go (`opencode`) subscription (Quota: `FiveHourRemain`, `WeeklyRemain`, `MonthlyRemain`; all must be known and above 2%, with a non-API-key Go/Go Plus/Go Teams plan linked to the execution Runner). Uses the configured `opencode-go/` default and only Go-provider automodel options, preserving variants and inline descriptions. Unknown or API-billed OpenCode is excluded from all fallbacks and session locks; monthly exhaustion also blocks quota retries.
    - **Choice G**: Pi (`pi`) (API Key / unmetered billing). Uses the configured `pi` default model (`litellm/balanced-model`) and available models. In Auto Mode, Pi is treated alongside API Key billing agents.
  - **Selection Algorithm**:
    1. **Exhausted quota exclusion**: Remove subscription choices with known hourly or weekly remaining quota at or below 2%, including single-choice and session-locked selections. Unknown quota is not exhausted. Exhausted choices never re-enter scoring or fallback. If no eligible choice remains, return HTTP 503 without dispatching; queued messages remain pending. Quota recovery checks use the latest record per agent type and also require weekly quota above 2% when known. A quota record is also stale when its weekly (or OpenCode monthly) reset time has already passed or when `updatedAt` is older than 24 hours; stale records are demoted to unknown quota so they cannot outrank fresh agents, release session locks, and do not satisfy quota-availability retries. This prevents an expired plan's old "93% left" entry from winning Auto Mode. Entries without `updatedAt` or reset times remain fresh for backward compatibility, and stale choices remain a last-resort fallback when no known quota exists.
    2. **Quota-source preference**: Consider eligible choices with a known, non-API-key, non-stale weekly quota first. If none are known, fall back to unknown subscription quotas; use API-key billed choices only when no subscription choice is available.
    3. **Hourly Quota Filtering**: For known quota choices, if the remaining hourly ratio (`HourRemain`, `GeminiHourRemain`, `OtherHourRemain`) is below `0.15`, append it to the end of the candidate list and exclude it from scoring. If all eligible known choices are below `0.15`, score those above the 2% exhaustion threshold instead.
    4. **Weekly Time-Remaining Score**: For active choices, calculate `score = WeekRemain - WeekTimeRemain`, where `WeekTimeRemain = max(0, min(1, (ResetsAt - Now) / 604800))`. This compares the remaining quota ratio against the remaining time ratio of the quota week. Sort by score descending, followed by the low-hourly-quota choices; if re-evaluating for an existing session with an exhausted locked group, candidates within the same agent type are prioritized before candidates from other agents, except stale records, which are never re-promoted. The first candidate supplies the selected agent, fallback model, and quota-filtered model options.
  - **automodel Inference Routing**: Enabled explicitly through `setitngs.enableAutomodel` or `ARONDO_ENABLE_AUTOMODEL` (environment takes precedence). In single-use Auto sessions, `routeModel()` can choose model/effort across the selected quota group’s options using the existing DM/LLM strategy. In ongoing sessions and explicitly selected agents without an explicit effort (including explicit `--once`), only the selected model family’s effort can change, on every turn; explicitly selecting both model and effort skips dynamic effort routing. This path always calls Jev (3-second timeout), regardless of `ARONDO_INNER_AUTOMODEL_METHOD`, with no standard LLM fallback. Failure, missing key, timeout, or invalid choice keeps previous inference settings or the first-turn configured default. Fewer than two supported effort choices skips routing. `lib/llm/automodel/effort-options.ts` provides model families and capability-specific choices: Codex uses `model_reasoning_effort`, Claude uses `--effort`, Pi uses `--thinking`, Antigravity uses configured model-name variants in the same quota group, and OpenCode uses same-provider/model `#variant` entries. Explicitly configured variants take precedence; otherwise `opencode-variants.ts` expands known Go model entries using verified native variants (including single-use Auto routing). MiniMax M3 supports `#none` and `#thinking`, not numeric effort levels. Automodel excludes `opencode-go/claude-haiku-5-5#none` from both native and explicitly configured candidates to avoid invalid top-level Anthropic effort during resumed none-to-graded transitions. This prevents new selections; it does not rewrite existing OpenCode session history. Unknown models and non-Go providers require explicit variants. Unknown models do not receive guessed effort values; Codex custom models can expose effort choices in configured model strings. Auto OpenCode options remain Go-only; manual OpenCode options also include configured non-Go/Free models. `Message.resolvedEffort` and `resolvedModel` preserve each run’s actual settings for follow-ups and retries. `execCardInfoToItem()` forwards recorded effort to `ExecCard`, which displays it after the model name when present; model-name variants already encode Antigravity/OpenCode effort. `context.ts` adds bounded normal conversation history (excluding deleted and detached messages) for short follow-up decisions. API keys can be stored under `setitngs.llmApiKeys`; environment values take precedence.
    - **ARONDO_INNER_AUTOMODEL_METHOD**: Controls single-use Auto model routing (`DM` [default] vs `LLM`); per-turn effort routing always uses Jev. When set to `DM` (Decision Model), automodel prioritizes Jev System One (if `TYPESAFE_API_KEY` is configured), falling back to standard LLMs if Jev is unavailable or fails. When set to `LLM`, automodel routes directly using standard LLMs (Anthropic -> OpenAI -> Google), bypassing Jev. Configured strictly via server environment variable (validated on startup).
- **New Session Cost First Toggle**: The New Session page (including drafts) provides a **Cost First** switch above the Agent row. Enabling it resets the agent to Auto, clears the selected model, disables Agent selection, and sends `costFirst: true` when creating the session or draft (including after project-readiness confirmation). The setting resets when a new session is opened. The Admin Settings **Cost-First Model Ranking** section shows each OpenCode runner's free-model quota status (`available` or `exhausted until ...`) when the ranking contains free models; quota exhaustion from any `quota_exhausted` run is cached in the process-shared cost quota scope cache for 30 minutes.
- **Model and Thinking Effort Selection**: New Session lists model families in **Model**, with optional **Effort** choices below. `lib/model-effort.ts` shares family defaults, effective-model fallback, and capability-specific choices with the header. Antigravity folds configured suffixes into families and prefers Medium when selecting a family; OpenCode MiniMax M3 offers none/thinking. Other agents include Default to omit explicit effort. An unset model uses the configured default to determine effort choices; no resolved model or fewer than two choices hides the row. Claude, Codex, and Pi split trailing effort from the family, preserving choices after selection and parsing configured `<model> <effort>` entries.
- **Manual Agent Switching**: The session header uses `components/SessionAgentSwitchMenu.tsx` for an agent-only dropdown. Clicking an agent opens a popup with Thinking effort fixed above a scrolling Model list (Default first), sharing `ModelOptions` and `AgentOptionQuota` with New Session. Effort choices use the current model for the active agent and the configured default for other agents. Model or effort selection applies immediately and closes the popup; Auto is selected directly. OpenCode includes the Free group; Antigravity retains its two groups (Gemini and Other). `PATCH /api/sessions/[id]` accepts `agentType` and optional string `model`, saves the explicit model for subsequent runs, and clears Auto locks. Changing agents clears the previous model if a replacement is omitted; an empty model selects the configured default. Claude/Codex/Pi model strings can include a trailing effort, which the agent resolver passes separately to the CLI. The menus show the Runner’s quota and fit the viewport. `tests/server/model-effort-browser.spec.ts` verifies selection, persistence, and fixed effort positioning at mobile and desktop widths; `new-session-model-select.spec.ts` covers family parsing and configured choices.
- **Decision Mode (Jev System One)**: Allows running fast categorical decisions directly without spawning an agent process on a runner. Configurable via `agentType: "decision"` (or `--agent decision` / `--agent jev` in `cli/arondo-cli send`). The server-side Decision Engine (`lib/decision/runner.ts`) parses user prompts for explicit candidate choices (or defaults to Yes/No or action verdict criteria), evaluates them via TypeSafe AI System One (`TYPESAFE_API_KEY` / `https://api.typesafe.ai/v1/systemone`), and records probability distributions, risk levels, and response latency directly in the session card. Decision Mode works both with connected runners (incorporating git diff context when available) and standalone (`--no-path` / runner-free).
- **Admin Settings Navigation**: `/admin/settings` is an index linking to eleven section subpages, including Runner Updates and Skills. A shared layout enforces admin access and provides navigation back to the index; each subpage loads only its own required data.
- **Skill Installation & Inspection**: `/admin/settings/skills` is split into two subpages under a shared sub-navigation layout: **Installed Skills** (`/admin/settings/skills` and `/admin/settings/skills/installed`, default) reads cached per-runner snapshots from `GET /api/skills/installed/cache` (`${ARONDO_CONFIG_DIR}/cache/skills/runners/${runnerId}/installed.json` via `lib/installed-skills-cache.ts`) on load, and only queries `GET /api/skills/installed?runnerId=...` across the selected compatible Runners in parallel when the user clicks **Refresh** (both subpages share `RunnerSelector.tsx`/`useRunnerSelection()`, which selects all online Runners by default; only selected Runners are shown, refreshed, installed to, or uninstalled from, and the install/uninstall APIs accept an optional `runnerIds` array that defaults to all connected Runners when omitted), merging results via `mergeInstalledSkillsByRunner()` and grouping by repository via `groupMergedSkillsByRepo()` in `lib/skills.ts` (omitting paths/full agent-runner lists on cards and only prompting when Runners or supported agents — `Antigravity CLI`, `Codex`, `Claude Code`, `OpenCode`, `Pi` — are missing via `getMissingSupportedAgents()`, with search/coverage filters, quick links to install missing skills, per-runner raw CLI output, and click/checkbox multi-select with an **Uninstall** action via `POST /api/skills/uninstall` that dispatches `skills.uninstall` across the selected connected Runners and removes uninstalled skills from the per-runner `installed.json` cache); **Install Skills** (`/admin/settings/skills/install`) installs named skill(s) from a GitHub repository or Git URL (or quick-fills built-in skills like `arondo-cli`, with automatic server-side skill discovery via `GET /api/skills/list`, multi-skill selection, and Select All) across the selected connected compatible Runners and all agent groups (`codex`/OpenCode/Pi sharing `~/.agents/skills`, `claude-code`, and `antigravity-cli`) without manual agent selection (offline Runners cannot be selected). `lib/skills.ts` defines the groups and consolidates legacy history rows. The admin-only `/api/skills/install` GET/POST endpoint persists recent jobs as individual files in `${ARONDO_CONFIG_DIR}/skill-installations/` via `lib/skill-install-jobs.ts`, which deduplicates agent selections by location before dispatch. The server dispatches `skills.install` to each Runner; `runner/handler_skills.go` runs `npx --yes skills@latest` with argument arrays, a two-minute limit per location, bounded logs, process-group cancellation, and per-Runner serialization without blocking WebSocket reads. Requires Node.js 22.20+, npm, and npx on Runners; Git sources also need Git. Existing destinations return `skipped` unless replacement is enabled; missing Claude/Antigravity destinations can link an existing shared copy without overwriting it. The Runner also deduplicates shared locations for older callers. Results persist across reloads; server-interrupted runs are marked unknown/failed on startup and never automatically retried. The Skills action uses an explicit Install button and keeps results visible on the page.
- **Settings Session Controls**: **Admin Settings → Session & File Settings** (`/admin/settings/sessions-and-files`) groups session archive and file browser controls together. All Admin Settings sections use explicit Save/Cancel actions: edits remain local until Save. Successful saves and Cancel return to `/admin/settings`; Cancel discards unsaved edits, while failed saves keep the editor open. Generated tokens remain available in a layout-owned dialog after navigation. This also applies to automation visibility, automodel keys, runner rule sync/access, commands, and token creation/renaming/revocation. Shared draft handling and actions live in `components/admin/SettingsForm.tsx`; successful individual writes checkpoint the saved state so retries do not repeat completed operations.
- **Authentication UI**: The old Settings-page reset-token button moved into the app sidebar as a Log Out action with a confirmation dialog.
- **Inline Runner Details**: The Runners dashboard displays the runner details panel inline directly below the selected runner card for better usability.
- **Disconnected Runner Deletion**: Allows deleting registered but disconnected runners from the Runners dashboard, which purges their corresponding metadata and directories.
- **Automated Data Lifecycle**: Automatically purges orphan sessions or projects on load if their parent references (e.g. project or runner) no longer exist.
- **@ Path Selector Modal & File Upload**: Typing `@` in the chat textarea opens a file and directory selector modal to easily select a path and insert its relative path into the input field. The chat input also supports direct file uploads; uploaded files are sent to the runner's temporary directory via WebSocket `fs.upload`, and the resolved path is appended to the agent prompt automatically. Navigation ("Go Up") is allowed past the project root, with an "(outside project)" label shown once the current path leaves the project directory.
- **File Browser with Syntax Highlighting & Media Previews**: A Remote File Browser can be opened from the session's three-dot menu, featuring file previews with code syntax highlighting (loaded in 64KB chunks on scroll to support files of any size), word wrap toggle, and rich media support (images with automatic window fit / 1:1 toggle, videos and audio with HTTP Range streaming, SVGs with preview/code toggle, native browser PDF viewing, and binary fallback cards using elimination-based extension detection with an "Open as Text" option).
- **Todo Messages (Draft / Pending / Auto-Queue Follow-ups / Quota Retry)**: "Send this message later" is modeled as a single concept — a `user-todo` chat message (`Message.type === "user-todo"`) carrying a `todoStatus` and `todoTrigger` (`manual`, `codebaseReady`, `afterSession`, `quotaAvailable`, or `at`), rendered in the timeline as `UserTodoMessageCard` with a three-dot menu (Cancel / Send Now / Change Trigger, trigger options labeled "Manual"/"After Run"/"When Clean"/"Scheduled"). A session can carry multiple queued todo messages at once — the chat input is never force-disabled just because a draft/pending todo exists, so users can keep composing and queueing further follow-ups behind it. `Session.pendingTodoMessageIds`/`pendingTodoTrigger` are a denormalized cache (source of truth is the message) letting the sidebar/composer label a session "draft"/"pending" without reading `messages.json`. `lib/scheduler.ts` polls sessions with pending todos every 30s (plus an immediate event-bus fast path on `session_updated`) and evaluates each todo's trigger: `manual` never auto-fires; `codebaseReady` fires once no agent is running and the working tree is clean for that runner+repoPath; `afterSession` fires once the owning session leaves `running`/`script-running`; `quotaAvailable` fires once agent quota frees up; `at` fires at a fixed timestamp (validated to be in the future on creation/trigger-change) — on scheduler startup, any todo left stuck in `triggered` status by an interrupted process is resolved to `failed` instead of showing an indefinite "Sending…" state. A "Draft" session (manual send) and a "Pending" session (auto-send once ready) are both created via `POST /api/sessions` with `isDraft`/`draftTrigger`, which creates an idle session plus one `user-todo` message — there's no separate `"draft"` session status. Quota-exhausted runs and follow-ups queued behind a running agent add a `user-todo` message directly onto the existing session (`POST /api/sessions/[id]/todo-messages`) instead of a global scheduled-tasks table. The chat input's attach button opens a "+" popup menu (`components/ScheduleDateTimeInputs.tsx` powers the date+time picker) offering "Upload File", "Send Later" (queues as a `manual` todo), "Send When Clean" (queues as a `codebaseReady` todo), and "Schedule Send" (queues as an `at` todo at a chosen date/time) — all reuse the same todo-messages/draft-trigger plumbing for both new and existing sessions.
- **Message Completeness Check**: Normal immediate Web UI messages (new sessions and follow-ups) call `POST /api/messages/check-completeness` before clearing the input or uploading attachments. With Jev configured, `lib/message-completeness.ts` checks at most 600 Unicode characters (100 from the start + 500 from the end for longer messages), plus the last two conversational messages capped at 150 characters each. Only an explicit incomplete decision with confidence >= 0.9 opens the Keep editing / Send anyway dialog. Jev has a 1.5-second timeout; failed or unavailable checks allow sending. Editing the input or changing session/project while checking cancels the pending send. CLI, automation, scripts, slash commands, and explicit draft/scheduled/queued submissions skip this check.
- **Project Readiness Gate on `POST /api/sessions/[id]/messages`**: The dirty/busy confirmation gate applied to new session creation also applies to the very first message sent on an already-empty session (`existingMessages.length === 0`) — it checks the runner+repoPath working tree and cross-session agent activity, returning `409 { needsConfirmation, reason: { dirty, busy, isFollowup: false } }` unless `force: true` is passed. Once a session has any message, later follow-ups skip the dirty/cross-session check entirely and only block on this session's own `running`/`script-running` status or an already-queued todo ahead of it (`409 { reason: { busy, queued, isFollowup: true } }`). The `ProjectNotReadyModal`'s auto-send option for follow-ups waits on `afterSession` (done-only) instead of `codebaseReady`. `getConfirmationButtons()` (`lib/homeUtils.ts`) serves as the single source of truth for the project readiness confirmation buttons, while `canForceSend()` hides the modal's "Send now anyway" button whenever `reason.busy` is set, since the backend unconditionally rejects `force: true` while an agent is running, leaving only the auto-send/save-as-draft options.
- **Diff View File Collapse/Expand**: The visual HTML diff viewer supports collapsing and expanding individual changed files dynamically, enhancing diff readability.
- **Unread Session Completion Indicator**: Automatically tracks when background running sessions complete (`done` or `error`). It compares the session's `completedAt` timestamp with the user's `lastViewedAt` timestamp (updated via the `/api/sessions/[id]/view` endpoint). If a session has unviewed completions, the UI displays a colored dot in the sidebar (green for success, red for error) and an unread count badge on the mobile navigation menu.
- **Native Web Push Notifications (VAPID)**: Delivers server-driven native push notifications to registered desktop and mobile devices even when the browser is closed or running in the background. Push dispatches are integrated directly into `runner-manager.ts` upon agent completion, script exit, or task failure.
  - **VAPID Keys & Subscriptions**: Server auto-generates VAPID keys on first start, stored persistently in `~/.arondo/web-push.json` alongside registered client subscriptions. Subscriptions track endpoint, keys (`p256dh`, `auth`), `userTokenUuid`, `userAgent`, and creation/usage timestamps.
  - **Endpoints**: `/api/notifications/vapid-public-key` serves the public key, `/api/notifications/subscribe` and `/api/notifications/unsubscribe` register/deregister subscriptions, and `/api/notifications/test` triggers immediate or 30-second delayed test notifications to test background delivery on mobile devices.
  - **Service Worker (`public/sw.js`)**: Listens for `push` events to show native notifications with title, body, icon, badge, and deep-link payload. `notificationclick` automatically focuses existing windows or opens the relevant session URL.
  - **Settings Separation**: Client device preferences (enable/disable push for this device, 30s test push, Service Worker cache reset) live in `/settings`, while global VAPID server configuration (`contactEmail`) is managed exclusively in `/admin/settings`.
  - **PWA & iOS Support**: Works across modern browsers (Chrome, Edge, Firefox, Safari). On iOS/iPadOS 16.4+, Web Push is fully supported when Arondo is added to the Home Screen as a PWA.
- **PWA Installability**: `app/manifest.ts` provides the web app manifest (name, icons, standalone display). `components/ClientInit.tsx` registers `public/sw.js` on load to enable standalone installation across platforms as well as background Web Push notification handling.
- **Experimental Gen Main Agent (`/gen`)**: Accessed via the `Gen EXP` button to the left of `+ Session` in the sidebar (`components/AppSidebar.tsx`, `components/GenView.tsx`). Operates as a single conversational interface per client without manual session, project, or agent/model selection. During planning (`lib/gen/decision.ts`), Gen runs a multi-step ReAct loop (`generateText` up to 8 steps, forcing `submit_decision` on the final step, with `buildHeuristicDecision` fallback) equipped with read-only Runner inspection tools (`lib/gen/tools.ts`: `list_files`, `read_file`, `search_code`, `git_status`, `git_diff`, `git_log`, `git_tag`, scoped to authorized connected Runners and backed by `fs.list`, `fs.read` line ranges, `fs.search`, `git.status` branch/porcelain details, `git.diff`, `git.log` with tag decorations, and `git.tag`). Gen uses these tools to inspect project structure, files, or Git state before answering read-only questions directly, clarifying ambiguous projects, or delegating work to a Sub Agent. Before accepting a `direct_reply`, `lib/gen/evidence.ts` validates that every `evidence` entry cites a tool actually called in that run and that no "checked/verified" claim is made without a supporting call; failures trigger one retry with feedback, then an explicit unverified caveat. `lib/gen/memory-facts.ts` keeps absence claims (for example "has no tags") out of memory, and recorded facts are injected into the prompt as unverified. The server-side orchestrator (`lib/gen/orchestrator.ts`) checks the most recent sub-agent session (`id: "gen-sub-<uuid>"`) for that target project (ignoring any intervening sessions for other repositories) by comparing its `messages.json` and execution logs against the new request. When related, Gen continues that existing sub-agent session via `dispatchFollowupMessage` (preserving native CLI resume and tracking `turnNumber` / `isContinuedSession`); otherwise it creates a new follow-up-capable session (`agentType: "auto"`) via `dispatchCreateSession`, reusing `autoagent` and `automodel`. Sub-agent cards and the active status banner display the linked short session ID and turn count (`Session #xxxxxxxx · Turn #N`), post results back to the Gen chat window upon completion, compact memory automatically, and send a Web Push notification (`url: "/gen"`). Gen replies reuse the user message card with a fixed "Gen" avatar and a blue-tinted background so they remain visually distinct from user messages. All Gen messages, memory, and sub-agent session directories are stored strictly under `${ARONDO_CONFIG_DIR}/gen/${clientId}/` with runtime states isolated per user/client token.

## Project & Script History Management
- **Script Shell**: Initial script execution and restarts use the Runner's `SHELL` environment variable, falling back to `bash` when unset or empty. Zsh runs with `-ic` so `.zshrc` can load aliases, functions, and Oh My Zsh plugins; other shells use `-c`. No login shell is requested. Both execution paths share `scriptShell()` in `runner/exec.go`; agent command execution continues to use Bash when interpreting a command string.
- **Project Scoping**: Sessions are mapped to projects by repository path + runnerId. Projects store metadata at `~/.arondo/projects/[projectId]/project.json`.
- **Script History**: Commands run through `!` or the Project Page's project-scoped Run Script action are recorded per project in `~/.arondo/projects/[projectId]/script-history.json` and provide the `Run Script` and quick-exec suggestions. The UI requests the validated top 8 entries (`?validate=1&limit=8`) and falls back to the unvalidated top 8 when the runner is offline or does not support `exec.validate`.
- **Script Input Waiting Detection (Linux only)**: Linux Runners inspect `/proc/<pid>/wchan` of the script process and all its descendants (including foreground commands that interactive shells place in their own process group) for TTY read wait channels. When a script waits for terminal input, its execution card shows a keyboard icon, the session status becomes `needs_attention` (restored to `script-running` or `running` once input is submitted), and Arondo sends a push notification. Each new wait cycle after submitted input sends a new notification. Unavailable on macOS and Windows.
- **Non-Zero Agent Exit Classification**: When an agent exits non-zero, Arondo uses Jev System One to classify the outcome, distinguishing actionable failures (invalid model selections, quota exhaustion, agent-side failures, invalid invocation parameters) from tasks completed with warnings where a substantive answer was produced in stdout. When stdout is present, Jev evaluates only stdout so stderr messages alone do not turn a run into a failure; stderr is sent only when stdout is empty.
- **OpenCode Haiku `#none` Compatibility Note**: Excluding `opencode-go/claude-haiku-5-5#none` prevents new Automodel selections but does not repair existing OpenCode session history. In OpenCode v2.2.5, a resumed Haiku session that previously used `none` can fail when switching to a graded effort unless `"compatibility": { "supportsEffortUpdates": false }` is set for `providers.opencode-go.models.claude-haiku-5-5` in the Runner's OpenCode config.

## Data Migrations, Automation API, Runner Updates & Testing
- **Data Migrations (`migration/`)**: On startup, the server finds `YYYY-MM-DD-description.mjs` in `migration/`, sorts them by filename, and runs each exported default (or `migrate`) function with `{ configDir }` before accepting requests. Migrations run on every restart and must be idempotent.
- **Automation API & Sessions**:
  - Authenticate with `x-arondo-token: <client_access_token>` or `?token=<client_access_token>`.
  - `POST /api/sessions` creates a session (`repoPath`, `automation`, `noProject`, `runnerId`, `prompt`, `agentType`, `name`, `force`). Setting `automation: true` creates a hidden project-free session (`automation: true`, `noProject: true`) with a dedicated Runner workspace at `${ARONDO_CONFIG_DIR:-$HOME/.arondo}/automation-workspaces/YYYY-MM-DD_HH-mm-ssZ-<random>/` (UTC) and picks an accessible connected Runner at random if `runnerId` is omitted. Hidden by default (`setitngs.showAutomationSessions`), retained for `automationSessionRetentionHours` (default 72h, env `ARONDO_AUTOMATION_SESSION_RETENTION_HOURS_DEFAULT`); workspaces persist until manually removed.
  - `POST /api/sessions/{id}/messages` sends follow-up messages; `GET /api/sessions/{id}` polls session status (`idle`, `running`, `script-running`, `done`, `needs_attention`, `error`).
  - Sidebar lists tag sessions with **Jev**, **Automation**, and **Once** badges where applicable.
- **CLI (`cli/arondo-cli`) Details**:
  - `send`: Creates or continues a session and streams/polls until completion. Defaults to current working directory and matching-hostname runner unless `--automation` or `--no-path` is set (which picks a random accessible runner). With `--attach`, the server-selected runner is reused for the session so the uploaded paths stay valid. `--resume` targets the most recent session for runner+repoPath. `--once` (with `--automation`) creates a single-use session disallowing follow-ups; `--cache on` (requires `--once`) caches outputs in `${ARONDO_CONFIG_DIR}/cache/once/${sha256}` for 7 days (timestamp in `${hash}.meta.json`). With `--attach`, the CLI fingerprints the prompt and each attachment's name and SHA-256 content into `cacheKey` (the runner-side upload paths are excluded because they change on every run), so different attachments never share a cached result. `--confirmation auto|draft|force` handles `needsConfirmation` responses. `--output plain|json|html` selects output format (`json` returns `sessionId` and `rawOutput`).
  - `decide`: Executes fast server-side categorical decisions via TypeSafe AI System One (`jev-latest`, `TYPESAFE_API_KEY`) without a runner. Expects JSON via argument or stdin with `questions` (`choice`, `score`, `noul`) and optional `state`/`model`. Runs as `--automation --once`; `--output json` includes `decisionAnswers`.
  - `skills/arondo-cli`: Bundled agent skill for delegating tasks and running decisions via Arondo CLI, installable to agents via `npx skills`.
- **Runner CLI & Auto-Update Mechanics**:
  - Flags: `--server`, `--token` (or `ARONDO_RUNNER_TOKEN`), `--check-connection` (10s authenticated Ping/Pong check without registration or token binding), `--version`, `--auto-update` (default `false`), `--log-level` (or `ARONDO_LOG_LEVEL`, `info` or `debug`, default `info`).
  - `setitngs.runnerDownloadUrl` in `arondo.json` (configured in **Admin Settings → Runner Updates**) defaults to `https://github.com/handsomecheung/Arondo/releases/download/v${version}/arondo-runner-${os}-${arch}` (`darwin` mapped to `macos`).
  - When `--auto-update=true` and the server sends `runner.update`, the runner downloads the binary (5m timeout, without forwarding its token), verifies `--version` (5s timeout) and `--check-connection` (15s timeout), waits for all active non-idle tasks/PTYs/callbacks to finish (treating idle `shell.spawn` sessions with no foreground/child processes as non-blocking and closing them with `SIGHUP` before exec), freezes new task admission, backs up to `<executable>.previous` under `<executable>.update.lock`, and calls `execve` preserving PID, args, env, and stdio. Restores backup if `execve` fails. Rate-limited to one attempt per minute for the same version.
  - `runner/build.sh` embeds `package.json` version via `-ldflags "-X main.Version=<version>"`. Tagged releases build `arondo-runner` and `arondo-cli` for Linux amd64, macOS amd64, and macOS arm64.
- **Integration Testing (`npm run test:integration`)**:
  - Uses Playwright (`tests/server/`, `tests/runner/`). Spawns Next.js on port `3252` with temporary config `.arondo-test/` and a local Go runner binary. Requires Playwright Chromium (`npx playwright install --with-deps chromium`, or Nix `LD_LIBRARY_PATH` shell with `alsa-lib`, `at-spi2-core`, `dbus`, `expat`, `glib`, `libgbm`, `libx11`, `libxcb`, `libxcomposite`, `libxdamage`, `libxext`, `libxfixes`, `libxkbcommon`, `libxrandr`, `nspr`, `nss`, `systemd`).

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->
