# issue-flow

Label-based issue state machine and deterministic GitHub/GitLab issue automation for Agentrix.

## Repository Layout

This repository is an npm-workspaces monorepo with two independently versioned products:

- `plugin/` - the issue-flow plugin/CLI: installer, skill, deterministic scripts, docs, and tests. Zero runtime dependencies beyond Node.js built-ins.
- `console/` - the management console: `console/api` (Fastify + Prisma API service) and `console/web` (Vite/React web console).
- Root-level `.agentrix/`, `.agents/skills/`, `.claude/skills/`, `.issue-flow/`, and `.github/workflows/issue-flow-*.yml` are this repository's own installed copy of the plugin (dogfooding), managed by the installer rather than edited by hand.

## Install

Run this from the project you want to enable:

```bash
curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh -o /tmp/issue-flow-install.sh && bash /tmp/issue-flow-install.sh github
```

For GitLab:

```bash
curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh -o /tmp/issue-flow-install.sh && bash /tmp/issue-flow-install.sh gitlab
```

Downloading the installer before running it keeps stdin attached to your terminal, so reinstall conflicts can prompt for `skip`, `overwrite`, `skip all`, or `overwrite all`. The `curl | bash` form is fine for one-off non-interactive installs, but it cannot show conflict prompts because stdin is already occupied by the pipe.

Preview without writing files:

```bash
curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh -o /tmp/issue-flow-install.sh && bash /tmp/issue-flow-install.sh github --dry-run
```

Overwrite generated files:

```bash
curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh -o /tmp/issue-flow-install.sh && bash /tmp/issue-flow-install.sh github --force
```

The installer clones `issue-flow` into a temporary directory, then writes the runtime files into `.issue-flow` in the current project. It also links the installed skills into the project-level Codex (`.agents/skills/`) and Claude Code (`.claude/skills/`) discovery directories.
For GitHub, committing and pushing the installed files runs a workflow that synchronizes the built-in provider labels.
For GitLab, the management console installs and updates the labels directly. Manual GitLab installs can run `issue-flow labels sync` with project label management permission.

## Create Normalized Issues

After an AI discussion clarifies a self-initiated requirement, the installed skill can create a standardized provider issue through the unified CLI:

```bash
node .issue-flow/cli.cjs issue create \
  --title "Add export support" \
  --body-file /tmp/issue-body.md \
  --type type::feature \
  --status status::active \
  --flow flow::plan \
  --priority priority::p2 \
  --size size::M
```

Use a repo-external temp body file, usually generated from `.issue-flow/templates/type-*.md`. Pass labels only when the discussion makes them clear. Creating or moving an issue directly into `flow::plan` or `flow::build` requires exactly one `size::` label; if the size cannot be judged, use `size::M` and leave a low-confidence note. Use `automation::off` when the issue should be recorded but not picked up by intake or automatic routing.

The public issue type enum is `feature|bug|debt|ops|docs|optimization`. Use `type::docs` and `.issue-flow/templates/type-docs.md` for documentation-only additions, revisions, migrations, and information architecture changes. Docs issues keep the existing `triage -> build -> approve` lifecycle and do not require a Plan.

Projects that need parallel release or integration lines can opt into Milestone target branches:

```json
{
  "milestone": {
    "enabled": true,
    "branchPatterns": ["release/*", "integration/*"]
  }
}
```

Matching branch create/delete events open or close a same-name Milestone. Before creating an issue, the agent runs `issue-flow milestone list`; when enabled, issue creation must pass `--milestone <title|none>`. The selected branch becomes both the Agentrix checkout start and final PR/MR target, while the task still works on its own topic branch. Changing the Milestone after a Plan or Build task starts is not handled.

Size labels also define Weighted Throughput: for completed issues in a time window, sum the weight of each issue's unique `size::` label (`XS=0.5`, `S=1`, `M=2`, `L=3`, `XL=5`). Issues without a size or with conflicting sizes should be excluded from the statistic.

