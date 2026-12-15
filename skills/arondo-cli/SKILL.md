---
name: arondo-cli
description: Delegate tasks to an AI agent, ask the Gen Main Agent to plan and delegate work, run fast categorical decisions with Jev System One, or inspect runner and quota status through Arondo CLI when a reachable Arondo server and Runner should perform the work. Use for creating, continuing, and collecting results from remote agent sessions; not for direct local model CLIs.
---

# Arondo CLI

Use `arondo-cli` (or `cli/arondo-cli` when working inside an Arondo checkout) to interact with an Arondo server: ask the Gen Main Agent to plan and delegate with `gen`, delegate bounded tasks to remote AI coding agents with `send`, execute fast categorical classifications without a runner using `decide`, or inspect runner and session status with read-only commands.

## Before delegation

Confirm that `arondo-cli` is available in `$PATH` (or built as `cli/arondo-cli` in the local checkout). Note that Windows is currently not supported; prebuilt binaries target Linux and macOS (`linux-amd64`, `macos-amd64`, `macos-arm64`).

If `arondo-cli` is not installed, download the prebuilt release binary:

```bash
# Download and install arondo-cli into ~/.local/bin (or any directory in $PATH)
OS=$(uname -s | tr '[:upper:]' '[:lower:]' | sed 's/darwin/macos/')
ARCH=$(uname -m | sed -e 's/x86_64/amd64/' -e 's/aarch64/arm64/')
mkdir -p ~/.local/bin
curl -sSL -o ~/.local/bin/arondo-cli "https://github.com/handsomecheung/Arondo/releases/latest/download/arondo-cli-${OS}-${ARCH}"
chmod +x ~/.local/bin/arondo-cli
```

Alternatively, build it from the repository checkout:
```bash
cd cli && go build -o arondo-cli .
```

Next, obtain a permitted server URL and client token. The CLI accepts command-line options, `ARONDO_SERVER` / `ARONDO_CLIENT_TOKEN`, or the `cli` object in `~/.arondo/arondo.json` (or `$ARONDO_CONFIG_DIR/arondo.json`). Earlier sources in that list take precedence:

```json
{
  "cli": {
    "server": "https://arondo.example",
    "clientToken": "client_access_token"
  }
}
```

```bash
arondo-cli send --server "$ARONDO_SERVER" --client-token "$ARONDO_CLIENT_TOKEN" ...
```

Treat the token as a secret: do not echo it, include it in prompts, or put it in reports. Choose a connected Runner with `--runner-id` or `--runner-name` whenever the local hostname does not uniquely identify the intended Runner (if multiple runners share the same name, use `--runner-id` instead of `--runner-name`).

## Start a task (`send`)

Use an explicit repository path for work in an existing project. When `--path`, `--automation`, and `--no-path` are omitted, the current working directory is used as the repository path. Keep the prompt self-contained: name the expected outcome, relevant files or constraints, and validation expected from the delegated agent.

```bash
arondo-cli send \
  --server "$ARONDO_SERVER" \
  --client-token "$ARONDO_CLIENT_TOKEN" \
  --runner-id "<runner-id>" \
  --path "/absolute/path/on/the/runner" \
  --agent auto \
  --output json \
  "Implement the requested change and run the relevant validation."
```

