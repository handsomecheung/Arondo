Translated by AI([日本語](README.ja.md) | [简体中文](README.zh-Hans.md) | [繁體中文](README.zh-Hant.md))

# Arondo 


<picture><source media="(prefers-color-scheme: dark)" srcset="public/logo.svg"><img src="public/logo.svg" alt="Arondo logo" height="32"></picture> Arondo is a mobile-first developer workspace that delegates coding tasks to AI agents and monitors executions across multiple machines. It follows a **Frontend + Server + Runner** architecture where lightweight Go-based Runners run on development machines and a central Server coordinates all operations.

- **Local-First Workflow**: While many coding agents offer similar remote capabilities, they typically require changing your workflow and moving your entire development environment to the cloud. Arondo is built for developers who want to keep their own machines at the center of their development workflow.
- **Security & Sandboxing**: Arondo invokes agents with full permissions. Sandboxing and isolation belong at the underlying environment layer rather than trying to restrict an agent's behavior on the host. If your development environment is not already running inside a sandbox, please carefully consider the security risks.

## Basic Workflow

Arondo lets you delegate work to an AI agent from a mobile-friendly workspace, review the changes, validate them, and continue the same conversation until the task is ready to commit.

### 1. Start a session

Choose a connected Runner, project directory, and AI agent (or **Auto**), then describe your task and send it. The Agent and Model menus display remaining hourly and weekly subscription quotas directly as progress bars. Enable **Cost First** on the New Session page to automatically use the lowest-cost eligible agent/model from the configured cost ranking; the Agent selector is disabled while it is enabled. The **Cost-First Model Ranking** section in Admin Settings shows each OpenCode Runner's free-model quota status when free models are included.

<img src="public/readme/basic-usage/01-create-session.jpg" alt="Creating a new session by choosing a runner, project, and agent, then entering a task" width="360">

### 2. Review, validate, and commit

Review the agent's markdown response and visual Git diff, run validation scripts, send follow-up instructions when needed, and commit the completed work from the same session.

<p>
  <img src="public/readme/basic-usage/02-review-result.jpg" alt="Completed Codex response with changed-file links and a follow-up message input" width="360">
  <img src="public/readme/basic-usage/03-review-changes.jpg" alt="Git diff viewer showing changed files and inline additions and deletions" width="360">
  <img src="public/readme/basic-usage/04-run-test.jpg" alt="Session script card showing integration test output" width="360">
  <img src="public/readme/basic-usage/05-follow-up-fix.jpg" alt="Failed test output followed by a request to reapply the application changes" width="360">
  <img src="public/readme/basic-usage/06-commit.jpg" alt="Completed commit agent command and final Codex response" width="360">
</p>

## Core Features

### Multi-Agent Support & Auto Mode

Arondo supports **Claude Code**, **Codex CLI**, **OpenCode**, **Antigravity CLI (`agy`)**, and **Pi**, with full conversation continuity (session resume) across turns.

- **Auto Mode (`autoagent`)**: Automatically selects the best installed agent on the target Runner based on live subscription quota availability—filtering out exhausted quotas and stale records (past reset or older than 24 hours), prioritizing higher remaining weekly capacity relative to reset time, and holding back API-key-billed options as a fallback.
- **Dynamic Model & Effort Routing (`automodel`)**: When enabled with TypeSafe AI Jev System One (or standard LLM API keys), automatically selects the optimal model and reasoning/thinking effort for single-use tasks, and dynamically adjusts thinking effort on every turn in ongoing sessions.
- **Quota Monitoring & Auto-Retry**: Tracks remaining quota across Runners and automatically schedules a retry when an agent hits a rate or quota limit.

<img src="public/readme/auto-mode-quota.png" alt="Runner page showing Claude, Antigravity, and Codex quota information used by Auto Mode" width="360">

### Agent Slash Commands

Type `/` in a session or on the New Session page to run built-in or custom regex-powered slash commands configured in **Admin Settings → Default Agent Commands**:

- `/review [--agent <name>] [instructions]` — Runs a detached agent in a fresh context to review the working tree without modifying files or interrupting the main conversation.
- `/btw [--agent <name>] <message>` — Asks an independent side question using the session's conversation context without modifying files.
- `/new`, `/rename`, `/delete`, plus custom project or global commands (e.g., `/commit`).

<p>
  <img src="public/readme/agent-command-add.png" alt="Agent Commands settings form for creating a custom slash command" width="360">
  <img src="public/readme/agent-command-list.png" alt="Session command menu listing built-in and custom slash commands" width="360">
</p>

### Install & Inspect Skills Across Agents