Use `node .issue-flow/cli.cjs --help` from the repository root to discover issue, PR/MR, label, comment, review, and dispatch commands. Agent-facing provider actions covered by issue-flow should go through this CLI rather than direct `gh`, `glab`, or handwritten provider API calls.

## Visual Decision and Plan

The default plan stage remains the Markdown Plan PR/MR flow. Add `feature:visual-plan:on` to an issue to use the installed `vision-plan` skill; without that opt-in label, Issue Flow uses Markdown mode.

Visual artifacts are created under `.issue-flow/issues/{issue-number}-{slug}/`. Decision is optional; Decision and Plan are separate pages:

- `${ISSUE_FLOW_BASE_URL}/repos/{git-server-id}/{project-id}/plan/{issue-number}`

Decision 和 Visual Plan 共用同一个 Issue 级 URL，Issue Flow 根据当前 Plan MR marker 选择实际产物并渲染。Markdown Plan 直接在 provider PR/MR 中审阅，不生成 Engine URL。

Decision, Visual Plan, and Markdown Plan all use an `mr-by::plan` PR/MR. Only Decision and Visual Plan bodies link to the Engine page, and only visual submissions reply with that URL. Drafts and review history are stored in browser LocalStorage by repository, issue, and Decision/Plan type. Issue Flow reads the published visual commit through the configured GitHub or GitLab provider API and uses the current signed-in user's OAuth token for review comments and Plan merge approval. Decision approval comments on the still-open MR and resumes the original Plan task; the task updates the same branch and MR with the Visual Plan. Markdown Plan approval remains the normal provider MR merge flow. Plan approval merges that MR and moves the issue to `flow::build`. Build always creates the normal Build PR/MR.

## Release Management

`develop` is merged into `main` through the single release PR. Add release labels to that PR before merging:

- `plugin:patch`, `plugin:minor`, or `plugin:major` bumps the `issue-flow` plugin.
- `console:patch`, `console:minor`, or `console:major` bumps the console.

The label workflow commits the version change directly to `develop`, the PR head. It updates the package metadata files together, so one PR can release both products. Merging that PR to `main` creates the corresponding version tags (`vX.Y.Z` and `console-vX.Y.Z`). A new console tag builds and pushes the image once with the version, a unique SHA tag, and `latest`.

There is no extra release PR. Existing tags are detected, so rerunning a main build does not create another image for the same console version. The labels are the release decision; commit prefixes do not select the version bump.

Pinned installs can use version tags:

```bash
ISSUE_FLOW_REF=v0.1.1 \
  curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh | bash -s -- github
```

## Reinstall and Upgrade

The installer writes `.issue-flow/install-manifest.json` with tracked files and managed symlink targets. On reinstall, issue-flow automatically writes new files, updates files that still match the previous manifest, repairs managed links, and removes stale entries that have not been edited.

If an installed file was edited locally, reinstall prompts in an interactive terminal:

```text
skip / overwrite / skip all / overwrite all
```

In non-interactive environments, conflicts fail without changing files. Re-run the installer in a terminal to choose per conflict, or use the existing `--force` flag to overwrite generated files.

## What It Installs

- `.issue-flow/plugin/` - Issue Flow and Vision Plan skills and scripts
- `.agents/skills/{issue-flow,vision-plan}` - Codex project skill links
- `.claude/skills/{issue-flow,vision-plan}` - Claude Code project skill links
- `.github/workflows/issue-flow-labels.yml` - automatic provider label synchronization after install or upgrade pushes
- `.github/workflows/issue-flow-auto.yml` - automatic issue routing
- `.github/workflows/issue-flow-comment.yml` - `@agentrix` issue comment routing
- `.github/workflows/issue-flow-milestones.yml` - target branch/Milestone synchronization
- `.github/workflows/issue-flow-pr-review.yml` - optional PR/MR automatic review checks
- `.github/workflows/issue-flow-pr-review-comment.yml` - resumes the PR/MR Agentrix task when a new review comment is added
- `.github/workflows/issue-flow-pr-merged.yml` - plan/build PR merge transitions
- `.issue-flow/config.json` - issue-flow runtime path config
- `.issue-flow/cli.cjs` - stable repository-local CLI link shared by all agents
- `.issue-flow/install-manifest.json` - reinstall tracking metadata
- `.issue-flow/prompts/` - default prompt files you can edit
- `.issue-flow/templates/` - default plan templates you can edit
- `.issue-flow/issues/` - generated issue plan workspace

