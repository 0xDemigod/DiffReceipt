# DiffReceipt

**Stop reviewing your agent’s code blind.**

Open a trusted Git repository and select the checklist in Source Control. DiffReceipt puts the files that deserve attention first. Expand a file to see the reason, the changed lines and a question to check before merging.

## A review in three steps

1. Run **DiffReceipt: Review Changes** from the Command Palette. Add a short reason or press Enter to leave it blank. Use **Quick Review** to skip this prompt.
2. Choose **Run Tests and Review** to run a test command you trust. Confirm the exact arguments and repositories before anything runs.
3. Filter by priority, open files alongside the report, and mark reviewed items. Choose **Export pack** to save standalone HTML, Markdown and JSON, or **Copy PR Summary** for a pull request.

For staged changes, use **Review Staged Changes**. **Compare with Branch or Commit** compares the current commit to the common ancestor with a base such as `origin/main`. **Review Patch File** reads a unified diff without executing it.

## What the labels mean

- **Tests passed** means the selected commands exited successfully, reported passing tests and left the reviewed snapshot unchanged. It does not measure coverage.
- **Unverified** means evidence is missing, skipped, stale or incomplete. Refreshing makes a new review without running tests.
- **Check failed** means a command failed, timed out or could not start.

DiffReceipt uses Git on disk. Save edits first. It includes untracked files unless Git ignores them. It does not send the diff to a hosted service. Reports include paths, declaration names, intent, command labels and commit metadata. Review them before sharing. Treat Git repositories and any tests you run as trusted code.

## Settings

| Setting | What it does |
| --- | --- |
| `diffreceipt.defaultBase` | The base that **Compare with Branch or Commit** suggests. The default is `origin/main`. |
| `diffreceipt.testCommands` | Test commands that **Run Tests and Review** offers first, each as a list of arguments. |

```json
"diffreceipt.defaultBase": "origin/develop",
"diffreceipt.testCommands": [["npm", "run", "test:unit"], ["go", "test", "./...", "-v"]]
```

A saved command never runs by itself. You choose it and confirm the exact arguments and folders each time.

## Requirements and help

Requires Git and a trusted workspace with an existing commit. Test tools must be on the extension host's PATH. Works with local Git changes from any coding assistant. Review up to 20 roots, 2,000 files and 16 MiB per pack.

[Source and CLI](https://github.com/uniqueopensource/DiffReceipt) · [Report an issue](https://github.com/uniqueopensource/DiffReceipt/issues) · [UniqueOSS](https://uniqueoss.com)
