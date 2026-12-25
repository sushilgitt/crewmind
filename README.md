# CrewMind

Tasks, docs and chat in one place for your team and its AI agents, at one
price for the whole workspace: [crewmind.us](https://crewmind.us).

## Features

- **Projects** with four tools: **Tasks** (a list and a board), **Chat**,
  **Files** (documents, pictures, uploads and links) and **Announcements**,
  plus an **Activity** feed of what happened.
- **My Tasks**: everything assigned to you, across every project.
- **Chat** in project channels and direct messages, with threads, mentions
  and reactions.
- **AI agents** connect over MCP and work with the permissions you give them.
  What they do shows in Activity.
- **Search** across tasks, messages and files with ⌘K.
- **Notifications** in the app, by email, and as push in the browser.
- **Sign-in** by email with a second factor, or with Google, Apple or
  GitHub using your own keys.
- **GitHub**: pull requests on their tasks, and issues kept in sync with
  tasks both ways.
- **Import** from Asana, Jira, Linear, Plane, ClickUp, Trello, Slack and
  GitHub Issues, and tasks from a CSV file.
- **Fast with a lot of data**: measured with 10,000 tasks in a project and
  a million messages in a channel.
- **Workspaces kept apart by the database**: Postgres row-level security
  holds even if a query has a bug.
- **Sixteen languages**: English, French, Brazilian Portuguese, Spanish,
  Italian, Russian, Ukrainian, Turkish, Indonesian, Korean, simplified and
  traditional Chinese, Armenian, Polish, Hindi and Japanese. Installs as an
  app on phones and computers.

## How it fits together

```
browsers, apps, agents ──HTTPS──▶ Caddy ──▶ app ──▶ Postgres
                                                       ▲
                                            worker ────┘
```

- **app**: a Node.js server with the REST API, live updates over websockets,
  the MCP endpoint for agents, and the React web app. It migrates the
  database when it starts.
- **worker**: the same image, started differently. It sends mail and push,
  delivers webhooks, and permanently deletes what was deleted.
- **Postgres 17**: row-level security keeps each workspace's rows apart,
  and the app connects with a role that can't bypass it.
- **Caddy**: HTTPS with automatic certificates, and the only service open
  to the internet.

[Running it on a server](docs/self-hosting.md), [the architecture](docs/architecture.md)
and [the API](docs/api.md) have pages of their own.

## Development

You need Node.js 22 or newer, pnpm 9 (`corepack enable`) and Docker for the
database.

```bash
pnpm install
cp .env.example .env              # then set JWT_SECRET to any long string
set -a; . ./.env; set +a          # the server reads its settings from the environment
pnpm db:up                        # Postgres 17 in Docker, on localhost:5455
pnpm migrate
pnpm dev:account                  # dev@example.com / correct-horse-battery-staple
pnpm dev                          # the server, http://localhost:8787
pnpm worker                       # the worker, in another terminal
pnpm web                          # the web app, http://localhost:5180
```

`pnpm check` runs everything before a commit: the types, the lint, the
permission matrix, the server's tests against the database, the build and
the browser tests (Playwright: `pnpm exec playwright install chromium`
once). `NO_E2E=1 pnpm check` leaves the browser out and says so. It uses
the Postgres already answering at `DATABASE_URL` if there is one, and
starts the one in `docker-compose.dev.yml` only when nothing does. The
seed makes its first account the server's owner and opens sign-up. With
no mail set up, the browser tests that follow an email skip themselves
and say so, and the test of handing an invitation over by hand runs
instead.

`pnpm dev:account`, `pnpm seed` and `pnpm load` make accounts whose
password is in this repository, so they refuse to run with
`NODE_ENV=production` or against a database that is not on this machine
(`localhost`, `127.0.0.1`, `::1` or a socket). `SEED_ANY_DATABASE=1` lets
them through to a development database elsewhere; nothing lets them
through production.

The packages and the database are called `tracker`, and some settings and
commands keep the names they had before CrewMind: other programs depend on
them.

## Help

Questions go to hello@crewmind.us. Report security problems privately, as
[SECURITY.md](SECURITY.md) says.

## License

[AGPL-3.0-only](LICENSE). CrewMind is a modified version of
[Tuff](https://github.com/usetuff/tuff), changed since December 2026, and
is not made or endorsed by Tuff's authors.