To uninstall, download the installer and run its uninstall target:

```bash
curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh -o /tmp/issue-flow-install.sh && bash /tmp/issue-flow-install.sh uninstall --force
```

This removes files tracked by the install manifest and managed skill links. Modified files are reported as conflicts unless `--force` is supplied.

For GitLab, it writes `.gitlab-ci.yml` and `.gitlab/issue-flow.gitlab-ci.yml` instead of GitHub workflow files.

## Prompt Principles

Treat the agent like a person. A prompt should be minimal and complete: give the agent the goal, the hard constraints, and the expected output, then let it inspect the issue, comments, PR/MR, and repository context itself.

- Action prompt files are user-editable, complete behavior templates. The runtime does not parse them or replace placeholders; it appends dynamic context in flat XML-like blocks such as `<task_input>` and `<repository_context>`.
- Dynamic task input is minimal and mutually exclusive: actions without approved plan files receive the full issue, while actions with plan files receive those paths plus a compact source issue reference.
- Do not duplicate context the runtime already provides, such as issue bodies, comment text, task ids, URLs, labels, or event metadata.
- Put durable workflow rules in the action prompts and skill docs; keep event-specific resume prompts short.
- Resume prompts should only state the new signal and the expected continuation. For example, "Issue has a new comment; review it and continue."
- Add detail only when it changes the agent's decision boundary. If a sentence merely restates available context, remove it.

## GitHub Configuration

Set these repository variables/secrets as needed:

- `AGENTRIX_BASE_URL` - Agentrix API URL
- `AGENTRIX_API_KEY` - Agentrix API key, as a secret
- `AGENTRIX_RUNNER_ID` - optional runner id
- `AGENTRIX_ISSUE_FLOW_AGENT` - optional agent name, defaults to `codex`
- `ISSUE_FLOW_AUTO_DEFAULT` - repository automation policy: `off`, `triage`, or `build` (default). Issues inherit this policy unless they carry an explicit automation label.
- `ISSUE_FLOW_REVIEW_ENABLED` - optional automatic PR/MR reviewer switch, defaults to off; set to `true` or `1` to run automatic review
- `ISSUE_FLOW_COMMENT_AUTHOR_BLACKLIST` - optional comma-separated account names whose issue/PR/MR comments are ignored by `dispatch comment` and `dispatch review-comment`; empty means no filtering (see `plugin/docs/features.md`)

GitHub label sync uses the workflow `GITHUB_TOKEN` with `issues: write`. Provider tokens are only for issue-flow routing jobs; when issue-flow starts or resumes an Agentrix task, it does not forward `GITHUB_TOKEN`/`GH_TOKEN` into the Agentrix task environment.

When an open issue-flow PR/MR body contains `<!-- issue-flow:source source_task_id=<id> source_runtime=agentrix -->`, a new GitHub review comment triggers `issue-flow dispatch review-comment`, adds an `eyes` reaction to acknowledge the trigger, and resumes that existing Agentrix task. This feedback delivery is independent of the automatic reviewer switch and does not require a follow-up summary comment.

Add the managed label `review::off` to pause automatic review for one PR/MR without changing its source issue or blocking comments from resuming the original Plan/Build task. Remove the label to restore the repository default; use the existing manual review dispatch if review should resume immediately. The label cannot override a repository-level disabled switch, does not cancel reviewer tasks already running, and does not replay review events missed while paused. `labels sync` or an installer upgrade provides the label, and `labels check` diagnoses missing or drifted metadata.

