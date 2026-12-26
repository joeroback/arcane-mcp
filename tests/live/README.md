# Live tests

These run every tool against a real Arcane (with Docker) and a Gitea server. CI runs them on
every push and pull request (`.github/workflows/ci.yml`). To run them on a machine with Docker:

```sh
export ARCANE_PROJECTS_DIRECTORY=/tmp/arcane-mcp-live/projects
export ARCANE_ENCRYPTION_KEY=$(openssl rand -hex 16)
export ARCANE_API_KEY=arc_$(openssl rand -hex 32)
export GITEA_USER=ci GITEA_PASSWORD=$(openssl rand -hex 12)
mkdir -p "$ARCANE_PROJECTS_DIRECTORY" && chmod 777 "$ARCANE_PROJECTS_DIRECTORY"

docker compose -f tests/live/compose.yaml up -d --wait
docker compose -f tests/live/compose.yaml exec -T -u git gitea \
  gitea admin user create --username "$GITEA_USER" --password "$GITEA_PASSWORD" --email ci@example.invalid --admin --must-change-password=false

ARCANE_URL=http://127.0.0.1:3552 GITEA_URL=http://127.0.0.1:3000 npm run test:live

docker compose -f tests/live/compose.yaml down -v
```

Everything they create is named `mcp-live-...`. They prune unused images, volumes and networks
on the Docker host, so do not point them at a host you care about.
