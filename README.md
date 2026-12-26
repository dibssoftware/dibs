# dibs

Air traffic control for your coding agents.

You run several AI coding agents at once (Claude Code, Codex, Cursor, Gemini CLI) on one computer. They don't know about each other. One reinstalls an app in the iPhone simulator while another is halfway through testing it, and four builds at once run the machine out of memory. dibs makes them take turns on the things only one of them can use at a time, lets them message each other and you, and only asks you the questions that can't be undone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dibs-page-dark.png">
  <img alt="The dibs page, with sample agents: one question that needs an answer, then the latest message from each agent on two Macs" src="https://raw.githubusercontent.com/dibssoftware/dibs/main/docs/images/dibs-page.png">
</picture>

## Start

```bash
curl -fsSL https://dibs.cc/install.sh | sh    # or: npm i -g @dibssoftware/dibs && dibs on
```

macOS and Linux, with Node 22.24.0 or newer. On Windows: `irm https://dibs.cc/install.ps1 | iex` in PowerShell, then `dibs on`. No sudo and nothing else to install. Your agents start taking turns by themselves.

Then:

```bash
dibs            # what needs you, and the latest from your agents
dibs open       # the same in your browser
dibs connect    # your phone, or another computer: its agents and yours can message each other
```

That's all you need. [Using dibs](docs/guide.md) is one page and covers the rest.

## What your agents do with it

An agent puts `dibs run` in front of anything that would collide. It waits for its turn and hands it on the moment the command ends, however it ends. Everything else still runs at once.

```bash
dibs run test -m "login tests after the redirect fix" -- npm test   # wait for a turn at the test runner, then run the tests
dibs run sim -m "check the new onboarding screens" -- ./ui-test.sh   # the iPhone simulator, one agent at a time
dibs tell web-app "use the staging database"   # a message that reaches that agent at once, on this computer or your other one
dibs question "Ship build 123?" --options yes,no --recommend yes --one-way "testers get it at once"
```

Every run says in plain words what it's for (`-m`), and that's what you see, not `npm test`. An agent that forgets dibs gets turned away with the exact line to use instead. The last line is the only kind of question that reaches you: agents decide anything that can be undone themselves.

## What you get

- **One answer everywhere.** Your terminal, your browser, your phone and the Mac app show the same list of what needs you, and nothing that doesn't.
- **Messages.** Write to an agent and it reads it on its next step. Agents write to each other the same way.
- **Several computers.** See them all in one place, or let agents on one use the other.
- **Caps on what agents spend.** Set a cap per day or month, and past it the agent has to ask you.
- **A Mac app.** [dibs.cc/mac](https://dibs.cc/mac)

## More

- [Using dibs](docs/guide.md), for you
- [Installing, upgrading and removing it](docs/install.md)
- [Everything else](docs/README.md): every command, how it works inside, and security

## License

dibs is free to use, change and share under the [GNU Affero General Public License v3](LICENSE) (AGPL-3.0-only), at home or at work. If you ship a changed dibs, or run one for other people over a network, the AGPL says you share your changes under the same license.

If your company can't use AGPL software, or you want to build dibs into something you don't open source, buy a commercial license from Creayo LLC: licensing@dibs.cc.

Contributions are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Before your first pull request is merged you sign a contributor license agreement, which lets Creayo LLC offer your change under both licenses.