| Repository review switch | PR/MR `review::off` | Automatic reviewer |
|---|---|---|
| Disabled | Either | Disabled |
| Enabled | Present | Disabled for that PR/MR |
| Enabled | Absent | Enabled |

Review-comment task resume remains enabled in all three cases.

Automatic pipeline failure intake is currently disabled. The low-level `dispatch pipeline-failed` command and its dedicated build prompt remain available, but the installer does not create a GitHub `workflow_run` trigger for it.

## GitLab Configuration

GitLab project webhooks point directly at the issue-flow API service. The API service stores the project token, webhook secret, Agentrix API config, delivery records, and automation policy in PostgreSQL. The web management console is a separate Vite/React app that talks to the API over HTTP.

Start both the API service and web management console in development:

```bash
cp .env.dev.example .env.dev
# edit .env.dev for database, service key, public URL, and Agentrix API URL
npm run db:up
npm run db:migrate:dev
npm run dev
```

This starts PostgreSQL through Docker Compose, applies the Prisma migrations from `console/api/prisma/migrations`, loads `.env.dev`, starts the Fastify API service at `http://127.0.0.1:8788`, and starts the web console at `http://127.0.0.1:8787`.

Start the API service alone:

```bash
npm run db:migrate:dev
npm run api:dev
```

`npm run api:dev` runs `console/api/src/main.ts` and loads `.env.dev`. Production `npm run api` loads `.env`. Start the web management console alone:

```bash
npm run web
```

`npm run web` loads `.env.dev`. The web console defaults to `http://127.0.0.1:8787` and points browser requests to `ISSUE_FLOW_WEB_API_BASE_URL`. Build the production web app with:

```bash
npm run web:build
```

User GitLab OAuth access and refresh tokens are stored in `oauth_sessions` and AES-GCM encrypted before they are written to PostgreSQL. OAuth sessions are used for the console user's interactive GitLab operations. Webhook dispatch uses the administrator-managed `git_servers.admin_pat` instead. Repository Agentrix API keys are encrypted in PostgreSQL. Git server rows are administrator-managed configuration rows; `git_servers.oauth_client_secret`, `git_servers.webhook_secret`, and `git_servers.admin_pat` are stored directly in PostgreSQL and are never returned by the HTTP API.

The database schema is managed by Prisma, not by application startup code. Run `npm run db:migrate:dev` locally or `npm run db:migrate` in production before starting the API. The database URL is `DATABASE_URL`.

Git server configuration is stored in explicit `git_servers` columns, not in `.env` and not in a JSON config blob. `git_servers.agentrix_git_server_id` is passed to Agentrix as `AGENTRIX_GIT_SERVER_ID`; if it is empty, issue-flow falls back to `git_servers.id`.

Insert a GitLab server before using the console:

```sql
INSERT INTO git_servers (
  id,
  type,
  name,
  base_url,
  api_url,
  token_auth,
  oauth_client_id,
  oauth_client_secret,
  oauth_scopes,
  webhook_secret,
  agentrix_git_server_id,
  admin_pat,
  commit_author_name,
  commit_author_email,
  created_at,
  updated_at
) VALUES (
  'gitlab-main',
  'gitlab',
  'Internal GitLab',
  'https://gitlab.example.com',
  'https://gitlab.example.com/api/v4',
  'bearer',
  '<gitlab-oauth-app-id>',
  '<gitlab-oauth-app-secret>',
  'api read_repository write_repository openid profile email',
  '<backend-managed-webhook-secret>',
  '<agentrix-git-server-id>',
  '<gitlab-admin-pat>',
  'issue-flow',
  'issue-flow@example.com',
  NOW(),
  NOW()
);
```

