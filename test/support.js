'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-test-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  return dir
}
function fixture(t) {
  const root = temp(t)
  const put = (name, data) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, data)
  }
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Reviewer',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      { cwd: root, encoding: 'utf8' },
    ).trim()
  const commit = (msg = 'base') => {
    git('add', '-A')
    git('commit', '-qm', msg)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  put('main.js', 'module.exports = 1\n')
  put('.gitignore', 'ignored/\n')
  put('main.test.js', "const test = require('node:test')\ntest('truth',()=>{})\n")
  const base = commit()
  const change = () => put('main.js', 'module.exports = 2\n')
  return { root, put, git, commit, base, change, repos: [root] }
}
module.exports = { temp, fixture }
