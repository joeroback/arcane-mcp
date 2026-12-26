# arcane-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Arcane](https://github.com/getarcaneapp/arcane)
Docker manager. It lets Claude (or any MCP client) manage Arcane through its REST API:
git repositories, git syncs (GitOps), compose projects, containers, images, volumes and networks.

Built against Arcane v3.5.0. Licensed under Apache-2.0. Not affiliated with the Arcane project.

## Setup

You need Node.js 20 or later with `npx`, the address of your Arcane instance, and an Arcane
API key (create one in Arcane's web UI).

The package is not on npm yet, so `npx` installs it straight from GitHub. The part after `#`
is a release tag; use `#trunk` for the latest commit.

### Claude Desktop

Open `claude_desktop_config.json` (Settings > Developer > Edit Config; on macOS it is
`~/Library/Application Support/Claude/claude_desktop_config.json`) and add the `arcane` entry:

```json
{
  "mcpServers": {
    "arcane": {
      "command": "npx",
      "args": ["-y", "github:joeroback/arcane-mcp#v0.3.3"],
      "env": {
        "ARCANE_URL": "http://your-arcane-host:3552",
        "ARCANE_API_KEY": "your-api-key"
      }
    }
  }
}
```

Then quit and reopen Claude Desktop.

### Claude Code

```sh
claude mcp add --transport stdio arcane \
  --env ARCANE_URL=http://your-arcane-host:3552 \
  --env ARCANE_API_KEY=your-api-key \
  -- npx -y "github:joeroback/arcane-mcp#v0.3.3"
```

### Notes on installing from GitHub

- The first start clones and builds the server, which takes a while. Run
  `npx -y "github:joeroback/arcane-mcp#v0.3.3" --version` once in a terminal first, so the
  client finds it already cached.
- To move to a newer release, change the tag in the config. If you use `#trunk`, `npx` keeps
  its cached copy: clear it with `npx clear-npx-cache` to pick up new commits.
- If the client reports that `npx` was not found, put the full path printed by `which npx`
  in `"command"`.
- From a checkout instead: `npm install`, then `"command": "node"` with
  `"args": ["/path/to/arcane-mcp/dist/index.js"]`.

Once the package is published to npm, `github:joeroback/arcane-mcp#v0.3.3` can be replaced by
`@joeroback/arcane-mcp`.

## Configuration

| Variable | Meaning | Default |
|---|---|---|
| `ARCANE_URL` | Address of Arcane, with or without `/api` | required |
| `ARCANE_API_KEY` | Arcane API key, sent as the `X-API-Key` header | required |
| `ARCANE_ENVIRONMENT_ID` | Environment used when a tool call names none | `0` (the local environment) |
| `ARCANE_READ_ONLY` | `true` offers only the tools that read | `false` |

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
only read are marked read-only and tools that delete are marked destructive, so the client
can ask before running them. The server itself adds no confirmation step.

List tools return a short row per item by default; pass `verbose: true` for Arcane's full rows.

Credentials are masked in what the tools return, by the name of the variable only:

- A value is shown as `********` when its name says it is a credential. Names are read in
  segments: one ending in `KEY`, `TOKEN`, `COOKIE`, `PASS` or `PWD`, a `DSN` segment, a name
  ending in `AUTH`, or anything containing `SECRET`, `CREDENTIAL`, `WEBHOOK` or `PASSW`. So
  `API_KEY`, `PGPASSWORD`, `BASIC_AUTH` and `x.basicauth.password` are masked, while `AUTHOR`,
  `BYPASS`, `SSH_AUTH_SOCK`, `GF_AUTH_ANONYMOUS_ENABLED`, `PWD` and `OLDPWD` are not.
- A switch (`true`, `false`, `yes`, `no`, `on`, `off`) is always shown.
- The password inside a URL is masked wherever it stands: `postgres://user:********@host/db`.
- A value that only refers to a variable (`${DB_PASS}`, `${DB_PASS:?message}`) is left as it
  is; of `${DB_PASS:-default}` the default is masked.

This covers env file content (`envContent`, `preDeployEnv`, a project's `.env`), container
environments (`env`, `environment`), labels, command lines (`cmd`, `entrypoint`, `command`,
a healthcheck `test`: the word after a flag such as `--token`), compose file content
(`- NAME=value` and `name: value` entries) and `container_logs` (`NAME=value` pairs,
`"name":"value"` in JSON, `--flag value`, an `Authorization` value). `git_sync_get`, `project_get`,
`container_get`, `container_logs` and `arcane_api_request` take `show_env_values: true` to
return everything as it is, and an update that contains a masked value is refused.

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
npm install     # also builds dist/
npm test        # builds, then runs the tests against a stand-in Arcane
```

`spec/arcane-openapi-v3.5.0.json` is Arcane's OpenAPI document (BSD-3-Clause, see `NOTICE`).
`npm run build` generates `spec/operations.json` from it, the index `arcane_api_search` uses.
To add a tool, add an entry to the matching file in `src/tools/`.

Releases are git tags: update the tag in the Setup section, bump the version with
`npm version minor` (or `patch`), which commits and tags `vX.Y.Z`, then `git push --follow-tags`.
