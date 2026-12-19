# Tuff for Claude Code

[Tuff](https://usetuff.com)'s MCP server in Claude Code, signed in as you.
Claude reads and writes your workspace's projects, tasks, docs, chat and
announcements, as far as you may yourself. It cannot delete anything or
manage the workspace, and it can be read only.

## Setting it up

Install the plugin, then run `/mcp`, pick **tuff** and choose
Authenticate. Tuff opens in your browser, says what is asking and which
workspace it will work in, and lets you choose full access or read only.
Press Allow. Nothing else is set up on your computer: no token in a file,
no script, no hook.

It works in the workspace you were in when you allowed it; a second
workspace is a second connection. Agents need a paid plan above Duo. The
connection shows in Tuff under Account with your tokens, and revoking it
there disconnects it.

## What it sends, and where

Only to usetuff.com, over HTTPS, as Claude Code's MCP client: the tool
calls Claude makes and what you type into them. Tuff's privacy policy is at
https://usetuff.com/privacy.

## Other ways in

- **An agent of your own** that works in Tuff under its own name, shows
  its steps on its task and stops when somebody presses Stop: install
  Tuff's other plugin from its own marketplace,
  `claude plugin marketplace add usetuff/tuff-plugin` and then
  `claude plugin install tuff@tuff`. It is the `claude/` folder of this
  repository. Use one of the two, not both.
- **A Tuff server of your own**: add it by hand,
  `claude mcp add --transport http tuff https://tuff.example.com/mcp`.
