# arcane-mcp

[![CI](https://github.com/joeroback/arcane-mcp/actions/workflows/ci.yml/badge.svg?branch=trunk)](https://github.com/joeroback/arcane-mcp/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40joeroback%2Farcane-mcp)](https://www.npmjs.com/package/@joeroback/arcane-mcp)

An [MCP](https://modelcontextprotocol.io) server for the [Arcane](https://github.com/getarcaneapp/arcane)
Docker manager. It lets Claude (or any MCP client) manage Arcane through its REST API:
git repositories, git syncs (GitOps), compose projects, containers, images, volumes and networks.

Built against Arcane v3.6.0. Licensed under Apache-2.0. Not affiliated with the Arcane project.

This project is coded entirely with [Claude](https://claude.com/claude-code).

## Setup

You need Node.js 20.3 or later with `npx`, the address of your Arcane instance, and an Arcane
API key (create one in Arcane's web UI).

There are two ways to install it. Both are started by `npx` from the MCP client's config;
only the package argument differs.

| | Package argument | Use it when |
|---|---|---|
| npm | `@joeroback/arcane-mcp` | You want the latest published release. Fast to start. |
| GitHub | `github:joeroback/arcane-mcp#v1.0.2` | You want a specific tag, or `#trunk` for the latest commit before it is released. |

### Install from npm

**Claude Desktop:** open `claude_desktop_config.json` (Settings > Developer > Edit Config; on
macOS it is `~/Library/Application Support/Claude/claude_desktop_config.json`), add the
`arcane` entry, then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "arcane": {
      "command": "npx",
      "args": ["-y", "@joeroback/arcane-mcp"],
      "env": {
        "ARCANE_URL": "http://your-arcane-host:3552",
        "ARCANE_API_KEY": "your-api-key"
      }
    }
  }
}
```

**Claude Code:**

```sh
claude mcp add --transport stdio arcane \
  --env ARCANE_URL=http://your-arcane-host:3552 \
  --env ARCANE_API_KEY=your-api-key \
  -- npx -y @joeroback/arcane-mcp
```

To stay on one version, write it out: `@joeroback/arcane-mcp@1.0.2`.

### Install from GitHub

The same config with the GitHub URL as the package argument. `npx` clones the repository at
that tag and builds it.

**Claude Desktop:**

```json
{
  "mcpServers": {
    "arcane": {
      "command": "npx",
      "args": ["-y", "github:joeroback/arcane-mcp#v1.0.2"],
      "env": {
        "ARCANE_URL": "http://your-arcane-host:3552",
        "ARCANE_API_KEY": "your-api-key"
      }
    }
  }
}
```

**Claude Code:**

```sh
claude mcp add --transport stdio arcane \
  --env ARCANE_URL=http://your-arcane-host:3552 \
  --env ARCANE_API_KEY=your-api-key \
  -- npx -y "github:joeroback/arcane-mcp#v1.0.2"
```

Notes for the GitHub method:

- The first start clones and builds, which takes a while. Run
  `npx -y "github:joeroback/arcane-mcp#v1.0.2" --version` once in a terminal first, so the
  client finds it already cached.
- To move to a newer release, change the tag. With `#trunk`, `npx` keeps its cached copy:
  clear it with `npx clear-npx-cache` to pick up new commits.

### Troubleshooting

- If the client reports that `npx` was not found, put the full path printed by `which npx`
  in `"command"`.
- `npx -y @joeroback/arcane-mcp --help` prints the configuration variables.
- From a checkout instead: `npm install`, then `"command": "node"` with
  `"args": ["/path/to/arcane-mcp/dist/index.js"]`.

## Configuration

| Variable | Meaning | Default |
|---|---|---|
| `ARCANE_URL` | Address of Arcane, with or without `/api` | required |
| `ARCANE_API_KEY` | Arcane API key, sent as the `X-API-Key` header | required |
| `ARCANE_ENVIRONMENT_ID` | Environment used when a tool call names none | `0` (the local environment) |
| `ARCANE_READ_ONLY` | `true` offers only the tools that read | `false` |
| `ARCANE_MAX_RESPONSE_BYTES` | Largest ordinary answer of Arcane that is read; logs and progress streams are not limited by it | `10485760` (10 MiB) |

## Tools

| Area | Tools |
|---|---|
| Git repositories | `git_repository_list`, `_get`, `_create`, `_update`, `_delete`, `_test`, `_branches`, `_files` |
| Git credentials | `git_credential_list`, `_create`, `_update`, `_delete`, `_public_key` |
| Git syncs | `git_sync_list`, `_get`, `_create`, `_update`, `_delete`, `_run`, `_status`, `_files`, `_import`, `_backup_preview`, `_backup_history`, `_backup_resolve` |
| Environments | `environment_list`, `environment_get`, `arcane_version` |
| Projects (compose stacks) | `project_list`, `_get`, `_create`, `_update`, `_deploy`, `_action`, `_delete` |
| Containers | `container_list`, `_get`, `_logs`, `_action`, `_delete` |
| Images | `image_list`, `_get`, `_pull`, `_delete`, `_prune` |
| Volumes | `volume_list`, `_get`, `_create`, `_delete`, `_prune` |
| Networks | `network_list`, `_get`, `_create`, `_delete`, `_prune` |
| Everything else | `arcane_api_search` finds any endpoint in Arcane's OpenAPI document; `arcane_api_request` calls it |

Each tool is a thin call to one Arcane endpoint and returns Arcane's JSON answer. Tools that
only read are marked read-only. Tools that can remove or interrupt something are marked
destructive, so the client can ask before running them: besides those that delete, these are
`container_action`, `project_action`, `project_deploy` and `arcane_api_request`. The server
itself adds no confirmation step.

`container_logs`, `project_deploy` and `image_pull` return the end of long output, up to about
100,000 characters, and say how much was left out. A deployment or pull that Arcane reports as
failed is a tool error. When the client cancels a call, the request to Arcane is ended too;
Arcane still finishes a deployment or pull it has already started.

Redirects are not followed, so that the API key is only sent to `ARCANE_URL`. If Arcane is
behind a proxy that redirects, for example from http to https, set the final address.

List tools return a short row per item by default; pass `verbose: true` for Arcane's full rows.

Credentials are masked in what the tools return, by the name of the variable only:

- A value is shown as `********` when its name says it is a credential. Names are read in
  segments: one ending in `KEY`, `TOKEN`, `COOKIE`, `PASS` or `PWD`, a `DSN` segment, a name
  ending in `AUTH`, or anything containing `SECRET`, `CREDENTIAL`, `WEBHOOK` or `PASSW`. So
  `API_KEY`, `PGPASSWORD`, `BASIC_AUTH` and `x.basicauth.password` are masked, while `AUTHOR`,
  `BYPASS`, `SSH_AUTH_SOCK`, `GF_AUTH_ANONYMOUS_ENABLED`, `PWD` and `OLDPWD` are not.
- A switch (`true`, `false`, `yes`, `no`, `on`, `off`) is always shown.
- The password inside a URL is masked wherever it stands: `postgres://user:********@host/db`.
  The user or the password may hold an `@`: `smtp://me@example.com:********@host`.
- A value that only refers to a variable (`${DB_PASS}`, `${DB_PASS:?message}`) is left as it
  is; of `${DB_PASS:-default}` the default is masked.

This covers env file content (`envContent`, `preDeployEnv`, a project's `.env`), container
environments (`env`, `environment`), labels, command lines (`cmd`, `entrypoint`, `command`,
a healthcheck `test`: the word after a flag such as `--token`), compose file content
(`- NAME=value` and `name: value` entries) and `container_logs` (`NAME=value` pairs,
`"name":"value"` in JSON, `--flag value`, an `Authorization` value). Messages (fields ending in
`error`, `message`, `reason` or `detail`) and Arcane's errors are masked like logs; errors are
masked even with `show_env_values`. In every other field only URL passwords are. `git_sync_get`, `project_get`,
`container_get`, `container_logs` and `arcane_api_request` take `show_env_values: true` to
return everything as it is. Any change whose arguments contain `********` (exactly eight
asterisks) is refused, so that a masked value cannot overwrite the real one.

It is a filter by name, not a guarantee. A word that merely ends like a credential name
(`MONKEY`, `TURKEY`) is masked too. Known limits: a secret under an ordinary name
(`DATABASE=...`, `ADMIN=...`), a positional command argument, a compose value written over
several lines or as a YAML list of words, a plain `password: value` in a log line, and
anything a workload prints in a form of its own are returned as they are.

Tokens and SSH keys for git repositories and credentials are passed as tool arguments and
sent to Arcane; Arcane does not return them afterwards.

### Example: deploy a stack from git

Ask Claude something like: *"Add the repository https://github.com/me/homelab.git to Arcane and
create a git sync that deploys `stacks/web/compose.yaml` from `main` every 15 minutes."*
It will call `git_repository_create`, then `git_sync_create`. Arcane runs a new sync once
right away, which creates the project; with the default redeploy policy the project is not
started until `project_deploy`, or until the sync is created with `redeploy_policy: always`.

## Development

```sh
npm install        # also builds dist/
npm run typecheck  # checks the types of the source and the tests
npm test           # builds, then runs the quick tests against a stand-in Arcane
npm run test:live  # every tool against a real Arcane and Gitea; see tests/live/README.md
```

For development and tests, use Node.js 22.12+ on the 22.x line, 24.x, or 26+.

`spec/arcane-openapi-v3.6.0.json` is Arcane's OpenAPI document (BSD-3-Clause, see `NOTICE`).
`npm run build` generates `spec/operations.json` from it, the index `arcane_api_search` uses.
To add a tool, add an entry to the matching file in `src/tools/` and call it in
`tests/live/live.test.ts`: the live suite fails when a tool is never called.

### CI

Every push to `trunk` and every pull request runs two jobs (`.github/workflows/ci.yml`):

- the type check and the quick tests against a stand-in Arcane;
- the live tests: Arcane v3.6.0 with Docker and a Gitea server are started in the job, and
  every tool is called against them (deploy and backup git syncs, projects, containers,
  images, volumes, networks).

### Releasing

Pushing a tag `vX.Y.Z` runs both jobs again and then publishes that version to npm
(`.github/workflows/release.yml`), through npm trusted publishing: no token is stored.
After the publish it creates a GitHub release for the tag with generated notes.

1. Update the version in the install examples above.
2. `npm version patch` (or `minor`, `major`): bumps `package.json`, commits and tags `vX.Y.Z`.
3. `git push --follow-tags`

One-time setup on npmjs.com: package Settings > Trusted Publisher > GitHub Actions, with
organization or user `joeroback`, repository `arcane-mcp` and workflow filename `release.yml`.
