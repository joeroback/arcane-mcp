# arcane-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Arcane](https://github.com/getarcaneapp/arcane)
Docker manager. It lets Claude (or any MCP client) manage Arcane through its REST API:
git repositories, git syncs (GitOps), compose projects, containers, images, volumes and networks.

Built against Arcane v3.5.0. Licensed under Apache-2.0. Not affiliated with the Arcane project.

## Setup

You need Node.js 20 or later, the address of your Arcane instance, and an Arcane API key
(create one in Arcane's web UI).

### Claude Code

```sh
claude mcp add --transport stdio arcane \
  --env ARCANE_URL=http://your-arcane-host:3552 \
  --env ARCANE_API_KEY=your-api-key \
  -- npx -y @joeroback/arcane-mcp
```

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings > Developer > Edit Config):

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

Until the package is published to npm, replace `@joeroback/arcane-mcp` with
`github:joeroback/arcane-mcp#v0.2.0` (a release tag; `#trunk` is the latest commit), or run it from a checkout:
`npm install`, then use `"command": "node", "args": ["/path/to/arcane-mcp/dist/index.js"]`.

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

Env file content (`envContent` and `preDeployEnv` of git syncs, the `.env` of projects) is
returned with the values of variables named like a credential (`KEY`, `TOKEN`, `SECRET`,
`PASS`, `COOKIE`, `CREDENTIAL`) shown as `********`. `git_sync_get`, `project_get` and
`arcane_api_request` take `show_env_values: true` to return the real content, and a masked
value is refused when it is sent back in an update.

Tokens and SSH keys for git repositories and credentials are passed as tool arguments and
sent to Arcane; Arcane does not return them afterwards.

### Example: deploy a stack from git

Ask Claude something like: *"Add the repository https://github.com/me/homelab.git to Arcane and
create a git sync that deploys `stacks/web/compose.yaml` from `main` every 15 minutes."*
It will call `git_repository_create`, then `git_sync_create`, and `git_sync_run` to deploy.

## Development

```sh
npm install     # also builds dist/
npm test        # builds, then runs the tests against a stand-in Arcane
```

`spec/arcane-openapi-v3.5.0.json` is Arcane's OpenAPI document (BSD-3-Clause, see `NOTICE`).
`npm run build` generates `spec/operations.json` from it, the index `arcane_api_search` uses.
To add a tool, add an entry to the matching file in `src/tools/`.

Releases are git tags: bump the version with `npm version minor` (or `patch`), which commits
and tags `vX.Y.Z`, then `git push --follow-tags`.