Git server rows can be created during first-run setup and updated by admins in the console. SQL insertion remains supported for deployment automation. `commit_author_name` and `commit_author_email` are used for console-created install/upgrade commits; setup defaults them to `issue-flow` and `issue-flow@<primary-domain>` such as `issue-flow@example.com` for `https://git.example.com`. The API returns only public server fields and fingerprints. OAuth client secret, webhook secret, and admin PAT are never returned to the browser. Repositories created by install store `gitServerId`, and server-side dispatch passes `agentrix_git_server_id` to Agentrix as `AGENTRIX_GIT_SERVER_ID`. GitHub is a reserved server type in this schema but is not implemented by issue-flow service yet.

Create a GitLab OAuth application for the issue-flow console and configure the callback URL on the GitLab app. The callback URL is derived at runtime from `ISSUE_FLOW_BASE_URL` plus `/api/auth/gitlab/callback`. The API requests the scopes saved in the selected `git_servers` row. The recommended scopes are `api read_repository write_repository openid profile email`.

In local development, set the redirect URI to:

```text
http://127.0.0.1:8788/api/auth/gitlab/callback
```

For tunneled or local testing, set `ISSUE_FLOW_BASE_URL` to the externally reachable API origin and register that callback URL in GitLab. Set `ISSUE_FLOW_WEB_API_BASE_URL` to the API origin that the browser should call, for example `http://127.0.0.1:8788` when testing a local web console against a local API. `ISSUE_FLOW_APP_URL` is only used after callback completion to return to the web console.

Production `.env` uses the same variable names. The normal production command is file-based:

```bash
cp .env.example .env
# edit .env for the production Postgres, service key, Agentrix URL, and app URL
npm run db:migrate
npm run api
```

### Production Docker Image

The console can also run as a single container that serves both the Fastify API and the built web app. The image includes the matching `plugin/` source at `/opt/issue-flow/plugin`, so repository plugin installs do not clone issue-flow at runtime.

Build locally:

```bash
docker build -f console/Dockerfile -t issue-flow-console:local .
```

Run the bundled production compose stack:

```bash
docker compose -f console/docker-compose.prod.yml up --build
```

Merges to `main` automatically publish the image to GitHub Container Registry as `ghcr.io/nil4u/issue-flow-console`, tagged with the console version, a unique SHA tag, and `latest`.

Common production variables:

```bash
ISSUE_FLOW_BASE_URL=https://issue-flow.internal \
ISSUE_FLOW_WEB_API_BASE_URL=https://issue-flow.internal \
ISSUE_FLOW_APP_URL=https://issue-flow-console.internal \
DATABASE_URL=postgres://issue_flow:issue_flow@postgres.internal:5432/issue_flow \
ISSUE_FLOW_SERVICE_KEY_FILE=/var/lib/issue-flow/key \
ISSUE_FLOW_PLUGIN_DIR=/opt/issue-flow/plugin \
ISSUE_FLOW_SETUP_CODE=change-me-setup-code \
ISSUE_FLOW_AGENTRIX_BASE_URL=https://agentrix.xmz.ai \
LLM_PROXY_BASE_URL=https://api.xmz.ai \
ISSUE_FLOW_AGENTRIX_FORWARD_TOKEN=change-me-forward-token \
ISSUE_FLOW_AGENTRIX_CLI_IMAGE=ghcr.io/xmz-ai/agentrix/agentrix-cli:latest \
ISSUE_FLOW_API_HOST=0.0.0.0 \
ISSUE_FLOW_API_PORT=8788 \
npm run api
```