Open **Admin Settings → Skills** to switch between two subpages:

- **Installed Skills** (`/admin/settings/skills`, default): Loads cached global skill snapshots from `${ARONDO_CONFIG_DIR}/cache/skills/runners/${runnerId}/installed.json` without querying Runners on every visit. A **Runners** selector (all online Runners selected by default) scopes every action on the page. Clicking **Refresh** runs `npx skills list -g` across the selected Runners in parallel (reading and mtime/size-caching `SKILL.md` descriptions on each Runner in `${ARONDO_CONFIG_DIR}/cache/skills/runners/${runnerId}/descriptions.json`), updates the server cache, merges the results, and groups all skills by repository address (showing each skill's description, search/coverage filters, prompts and quick install links only when Runners or supported agents — `Antigravity CLI`, `Codex`, `Claude Code`, `OpenCode`, `Pi` — are missing, and raw CLI output per Runner). Click skill cards (or checkboxes / **Select all**) to multi-select skills and click **Uninstall** to remove them from all agents across the selected Runners and update the cache.
- **Install Skills** (`/admin/settings/skills/install`): Enter a GitHub repository (e.g. `owner/repo` or a Git repository URL) and one or more skill names from `SKILL.md` (or choose from built-in skills like `arondo-cli`). The form automatically discovers skills in the repository with multi-selection and a Select all button. Installations automatically target all agents (Codex / OpenCode / Pi sharing `~/.agents/skills`, Claude Code, and Antigravity CLI) across all connected compatible Runners (offline Runners are ignored). Installation runs in the background and reports results and logs per Runner and location; recent installation history survives page reloads and server restarts.

Skills are installed globally for the Runner's operating-system user using `npx --yes skills@latest`. Each Runner needs **Node.js 22.20+, npm, and npx**, plus Git for Git sources. Existing installations report **Skipped** unless **Replace existing skill** is enabled; replacement also updates agents reading the shared skill copy. Update and restart older Runners to enable this feature. Installing a skill does not install its external dependencies or configure credentials it requires.

Installation history and logs are stored on the **server** in `${ARONDO_CONFIG_DIR}/skill-installations/<jobId>.json` (default `~/.arondo/skill-installations/<jobId>.json`). Each result contains its log in `results[].output`. When a new job is created, history retains the latest 20 jobs plus any older jobs still running. Select or enter the `name`(s) declared in `SKILL.md`.

### Scripts & Fallback Terminal

- **Quick Scripts (`!`)**: Type `!` in chat or use **Run Script** on a Project Page to run shell commands and scripts concurrently in a PTY. Frequently used commands are saved per project for quick access; the recent lists only show commands that still resolve for the project's runner.
  Commands, including restarts, run with the Runner's `$SHELL` (falling back to Bash when `SHELL` is unset or empty). Zsh runs with `-ic` to load `.zshrc`, including configured Oh My Zsh plugins, aliases, and functions; other shells run with `-c`. No login shell is requested. Shell syntax follows that shell; use `bash -c '…'` explicitly for Bash-specific commands. Executable script files use their own shebang.
- **Interactive Terminal**: Open a live `xterm.js` shell on the Runner from the session menu when manual inspection is needed, complete with a mobile special-keys bar (`ESC`, `TAB`, `CTRL`, `ALT`, arrows, `F1`–`F12`).

<p>
  <img src="public/readme/script-list.png" alt="Session quick-run menu showing history commands after typing an exclamation mark" width="360">
  <img src="public/readme/terminal-menu.png" alt="Session three-dot menu with the Open Terminal action" width="360">
  <img src="public/readme/terminal-htop.png" alt="Live terminal running htop with the mobile special-key bar" width="360">
</p>

### Accidental Send Check

When Jev is configured via `TYPESAFE_API_KEY` (or a custom environment variable mapped in **Admin Settings**), immediate messages in the web session chat are checked for accidentally unfinished text before starting the agent. A high-confidence detection offers **Keep editing** or **Send anyway**, preserving your input and attachments while you decide.

The check uses up to 600 characters of your message (the first 100 and last 500 for longer messages), plus up to 300 characters from recent conversation. The full message still goes to the agent. Jev checks time out after 1.5 seconds; unavailable or failed checks allow sending normally. CLI requests, automation, slash commands, scripts, and explicit draft or queued submissions skip the check.

### Todo Messages & Smart Queuing

When a repository has uncommitted changes or an agent is already running, Arondo warns you and lets you queue prompts as **Todo Messages**—dispatched automatically once the codebase is clean, after the current run finishes, at a scheduled date/time, or manually.

The **To-Do Messages** icon in the app header (left of the Task Queue icon) shows the total pending count across all sessions. Open it to view every pending Todo Message with its project and session names, and use each card's three-dot menu to send it now, change its trigger, or cancel it. Tap outside the modal to close it.

<p>
  <img src="public/readme/todo-new.png" alt="New session form with automatic, manual, and scheduled Todo Message modes" width="360">
  <img src="public/readme/todo-confirm.png" alt="Project-not-ready dialog offering automatic, manual, and immediate send options" width="360">
  <img src="public/readme/todo-message.png" alt="Pending Todo message waiting for the codebase to be ready" width="360">
</p>

### Mobile-First Workspace & PWA

- **Installable PWA & Web Push**: Install Arondo to your home screen and receive native VAPID Web Push notifications on desktop and mobile (including iOS/iPadOS 16.4+) when agents finish, fail, or wait for terminal input.
- **Integrated File Browser & Diff Viewer**: Browse remote files with syntax highlighting and rich media preview (images with auto window fit / 1:1 zoom, videos, audio, native PDF viewing, SVGs with code/preview toggle, and binary fallback cards with open-as-text option), insert paths with `@`, upload files directly from chat, and inspect session or project Git diffs inline.
- **Multi-User Access Control**: Role-based authentication (`admin` and `user` tokens), dedicated per-runner tokens bound on first connect, and per-runner user access control lists.
- **Gen Main Agent (Experimental)**: A unified conversational interface (`/gen`) with self-compacting memory that can inspect project files and Git state read-only, infer the target project, and delegate multi-turn tasks to sub-agents.

<img src="public/readme/access-control.png" alt="Settings page for system access tokens, runner tokens, and per-runner access control" width="360">

## Architecture

```
Browser (Next.js UI)  <--ws-->  Server (Next.js)  <--ws-->  Runner A (Go, machine-1)
                                                  <--ws-->  Runner B (Go, machine-2)
```

- **Runner** (`runner/`): Lightweight stateless Go binary connecting to the Server via WebSocket to execute agent CLIs, PTY scripts, file browsing, and Git operations.
- **Server**: Coordinates Runners, manages persistent state (`~/.arondo/` by default), and serves the web application and REST/WebSocket APIs.
- **Frontend**: Mobile-first React UI for sessions, projects, live terminals, diffs, and task monitoring.

## Getting Started

### 1. Install dependencies & configure environment

```bash
npm install
cp scripts/sample.env scripts/.env
```

### 2. Start the server & create a Runner token

```bash
./scripts/run.server.sh
```

Open [http://localhost:3251](http://localhost:3251) and sign in with the admin token printed in the server console on first startup. Go to **Admin Settings → Runner Tokens**, generate a token for your Runner, and set `ARONDO_RUNNER_TOKEN_LOCALDEV` in `scripts/.env`.

### 3. Start a Runner

```bash
./scripts/run.runner.sh
```

Or build and run the Go binary directly on any machine:

```bash
cd runner && bash ./build.sh
./arondo-runner --server ws://localhost:3251/runner --token <runner_token>
```

Runners support `--check-connection` to verify connectivity and `--auto-update=true` to automatically update when a newer server version is deployed.

### 4. Build or install the CLI (optional)

> **Note:** Windows is currently not supported; `arondo-cli` targets Linux and macOS (`linux-amd64`, `macos-amd64`, `macos-arm64`).

Build from source:

```bash
cd cli && go build -o arondo-cli . && cd ..
```

Or download the prebuilt binary from [GitHub Releases](https://github.com/handsomecheung/Arondo/releases):

```bash
OS=$(uname -s | tr '[:upper:]' '[:lower:]' | sed 's/darwin/macos/')
ARCH=$(uname -m | sed -e 's/x86_64/amd64/' -e 's/aarch64/arm64/')
mkdir -p ~/.local/bin
curl -sSL -o ~/.local/bin/arondo-cli "https://github.com/handsomecheung/Arondo/releases/latest/download/arondo-cli-${OS}-${ARCH}"
chmod +x ~/.local/bin/arondo-cli
```

## CLI & Automation API

External scripts and coding agents can delegate tasks via the REST API (`/api/sessions`) or `cli/arondo-cli`:

```bash
# Run an isolated automation task and stream/wait for completion
cli/arondo-cli send \
  --server http://localhost:3251 \
  --client-token <client_access_token> \
  --automation \
  "Summarize the system environment"

# Continue an existing session or run a slash command on the current repo
cli/arondo-cli send --resume "/commit"

# Prefer lowest-cost models from the configured cost ranking for a new session (falls back on failure)
cli/arondo-cli send --runner-id <runner_id> --cost-first "Fix the failing test"

# Attach local files (repeatable, max 50 MB each) to a new or existing session
cli/arondo-cli send --resume --attach ./error.log --attach ./screenshot.png "Why does this fail?"

# Run fast categorical decisions via TypeSafe AI Jev System One
cli/arondo-cli decide '{"questions":{"is_urgent":{"type":"noul","instructions":"Conveys urgency"}}}'

# Ask the Gen Main Agent to plan and delegate a task, then wait for the Sub Agent.
# The CLI shares the same Gen conversation and memory as the web Gen tab for this token.
cli/arondo-cli gen "Fix the failing tests in the checkout project"
cli/arondo-cli gen --no-wait "Refactor the auth middleware"
cli/arondo-cli gen  # print the Gen conversation and memory

# Inspect runners (including offline), available agents, and quotas.
# Plain output is human-readable and renders quota ratios as progress bars;
# add --output json for raw values.
cli/arondo-cli get-runners
cli/arondo-cli get-agents
cli/arondo-cli get-quota
cli/arondo-cli update-quota
```

### Agent Skill (`skills/arondo-cli`)

Install the `arondo-cli` skill into your coding agent (Claude Code, Cursor, Codex, OpenCode, Antigravity CLI, etc.) using [`npx skills`](https://skills.sh):

```bash
# Install to the current project
npx skills add handsomecheung/arondo --skill arondo-cli

# Or install globally across all projects
npx skills add handsomecheung/arondo --skill arondo-cli -g
```

From a local checkout of Arondo, you can also install the skill directly without fetching from GitHub:

```bash
npx skills add . --skill arondo-cli -g
```

## Configuration

Runtime data is stored in `ARONDO_CONFIG_DIR` (defaults to `~/.arondo/`). Most settings—including agent model defaults, LLM API key environment variable mappings, global agent rules, Web Push VAPID contact, and access tokens—are managed directly in the UI under **Admin Settings** (`/admin/settings`). Raw LLM API keys themselves are supplied via server environment variables and are not stored in `arondo.json`.

Common environment variables:

- `PORT` – Server port (default: `3251` in dev, `3250` in prod).
- `ARONDO_CONFIG_DIR` – Directory for configuration and session data (default: `~/.arondo`).
- `ARONDO_LOG_LEVEL` – Set to `debug` to enable server-side LLM quota diagnostics and Runner debug logs (Runner default: `info`; overridden by `--log-level`).
- `ARONDO_ENABLE_AUTOMODEL` – Enable automatic model and effort routing (`true` | `false`).
- `TYPESAFE_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` – Optional API keys for `automodel`, Jev decisions, and LLM-assisted quota extraction.
- `GOOGLE_TTS_API_KEY` – Optional Google Cloud Text-to-Speech key for "Read Aloud" on agent results. Separate from `GOOGLE_GENERATIVE_AI_API_KEY`: the Cloud project must enable the Text-to-Speech API.

To diagnose quota extraction failures, enable debug logging on both the server and Runner, then refresh the quota. Server logs (`[llm/quota]`) show the selected provider/model, elapsed time, and failure stage; Runner logs (`[quota/<agent>]`) show request IDs, response timing, and returned error codes/messages. The LLM fallback selects the first configured provider in Anthropic, OpenAI, Google order; it does not use Jev or retry with another provider. A Runner `NO_LLM` response can also indicate a failed model call, so check the server's `decideQuotaStep error` entry for the underlying error.

For Codex LLM quota extraction, the Runner supplies the account ID from its authentication file when available, without sending authentication tokens. The LLM uses that ID as the account identity, and its output is validated against it. Without an ID, the LLM uses an account explicitly shown on screen or `unknown`; the `Server` label is not an account. A subscription plan absent from the screen is reported as `unknown`.

Codex's normal quota parser also supports the tabbed `/status` screen in v0.178.0, which can omit the account and plan. It reads the visible 5-hour or weekly quota without requiring an `Account:` line or LLM fallback, uses the authentication file for account identity, and reports a missing plan as `unknown`.

For all agents reporting quota, the server uses the Runner ID as the account identity when the account is missing, blank, `unknown`, or `unauthenticated`. This keeps unidentified accounts on different Runners separate; known accounts with the same agent and plan continue to share quota records. Existing unidentified records are replaced in each Runner's quota references on its next quota refresh.

## Testing

Run the end-to-end Playwright integration test suite (spawns an isolated server and Go runner):

```bash
npx playwright install --with-deps chromium
npm run test:integration
```
