# Git deployments lab

A local, on-demand run of Git Deployments from the browser: connect GitHub, import a repository, watch it build, open the running app, push a commit, roll back, delete.

It never runs in CI. Nothing in it touches a chain, a real GitHub account or a deployed Console.

## What runs

| Piece | What it is |
| --- | --- |
| Console API | The real API, served from `apps/api/test/functional/git-deployments-lab.spec.ts` with a scratch database, job workers and the `git_deployments` flag on |
| GitHub | A stand-in (`apps/api/test/services/fake-github.ts`) with real Git repositories, install and authorize screens and signed push webhooks |
| Builds and apps | The Docker runtime (`GIT_DEPLOYMENTS_RUNTIME=docker`): each build is a container running Cloud Native Buildpacks, each App is a container on a local port |
| Images | A local `registry:2` |
| deploy-web | `next dev`, pointed at the lab API, with a session cookie the suite mints for the lab user |

Production uses the Akash runtime instead of the Docker one. The lab does not exercise it.

## Run it

You need Docker, and the API test database from `npm run test:ci-setup` in `apps/api`.

1. Start the registry:

   ```bash
   docker run -d --name git-deployments-lab-registry -p 5055:5000 registry:2
   ```

2. Start the API (terminal 1, stays in the foreground):

   ```bash
   cd apps/api
   GIT_DEPLOYMENTS_LAB=true npx vitest run --project=functional test/functional/git-deployments-lab.spec.ts
   ```

   It writes `/tmp/git-deployments-lab/state.json` when it is ready.

3. Start deploy-web (terminal 2):

   ```bash
   cd apps/deploy-web
   cp .env.local.sample .env.local   # only if you have no .env.local yet
   sh tests/ui/git-deployments-lab/start-web.sh
   ```

4. Run the suite (terminal 3):

   ```bash
   cd apps/deploy-web
   npm run test:e2e:git-deployments-lab
   ```

   Add `-- --headed` to watch it, or `-- --ui` to step through it. The first build pulls `heroku/builder:24`, which takes a few minutes once.

Screenshots of every step land in `apps/deploy-web/test-results/git-deployments-lab/`.

## Stop it

```bash
touch /tmp/git-deployments-lab/stop      # ends the API
docker rm -f git-deployments-lab-registry
docker ps -a --filter name=console-app- --filter name=console-build- -q | xargs -r docker rm -f
```

Stop `next dev` with Ctrl+C.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `GIT_DEPLOYMENTS_LAB_DIR` | `/tmp/git-deployments-lab` | Where the state and stop files live |
| `GIT_DEPLOYMENTS_LAB_API_PORT` | `3987` | API port. The push control endpoint uses this port plus 2 |
| `GIT_DEPLOYMENTS_LAB_GITHUB_PORT` | `3988` | Stand-in GitHub port |
| `GIT_DEPLOYMENTS_LAB_WEB_URL` | `http://localhost:3107` | Where deploy-web is served |
| `GIT_DEPLOYMENTS_REGISTRY_HOST` | `localhost:5055` | The local registry |
| `GIT_DEPLOYMENTS_LAB_SHOTS` | `test-results/git-deployments-lab` | Screenshot folder |
| `GIT_DEPLOYMENTS_LAB_SESSION_SECRET` | a fixed throwaway value | Signs the lab session cookie. Set the same value for `start-web.sh` and the suite |
