'use strict'
const vscode = require('vscode')
const assert = require('node:assert/strict')
exports.run = async function () {
  const ext = vscode.extensions.getExtension('uniqueoss.diffreceipt')
  assert.ok(ext, 'Missing extension')
  await ext.activate()
  const registered = await vscode.commands.getCommands(true)
  for (const c of ext.packageJSON.contributes.commands)
    assert.ok(registered.includes(c.command), c.command)
  const result = await vscode.commands.executeCommand('diffreceipt.quick')
  assert.equal(result?.files, 1)
  assert.equal(result?.status, 'unverified')
  // Tab events may arrive after the command promise resolves.
  const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  const visible = () =>
    tabs().some((t) => t.label.includes('DiffReceipt') && t.input instanceof vscode.TabInputWebview)
  const deadline = Date.now() + 12000
  while (!visible() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 80))
  assert.ok(
    visible(),
    'Missing review webview. Tabs: ' +
      tabs()
        .map((t) => t.label)
        .join(', '),
  )
  console.log('Editor smoke test passed. All commands registered and the review panel opened.')
}