- **Agent selection (`--agent`)**: Choose from `auto`, `antigravity`, `claude`, `codex`, `opencode`, `pi`, or `decision`. Prefer `auto` unless a specific agent is requested. Auto Mode can select OpenCode when the execution Runner has verified Go subscription quota above 2% in its 5-hour, weekly, and monthly windows. OpenCode Auto runs use only `opencode-go/` models; API-billed and unknown-quota OpenCode installations are excluded.
- **Attachments (`--attach <file>`)**: Upload a local file to the target Runner and attach it to the message, like the web UI; the agent receives the Runner-side path. Repeatable; each file is limited to 50 MB. For new sessions without `--runner-id`/`--runner-name`, the Runner matching the current hostname is used. With `--automation` or `--no-path`, the server picks a random accessible connected Runner and the session reuses it, so no hostname match is required.
- **Cost First (`--cost-first`)**: New sessions only. Select the lowest-cost eligible agent/model from the server's cost-ordered list (configured in Admin Settings -> Agent Models, and optionally refreshed daily via Gemini when `GOOGLE_GENERATIVE_AI_API_KEY` is set). On failure, it retries with the next eligible candidate; on `quota_exhausted`, the entire shared quota scope (such as `opencode:free`) is cached as exhausted for 30 minutes and skipped. When the cost list is empty or no candidate is eligible, the request falls back to normal agent/model selection. Cannot be combined with `--session-id` or `--resume`.
- **Free First (`--free-first`, deprecated)**: New sessions only. Prefer OpenCode's configured free models for the session; the created session keeps the preference for later turns. Use `--cost-first` instead. Cannot be combined with `--session-id` or `--resume`.
- **Automodel inference settings**: When enabled by the administrator, single-use Auto sessions (`--agent auto --once`) can route model and effort. Ongoing sessions select effort on every turn through Jev (3-second timeout) while keeping the model family; explicitly selected agents also keep their model family, including with `--once`. Jev failure keeps previous settings (or first-turn defaults), with no standard LLM fallback for effort routing. Only supported effort choices are offered; OpenCode automatically offers native variants for known Go models (MiniMax M3: `#none` / `#thinking`), including single-use Auto routing. Automodel excludes Haiku 5.5 Go’s `#none` even when configured, to avoid invalid effort values on resumed requests. Existing OpenCode v2.2.5 sessions with prior `none` history may still need model compatibility `supportsEffortUpdates: false` in the Runner’s OpenCode configuration before retrying; excluding a candidate does not rewrite history. Configured `provider/model#variant` entries override native candidates for that model; unknown models and other providers require configured variants.
- **Automation (`--automation`)**: Create a project-free session marked `automation: true` with a fresh Runner-side workspace in `${ARONDO_CONFIG_DIR:-$HOME/.arondo}/automation-workspaces/`, named with a UTC datetime and random suffix. Without `--runner-id` or `--runner-name`, an accessible connected Runner is selected at random. Decision agents need neither a Runner nor a workspace. Sessions, tasks, search results, todos, and notifications are hidden unless an admin enables **Show automation sessions**. Direct session-ID access still works. Workspaces are retained until manually removed, including after session deletion. Do not combine with `--path`, `--no-path`, `--resume`, or `--session-id`. To continue later, use `send --session-id <id>` without `--automation`.
- **Standalone runs (`--no-path`)**: Use `--no-path` to create a visible session in a dedicated temporary directory without a project path (mutually exclusive with `--path` and `--automation`; cannot be combined with `--resume` or `--session-id`).
- **Single-use & caching (`--once`, `--cache`)**: Pass `--once` with `--automation` to create a single-use session that rejects follow-up messages. Add `--cache on` (default: `off`, requires `--once`) to return cached results from `${ARONDO_CONFIG_DIR}/cache/once/` for matching prompt hashes without invoking an agent for seven days. With `--attach`, the cache key also covers each attachment's name and SHA-256 content (never the per-run Runner upload paths), so messages with different attachments never collide. Expired files remain on disk and are refreshed after a successful agent run.
- **Polling & Timeout**: The command blocks until completion (defaults: 3-second polling via `--poll-interval` and 600-second timeout via `--timeout`).
- **Failures**: A failed session exits nonzero and prints its failure reason to stderr. If a completion event omits the reason, the CLI refreshes it from the session API. JSON stdout stays machine-readable.
- **Output format (`--output`)**: Defaults to `plain` (streams terminal output in real time). Set `--output json` to output structured JSON with `sessionId` and `rawOutput` (for `decide`, it also includes native Jev `decisionAnswers`). Set `--output html` to output rendered HTML.

## Continue a task

For a known session, preserve its conversation context with `--session-id`:

```bash
arondo-cli send --server "$ARONDO_SERVER" --client-token "$ARONDO_CLIENT_TOKEN" \
  --session-id "<session-id>" "Address the failing test and rerun it."
```

Use `--resume` to continue the most recently updated session for the chosen Runner and repository path. Do not combine it with `--session-id`, `--automation`, or `--no-path`.

`send` also accepts configured Agent Commands such as `/commit` and `/commit message`. The server resolves matching built-in, default, and project commands before running or queueing the agent, including matcher capture groups such as `$1`. The session history keeps the slash command as the displayed message and records the expanded instruction as the prompt. Commands such as `/review` and `/btw` that run in a separate context require an existing session.

## Handle outcomes

When using `--output json`, parse the stdout JSON: `sessionId` identifies the session for follow-ups, and `rawOutput` contains the agent stdout. For `decide`, use `decisionAnswers` rather than parsing the formatted output. In `html` mode, rendered HTML is written to stdout upon completion. In `plain` mode, output is streamed to stdout and the session ID is logged to stderr. A non-zero exit means the session ended in an error or the CLI could not complete the request.

If the CLI returns `needsConfirmation: true` (e.g. uncommitted changes in the repository or an agent is already running), inspect why the project is dirty or busy. Retry with `--confirmation auto`, `--confirmation draft`, or `--confirmation force` according to user intent:
- `auto`: Queue for automatic send once the project/codebase is ready.
- `draft`: Save as a manual draft.
- `force`: Bypass the dirty/busy check and send immediately.

Do not automatically retry failed commands or use `--confirmation force` merely to make a delegation proceed without explicit intent.

