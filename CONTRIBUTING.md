# Contributing to DiffReceipt

Bug reports, fixes and ideas are welcome. Comment on an issue before you start, so nobody else does the same work.

## Set up

You need Git and Node.js 20 or newer. The tool has no runtime packages, so there is nothing to install.

```sh
git clone https://github.com/uniqueopensource/DiffReceipt.git
cd DiffReceipt
npm test
npm run demo
```

`npm run demo` makes a small example project, reviews it and prints the path of the report. To review your own change, run `node bin/diffreceipt.js`.

| Folder | What is in it |
| --- | --- |
| `lib/analyze.js` | Reads a patch and decides which risk signals a file gets |
| `lib/checks.js` | Runs test commands and reads their summaries |
| `lib/git.js` | Asks Git for the changes and makes the snapshot |
| `lib/render.js`, `lib/report.*` | The Markdown and HTML reports |
| `bin/` | The command line, the GitHub Action and the MCP server |
| `extension/` | The editor extension |

## Test

`npm test` runs the tests for the command line, the Action and the MCP server. Run it before every pull request.

If you changed the report or the extension, run these too. They need Node.js 24.5 or newer.

```sh
npm ci --prefix tools --ignore-scripts
node scripts/ui-test.js
npm run build:extension
npm run test:editor
```

`npm run test:editor` downloads VS Code and opens it for a moment. On Linux without a screen, use `xvfb-run -a npm run test:editor`.

## Rules that keep the tool safe

- No runtime packages.
- Reports never contain source lines, test logs or secrets. A new signal gets a test that shows it.
- If the tool cannot tell a result for sure, it says **unverified**. It never guesses a pass.
- Everything in a reviewed project is untrusted. It must not run a command, or change how a report looks.
- In tests, use fake secrets only.

## Open a pull request

1. Keep it to one change.
2. Add a test that fails without your change.
3. Say what you changed and how you tested it. Add `Closes #123` if there is an issue.
4. Update the README if people use the tool in a new way.

The checks run on Linux, Windows and macOS.

## Security

Please do not put a real secret, or private code, in an issue. A small made-up patch that shows the same problem is enough.
