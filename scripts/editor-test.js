'use strict'
const path = require('node:path')
const { fixture } = require('../test/support')
const { runTests } = require('../tools/node_modules/@vscode/test-electron')
async function main() {
  let cleanup
  const r = fixture({
    after(fn) {
      cleanup = fn
    },
  })
  try {
    r.change()
    await runTests({
      extensionDevelopmentPath: process.env.DIFFRECEIPT_EXTENSION_PATH || path.resolve(__dirname, '../dist/extension'),
      extensionTestsPath: path.resolve(__dirname, 'editor-suite.js'),
      launchArgs: [
        r.root,
        '--disable-extensions',
        '--disable-gpu',
        '--skip-welcome',
        '--skip-release-notes',
      ],
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
    })
  } finally {
    cleanup()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
