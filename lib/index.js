'use strict'
const { repository, snapshot, patchSnapshot } = require('./git')
const { checkCommands, runCommand } = require('./checks')
const { mark } = require('./analyze')
const { scrub, hash, bounded, MAX_FILES } = require('./util')
const { version } = require('../package.json')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { markdown, html } = require('./render')
const { sarif } = require('./sarif')
function total(rows, key) {
  return rows.reduce((n, r) => n + (r[key] || 0), 0)
}
function summarize(files) {
  return {
    files: files.length,
    additions: total(files, 'additions'),
    deletions: total(files, 'deletions'),
    high: files.filter((f) => f.risk === 'high').length,
    medium: files.filter((f) => f.risk === 'medium').length,
    testFiles: files.filter((f) => f.kind === 'test').length,
    binary: files.filter((f) => f.binary).length,
  }
}
function conclude(r) {
  const stats = summarize(r.files)
  const gaps = []
  if (!stats.files) gaps.push('No file changes in this comparison.')
  if (!r.aligned)
    gaps.push(
      r.mode === 'patch'
        ? 'Imported patch only. No checkout was tested.'
        : 'Checkout differs from this comparison. Tests were withheld.',
    )
  if (r.stale) gaps.push('Files or revisions changed while checks ran. Run the review again.')
  if (!r.checks.length && r.aligned && stats.files) gaps.push('No test command ran for this change.')
  if (r.checks.some((c) => c.tests?.flaky)) gaps.push('Some tests passed only after a retry.')
  if (r.checks.some((c) => c.state === 'unverified' && !c.tests?.flaky))
    gaps.push('At least one command reported zero tests or no recognized test summary.')
  if (r.checks.some((c) => c.tests?.skipped)) gaps.push('Some tests were skipped or left pending.')
  const fail = r.checks.some((c) => ['failed', 'error', 'timeout', 'cancelled'].includes(c.state))
  if (fail) gaps.push('At least one check failed or did not complete.')
  const status = fail ? 'failed' : gaps.length ? 'unverified' : 'passed'
  if (stats.files > 0 && !stats.testFiles && r.files.some((f) => f.kind === 'source'))
    gaps.push('No test files changed. Check whether existing tests exercise the new behavior.')
  if (stats.binary) gaps.push('Binary changes require separate inspection.')
  return { ...r, stats, gaps, status, unverified: status !== 'passed' }
}
async function review(options = {}) {
  const { commands = [], timeout = 120000, why = '', signal } = options
  checkCommands(commands)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600000)
    throw new Error('Timeout must be between 1 and 3600000 milliseconds.')
  const repos = [],
    roots = []
  if (options.patch != null) {
    if (commands.length || options.repos?.length || options.base || options.head || options.mode)
      throw new Error('Imported patches cannot be combined with Git options or test commands.')
    repos.push(patchSnapshot(options.patch, options.name))
  } else {
    const requested = options.repos?.length ? options.repos : [process.cwd()]
    if (requested.length > 20) throw new Error('Review up to 20 Git repositories at once.')
    for (const dir of requested) {
      const root = await repository(dir)
      if (roots.includes(root)) continue
      roots.push(root)
      const snap = await snapshot(root, options)
      bounded(snap.bytes + total(repos, 'bytes'))
      repos.push(snap)
      if (repos.reduce((n, r) => n + r.files.length, 0) > MAX_FILES)
        throw new Error('Review up to 2,000 files at once.')
    }
  }
  if (options.paths) for (const r of repos) mark(r.files, options.paths)
  for (const [i, r] of repos.entries()) {
    r.checks = []
    r.stale = false
    if (!r.aligned || !r.files.length || !commands.length) continue
    for (const argv of commands) {
      const root = roots[i]
      if (signal?.aborted) {
        r.stale = true
        break
      }
      const result = await runCommand(root, argv, timeout, signal)
      r.checks.push({ ...result, digest: r.digest })
      try {
        const after = await snapshot(root, options)
        r.stale = !after.aligned || r.digest !== after.digest
      } catch {
        r.stale = true
      }
      if (r.stale || result.state === 'cancelled' || result.state === 'timeout') break
    }
  }
  // A later repository's build may alter an earlier one in the same workspace.
  if (commands.length && repos.length > 1) {
    for (const [i, r] of repos.entries()) {
      try {
        const now = await snapshot(roots[i], options)
        if (!now.aligned || now.digest !== r.digest) r.stale = true
      } catch {
        r.stale = true
      }
    }
  }
  const repositories = repos.map(conclude)
  const status = repositories.some((r) => r.status === 'failed')
    ? 'failed'
    : repositories.some((r) => r.unverified)
      ? 'unverified'
      : 'passed'
  const checks = repos.flatMap((r) => r.checks)
  const stats = summarize(repos.flatMap((r) => r.files))
  const tests = checks.map((c) => c.tests).filter(Boolean)
  const intent = scrub(String(why).trim()).slice(0, 1200)
  const tags = [
    ...new Set(repos.flatMap((r) => r.files.flatMap((f) => f.signals.map((s) => s.title.toLowerCase())))),
  ]
  const verbs = ['added', 'untracked', 'modified', 'renamed', 'copied', 'deleted']
    .map((s) => {
      const n = repos.reduce((n, r) => n + r.files.filter((f) => f.status === s).length, 0)
      return n ? n + ' ' + s : ''
    })
    .filter(Boolean)
  const summary =
    (verbs.length ? verbs.join(', ') + '.' : 'No changes found.') +
    (tags.length ? ' Review ' + tags.slice(0, 4).join(', ') + '.' : '')
  return {
    schemaVersion: 1,
    tool: 'DiffReceipt',
    version,
    createdAt: new Date().toISOString(),
    status,
    unverified: status !== 'passed',
    digest: hash(JSON.stringify(repos.map((r) => [r.name, r.digest]))),
    summary,
    intent,
    stats: {
      ...stats,
      commands: checks.length,
      passed: total(tests, 'passed'),
      failed: total(tests, 'failed'),
      skipped: total(tests, 'skipped'),
    },
    repositories,
    scope:
      'Results describe observed commands on this snapshot. They do not prove coverage, correctness or the origin of a change.',
  }
}
function gate(pack, policy = 'failed') {
  if (!['none', 'failed', 'unverified', 'high'].includes(policy))
    throw new Error('Policy must be none, failed, unverified or high.')
  return (
    policy !== 'none' &&
    (pack.status === 'failed' ||
      (policy === 'unverified' && pack.unverified) ||
      (policy === 'high' && pack.stats.high > 0))
  )
}
async function save(pack, dest) {
  const folder = dest ? path.resolve(dest) : await fs.mkdtemp(path.join(os.tmpdir(), 'diffreceipt-'))
  if (dest) await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  const outputs = {
    'review.json': JSON.stringify(pack, null, 2) + '\n',
    'review.md': markdown(pack),
    'review.html': html(pack),
  }
  const written = []
  try {
    for (const [file, body] of Object.entries(outputs)) {
      const full = path.join(folder, file)
      await fs.writeFile(full, body, { flag: 'wx', mode: 0o600 })
      written.push(full)
    }
  } catch (e) {
    await Promise.allSettled(written.map((f) => fs.unlink(f)))
    if (e.code === 'EEXIST')
      throw new Error('An output file already exists. Choose a new output directory.')
    throw e
  }
  return folder
}
module.exports = { review, save, gate, html, markdown, sarif }
