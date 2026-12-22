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
  assert.ok(
    vscode.window.tabGroups.all.some((group) => group.tabs.some((t) => t.label.includes('DiffReceipt'))),
  )
  console.log('Editor smoke test passed. All commands registered and the review panel opened.')
}