## Fast Categorical Decisions (`decide`)

Run fast categorical decisions, classifications, triage, or probability evaluations powered by TypeSafe AI's System One model (`jev-latest`) without spawning a coding agent or connecting a runner:

```bash
arondo-cli decide '{
  "state": "Our API integration started returning 500 errors on every request about 20 minutes ago, and we cannot process customer orders.",
  "questions": {
    "department": {
      "type": "choice",
      "instructions": "Which team should handle this",
      "criteria": {
        "billing": "Payment or subscription issues",
        "technical": "Bugs or integration problems",
        "sales": "Pricing or account questions"
      }
    },
    "frustration": {
      "type": "score",
      "instructions": "How frustrated the customer appears",
      "criteria": [
        "Calm, just stating facts",
        "Frustrated but civil",
        "Very angry, strong language"
      ]
    },
    "is_urgent": {
      "type": "noul",
      "instructions": "The message conveys urgency or time-sensitivity"
    }
  }
}'
```

Or pipe JSON directly via standard input:

```bash
cat payload.json | arondo-cli decide
```

- **Input format**: Expects a JSON object containing a `questions` map. Supported question primitives:
  - `choice`: Categorical selection among string options (`choices` array or `criteria` map with descriptions).
  - `score`: Ordered evaluation scale between 2 and 10 levels (`criteria` array).
  - `noul`: Bernoulli truth probability estimation between 0.0 and 1.0 (True/False propositions).
  - Optional `state` context; optional `model` override.
- **Server-Side Execution**: Runs directly on the server via `TYPESAFE_API_KEY` (in ~180ms) without requiring a connected runner or git repository.
- **Ephemeral & Web-Clean**: Automatically runs with `--automation` and `--once` semantics.
- **Output**: Formatted plain text by default, or structured JSON when using `--output json`. JSON output includes `decisionAnswers`, the native Jev answer map with choices, probabilities, and confidence values.

## Gen Main Agent (`gen`)

Ask the Gen Main Agent to infer the target project and delegate the work to a Sub Agent. `gen` shares the same conversation and memory as the web Gen tab for the same client token, so it can continue prior context.

```bash
# Delegate a task and wait for the Sub Agent to finish (default)
arondo-cli gen "Fix the failing tests in the checkout project"

# Dispatch only, then return immediately
arondo-cli gen --no-wait "Refactor the auth middleware"

# Print the Gen conversation and memory
arondo-cli gen
```

- **Inference, not explicit targeting**: Unlike `send`, `gen` does not accept `--path` or `--agent`; the Gen orchestrator chooses the project, Runner, agent, and model. Use `--runner-id` or `--runner-name` to restrict inference to one Runner.
- **Waiting**: The default blocks, polls `/api/gen` every `--poll-interval` seconds (default 3), and exits after the Sub Agent reaches `done`, `error`, or `stopped`. `--timeout` defaults to 600 seconds. Use `--no-wait` to return after dispatch and rerun `arondo-cli gen` later to read the reply.
- **Output**: Plain mode prints the Gen messages and the final Sub Agent reply; `--output json` returns `genMessageId`, `subSessionId`, `status`, `subAgent`, and `reply` (or the full `{messages, memory}` state when no message is provided). A failed or stopped Sub Agent exits nonzero.
- **Follow-up in the Sub Agent session**: The returned `subSessionId` can be inspected with `arondo-cli get-messages --session-id <subSessionId>`.

## Inspection & Diagnostic Commands

Inspect runner readiness, quota, active sessions, and conversation history before delegating work:

```bash
# List all accessible runners, including offline runners.
# Plain output shows a summary line plus per-runner status, platform, agents,
# uptime, and a relative + absolute "last seen" time.
arondo-cli get-runners

# Check agent availability on accessible runners (including quota reasons)
arondo-cli get-agents

# View latest recorded quota usage across runners.
# Plain output renders remaining ratios as progress bars with reset times;
# use --output json for raw numeric values.
arondo-cli get-quota

# Force an asynchronous quota refresh across runners
arondo-cli update-quota

# List active sessions
arondo-cli get-sessions

# List accessible projects
arondo-cli get-projects

# Print full conversation history of a session (supports --output plain, json, or html)
arondo-cli get-messages --session-id "<session-id>" --output html
```

OpenCode quota records use the fixed `Plan: "Go"` label when the authenticated usage response contains Go quota; this label does not distinguish Go, Go Plus, and Go Teams. Installations without a Go subscription are recorded as `Plan: "Free"`, and installations billed by provider API key as `Plan: "API Key"` with `IsAPIKey: true`; both report no usage windows. A usage response that carries no data is recorded as `Plan: "Unknown"`.

All commands use the same server and token resolution order (`--server` / `--client-token` > env vars > `~/.arondo/arondo.json`).
