'use strict'
const vscode = require('vscode')
const fs = require('node:fs/promises')
const path = require('node:path')
const { review, markdown, save, html } = require('./lib')
const { bounded } = require('./lib/util')
const { repository } = require('./lib/git')
const { checkCommands } = require('./lib/checks')
const { window, workspace, commands, Uri } = vscode
const title = 'DiffReceipt'

async function rootsForReview() {
  const folders = workspace.workspaceFolders || []
  if (!folders.length) throw new Error('Open a trusted Git folder first.')
  const roots = []
  for (const f of folders) {
    const root = await repository(f.uri.fsPath)
    if (!roots.includes(root)) roots.push(root)
  }
  if (roots.length === 1) return roots
  const pick = await window.showQuickPick(
    roots.map((root) => ({ label: path.basename(root), description: root, picked: true })),
    { canPickMany: true, placeHolder: 'Choose repositories to review' },
  )
  return pick?.map((x) => x.description)
}
// Settings can come from the opened project, so a command from there is confirmed like any other.
const setting = (name) => workspace.getConfiguration('diffreceipt').get(name)
async function selectTests(roots) {
  const saved = setting('testCommands') || []
  try {
    checkCommands(saved)
  } catch (e) {
    throw new Error('The setting diffreceipt.testCommands is not valid. ' + e.message)
  }
  const show = (args) => args.map((a) => (/^[\w./:@=-]+$/.test(a) ? a : JSON.stringify(a))).join(' ')
  const items = [
    ...saved.map((args) => ({ label: show(args), description: 'From your settings', args })),
    ...['node --test', 'npm test', 'python -m pytest -q', 'cargo test'].map((s) => ({ label: s, args: s.split(' ') })),
    { label: 'Custom argument array…' },
  ]
  const choice = await window.showQuickPick(
    items,
    { placeHolder: 'Choose a test command to run in the selected Git roots' },
  )
  if (!choice) return
  let args = choice.args
  if (!args) {
    const value = await window.showInputBox({
      title: 'Test arguments (JSON)',
      value: '["node","--test"]',
      prompt: 'Do not include secrets. Commands run without a shell.',
    })
    if (!value) return
    try {
      args = JSON.parse(value)
    } catch {
      throw new Error('Use a JSON array of strings.')
    }
  }
  checkCommands([args])
  const ok = await window.showWarningMessage(
    'Run tests in ' + roots.length + ' repositories?',
    {
      modal: true,
      detail:
        JSON.stringify(args) +
        '\n' +
        roots.join('\n') +
        '\n\nTest code runs with your account permissions. Only continue if you trust this code.',
    },
    'Run tests',
  )
  return ok ? [args] : undefined
}
async function optionsFor(kind) {
  if (kind === 'patch') {
    const selected = await window.showOpenDialog({
      title: 'Choose a Git or unified diff',
      canSelectMany: false,
      filters: { Patches: ['patch', 'diff'], 'All files': ['*'] },
    })
    if (!selected?.length) return
    const file = selected[0].fsPath
    const info = await fs.stat(file)
    if (!info.isFile()) throw new Error('Select a patch file.')
    bounded(info.size)
    return { patch: await fs.readFile(file), name: path.basename(file) }
  }
  const repos = await rootsForReview()
  if (!repos?.length) return
  const opts = { repos, mode: kind === 'staged' ? 'staged' : kind === 'compare' ? 'range' : 'worktree' }
  if (kind === 'compare') {
    opts.base = await window.showInputBox({
      title: 'Compare the current HEAD to a base revision',
      value: setting('defaultBase') || 'origin/main',
      prompt: 'Branch, tag or commit. Local edits are excluded.',
    })
    if (!opts.base) return
  }
  if (kind === 'test') {
    opts.commands = await selectTests(repos)
    if (!opts.commands) return
  }
  return opts
}
async function jump(opts, pack, index) {
  if (!opts.repos || !/^(\d+)\/(\d+)$/.test(index)) return
  const [i, j] = index.split('/').map(Number)
  const f = pack.repositories[i]?.files[j]
  if (!f || f.status === 'deleted' || f.binary || /\\u[0-9a-f]{4}/i.test(f.path)) return
  const root = opts.repos[i]
  const target = await fs.realpath(path.resolve(root, f.path))
  const rel = path.relative(root, target)
  if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel))
    throw new Error('The file is outside this repository.')
  const doc = await workspace.openTextDocument(Uri.file(target))
  const n = f.signals.find((s) => s.side === 'new')?.line || f.ranges[0]?.line || 1
  const row = Math.min(doc.lineCount - 1, Math.max(0, n - 1))
  await window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.Beside,
    selection: new vscode.Range(row, 0, row, 0),
  })
}
function activate(context) {
  let panel,
    pack,
    opts,
    busy = false
  function guard(fn) {
    return async (...args) => {
      if (!workspace.isTrusted)
        return window.showErrorMessage('DiffReceipt requires a trusted workspace.')
      try {
        return await fn(...args)
      } catch (e) {
        await window.showErrorMessage('DiffReceipt · ' + e.message)
      }
    }
  }
  function current() {
    if (!pack) throw new Error('Review changes first.')
    return pack
  }
  async function exportPack() {
    const p = current()
    const selected = await window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: 'Export to a new subfolder',
    })
    if (!selected?.length) return
    const full = await save(
      p,
      path.join(selected[0].fsPath, 'diffreceipt-' + p.digest.slice(0, 8) + '-' + Date.now()),
    )
    const open = await window.showInformationMessage(
      'Saved HTML, Markdown and JSON in ' + full,
      'Open Markdown',
    )
    if (open) await window.showTextDocument(Uri.file(path.join(full, 'review.md')))
  }
  async function display(next) {
    if (!next || busy) return
    busy = true
    try {
      const result = await window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: next.commands
            ? 'DiffReceipt · Running selected tests'
            : 'DiffReceipt · Reviewing on-disk changes',
          cancellable: true,
        },
        async (_, token) => {
          const ctrl = new AbortController()
          const cancel = token.onCancellationRequested(() => ctrl.abort())
          try {
            const p = await review({ ...next, signal: ctrl.signal })
            return token.isCancellationRequested ? undefined : p
          } finally {
            cancel.dispose()
          }
        },
      )
      if (!result) return
      pack = result
      opts = next
      if (!panel) {
        panel = window.createWebviewPanel('diffreceipt.review', title, vscode.ViewColumn.Active, {
          enableScripts: true,
          localResourceRoots: [],
          retainContextWhenHidden: true,
        })
        panel.iconPath = Uri.joinPath(context.extensionUri, 'lib', 'icon.png')
        panel.onDidDispose(() => {
          panel = undefined
        })
        panel.webview.onDidReceiveMessage(
          guard(async (msg) => {
            if (msg?.type === 'export') await exportPack()
            if (msg?.type === 'open') await jump(opts, pack, msg.index)
            if (msg?.type === 'refresh') {
              const fresh = opts.patch ? await optionsFor('patch') : { ...opts, commands: undefined }
              if (fresh) await display({ ...fresh, why: opts.why })
            }
          }),
        )
      } else panel.reveal()
      panel.title = 'DiffReceipt · ' + pack.status
      panel.webview.html = html(pack, { editor: true })
      return { status: pack.status, files: pack.stats.files }
    } finally {
      busy = false
    }
  }
  context.subscriptions.push(
    commands.registerCommand(
      'diffreceipt.quick',
      guard(async () => display(await optionsFor('review'))),
    ),
  )
  for (const kind of ['review', 'staged', 'compare', 'patch', 'test']) {
    context.subscriptions.push(
      commands.registerCommand(
        'diffreceipt.' + kind,
        guard(async () => {
          const next = await optionsFor(kind)
          if (!next) return
          const why = await window.showInputBox({
            title: 'Why was this change made?',
            prompt: 'Optional. Press Enter to skip. Only saved changes are reviewed.',
            placeHolder: 'Example: Restrict refunds to the buyer',
          })
          if (why === undefined) return
          return display({ ...next, why })
        }),
      ),
    )
  }
  context.subscriptions.push(
    commands.registerCommand('diffreceipt.export', guard(exportPack)),
    commands.registerCommand(
      'diffreceipt.copy',
      guard(async () => {
        await vscode.env.clipboard.writeText(markdown(current()))
        window.showInformationMessage('DiffReceipt summary copied.')
      }),
    ),
    { dispose: () => panel?.dispose() },
  )
}
module.exports = { activate }
