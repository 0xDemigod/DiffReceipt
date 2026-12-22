'use strict'
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const out = path.join(root, 'dist', 'extension')
const pkg = require('../extension/package.json')
if (pkg.version !== require('../package.json').version)
  throw new Error('CLI and extension versions differ.')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
for (const rel of [
  'LICENSE',
  'lib',
  'extension/package.json',
  'extension/main.js',
  'extension/README.md',
  'CHANGELOG.md',
]) {
  fs.cpSync(path.join(root, rel), path.join(out, path.basename(rel)), { recursive: true })
}
console.log('Staged ' + pkg.publisher + '.' + pkg.name + ' ' + pkg.version)