Startup environment reference:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string used by Prisma. |
| `ISSUE_FLOW_BASE_URL` | Yes | Public Issue Flow origin. GitLab OAuth callbacks, Agentrix event-forward WebSocket URLs, and Visual Decision/Plan URLs are derived from this value. |
| `ISSUE_FLOW_APP_URL` | Production | Web console origin used for CORS and post-login redirects. Multiple origins can be comma-separated; the first one is used as the redirect target. |
| `ISSUE_FLOW_WEB_API_BASE_URL` | Web build/dev | Browser-facing API origin injected into the web console. |
| `ISSUE_FLOW_SERVICE_KEY` / `ISSUE_FLOW_SERVICE_KEY_FILE` | Production | Stable encryption key for OAuth sessions and stored Agentrix secrets. Prefer `ISSUE_FLOW_SERVICE_KEY_FILE` with persistent storage. |
| `ISSUE_FLOW_SERVICE_STATE_DIR` | Optional | Directory for generated service state such as the encryption key file when `ISSUE_FLOW_SERVICE_KEY_FILE` is not set. Defaults to `.issue-flow-service`. |
| `ISSUE_FLOW_SETUP_CODE` | Production | First-run setup code. If omitted, the API generates a temporary code and logs it at startup. |
| `ISSUE_FLOW_PLUGIN_DIR` | Container/custom installs | Path to the bundled issue-flow plugin source used when installing into target repositories. The console image sets this to `/opt/issue-flow/plugin`. |
| `ISSUE_FLOW_AGENTRIX_BASE_URL` | Optional | Agentrix control-plane API used by issue-flow. Defaults to `https://agentrix.xmz.ai`. |
| `LLM_PROXY_BASE_URL` | Optional | Default model proxy URL copied into generated Agentrix Private Cloud runner commands as `AGENTRIX_BASE_URL`. Defaults to `https://api.xmz.ai`. |
| `ISSUE_FLOW_AGENTRIX_FORWARD_TOKEN` | Private Cloud runner deploy | Bearer token used by Agentrix CLI event forwarding. The receiver path is fixed at `/webhooks/agentrix/forward`, and the deploy wizard refuses to generate a runner command without this token. |
| `ISSUE_FLOW_AGENTRIX_CLI_IMAGE` | Optional | Docker image used at the end of generated runner commands. Defaults to `ghcr.io/xmz-ai/agentrix/agentrix-cli:latest`. |
| `ISSUE_FLOW_API_HOST` / `ISSUE_FLOW_API_PORT` | Optional | API listen address. Defaults to `127.0.0.1:8788`; `HOST` / `PORT` are accepted as fallbacks. |
| `ISSUE_FLOW_ENV_FILE` | Optional | Overrides the env file loaded by `console/api/src/main.ts`. Defaults to `.env.dev` in development and `.env` in production. |
| `ISSUE_FLOW_WEB_DIST_DIR` | Optional | Directory served by the API for the built web console. The console Docker image sets this automatically. |
| `ISSUE_FLOW_LOG_LEVEL` | Optional | Fastify log level; defaults to `info`. |
| `ISSUE_FLOW_DB_SCHEMA` | Optional | Optional metrics schema override. |
| `ISSUE_FLOW_STATS_DEBOUNCE_MS` | Optional | Debounce interval for async issue stats rebuilds; defaults to `2000`. |
| `NODE_ENV` | Optional | `npm run api` sets this to `production`; it controls the default env file and Prisma log verbosity. |

`npm run api` starts the compiled API from `console/api/dist/main.js` with `NODE_ENV=production`; build it first with `npm run api:build`. `console/api/src/main.ts` loads the selected env file through `dotenv.config()`, defaulting to the repository-root `.env` in production. For container or Kubernetes deployments, mount the production `.env` file into the working directory before running the API, or inject the same variables through the platform's Secret/ConfigMap mechanism. Existing platform environment variables take precedence over values in `.env`.

Open the management page, select a Git server, and click **登录 GitLab**. The browser redirects to the selected Git server through OAuth. The API service stores the GitLab access token encrypted in PostgreSQL and returns only an httpOnly issue-flow session cookie to the browser. The console lists all projects visible to the logged-in GitLab user for that server and shows install/permission status. Projects with sufficient known access show Install immediately; projects with unknown access are allowed to attempt install and GitLab API errors are handled by the backend.

Install flow:

