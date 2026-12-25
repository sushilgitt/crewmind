# Security

## Reporting a vulnerability

Please report a vulnerability privately, not in a public issue:
write to hello@crewmind.us.

Tell us what you found, how to reproduce it, and what someone could do with it.
You'll hear back within a week, and we'll keep you posted until it's fixed. If
you'd like credit in the advisory, say how you'd like to be named.

## Supported versions

Only the version running at [crewmind.us](https://crewmind.us), the latest on
`main`, gets fixes.

## In scope

The code in this repository: the server, the web app, the Docker image and the
compose setup. Problems that come from how a particular server is run — an
open database port, a weak password in `.env`, a proxy that passes a forged
`X-Forwarded-For` — are worth telling the person who runs it; [`docs/self-hosting.md`](docs/self-hosting.md)
says how to avoid them.