- Step 1: user logs in through GitLab OAuth; the API validates the OAuth access token and loads all visible projects from the backend-configured GitLab server.
- Step 2: user saves their Agentrix default API key, optional runner id, default agent, `ISSUE_FLOW_AUTO_DEFAULT`, and review switch once in the console. During project install, those defaults are applied automatically and can be overridden for that repository. Agentrix base URL is service-side configuration and defaults to `https://agentrix.xmz.ai`.
- Step 3: the API service commits the issue-flow bootstrap/skill files into the target GitLab repository, then installs the project webhook.
- GitLab server URL, GitLab OAuth application, webhook secret, and Agentrix base URL are service-side configuration, not user form fields.

The service installs the GitLab project webhook with the API service URL and backend-managed webhook secret for these project events:

- Issues events
- Comments
- Merge request events
- Pipeline events
- Job events

Direct webhook handling performs `X-Gitlab-Token` validation, delivery recording, duplicate delivery suppression, GitLab event normalization, routing to `auto`, `comment`, `review`, `review-comment`, `pr-merged`, or `pipeline-failed`, and then calls the existing issue-flow dispatch/runtime code. For GitLab API calls, issue-flow resolves the repository's linked OAuth session and refreshes it when needed. Agentrix task environments continue to have GitLab provider token variables removed.

The installer creates the root `.gitlab-ci.yml` include for new projects. If `.gitlab-ci.yml` already exists, modifying it is treated as an install conflict: the installer appends the issue-flow local include to a simple top-level `include` after confirmation (an interactive prompt, `--force`, or a `--decision-file` produced by the console). Complex include structures are reported for manual review instead of being rewritten.

Set these CI variables as needed:

- `GITLAB_TOKEN` - GitLab token with issue, merge request, and label management access
- `AGENTRIX_BASE_URL` - Agentrix API URL
- `AGENTRIX_API_KEY` - Agentrix API key, as a masked variable
- `AGENTRIX_RUNNER_ID` - optional runner id
- `AGENTRIX_ISSUE_FLOW_AGENT` - optional agent name, defaults to `codex`
- `ISSUE_FLOW_AUTO_DEFAULT` - repository automation policy: `off`, `triage`, or `build` (default). Remove `automation::off` from an issue to recheck the current flow.
- `ISSUE_FLOW_REVIEW_ENABLED` - optional automatic PR/MR reviewer switch, defaults to off; set to `true` or `1` to run automatic review
- `ISSUE_FLOW_COMMENT_AUTHOR_BLACKLIST` - optional comma-separated account names whose issue/PR/MR comments are ignored by `dispatch comment` and `dispatch review-comment`; empty means no filtering (see `plugin/docs/features.md`)

GitLab label sync runs on push in `.gitlab/issue-flow.gitlab-ci.yml` and uses `GITLAB_TOKEN`, `GL_TOKEN`, `GITLAB_PRIVATE_TOKEN`, or `CI_JOB_TOKEN`. Provider tokens are only for issue-flow routing jobs; when issue-flow starts or resumes an Agentrix task, it does not forward GitLab provider token env vars into the Agentrix task environment.

Automatic GitLab failure intake through the generated CI include is currently disabled because the include has no failure-intake job. Console webhook ingestion and the low-level dispatch implementation remain unchanged.

GitLab review comment resume is handled by the `issue-flow-review-comment` job for GitLab bridge `pull_request_review_comment` events and native MR note events, independently of the automatic reviewer switch and `review::off` label. The dispatch command safely skips non-MR notes, closed MRs, and missing task markers, then acknowledges accepted triggers with an `eyes` reaction before resuming the existing Agentrix task.

## Development Install

From this repository checkout, run the installer in a target project:

```bash
/path/to/issue-flow/plugin/install.sh github --dry-run
```

When `install.sh` is executed from a checkout, it uses that checkout instead of cloning. When it is piped through `curl | bash`, it clones `ISSUE_FLOW_REPO` at `ISSUE_FLOW_REF`.

```bash
ISSUE_FLOW_REPO=https://github.com/nil4u/issue-flow.git ISSUE_FLOW_REF=main \
  curl -fsSL https://raw.githubusercontent.com/nil4u/issue-flow/main/plugin/install.sh | bash -s -- github
```
