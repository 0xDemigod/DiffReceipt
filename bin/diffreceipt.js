#!/usr/bin/env node
'use strict'
const fs = require('node:fs/promises')
const { parseArgs } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const path = require('node:path')
const { review, save, gate, markdown, html, sarif } = require('../lib')
const { bounded, clean } = require('../lib/util')
const { readConfig } = require('../lib/config')
const { repository } = require('../lib/git')
const usage = `DiffReceipt · review a coding agent's changes

  diffreceipt [options] [-- executable args...]
  diffreceipt --why "Fix order ownership" -- node --test
  diffreceipt --mode range --base origin/main --head HEAD --out ../evidence
  git diff | diffreceipt --patch - --format markdown

  --repo DIR       Git root or subfolder, repeat for multiple repositories
  --mode MODE      worktree (default), staged, or range (requires --base)
  --staged         Shortcut for --mode staged
  --base REF       Baseline, default HEAD for local changes
  --head REF       Range endpoint, default HEAD
  --direct         Compare endpoints without computing the merge base
  --patch FILE     Read a unified patch or - for stdin, never runs commands
  --why TEXT       Intent supplied by the author, optional
  --run JSON       One argument array such as '["node","--test"]', repeatable
  --timeout SEC    Per-command timeout, default 120, maximum 3600
  --out DIR        Save all three new files in DIR (never overwrites)
  --format TYPE    summary (default, saves a pack), json, markdown, html or sarif
  --fail-on RULE   none, failed (default), unverified or high
  --config FILE    Settings, default .diffreceipt.json in the first Git root
  --watch          Show a short summary whenever Git changes settle (no pack)
  --run-tests      Also run the test commands from the settings
  --version        Print version

Commands run in each reviewed Git root. Use only trusted checkouts.
Exit 0 = policy satisfied, 1 = policy blocked, 2 = invalid input or tool error.`
async function patchFrom(file) {
  if (file === '-') {
    const parts = []
    let n = 0
    for await (const chunk of process.stdin) {
      bounded((n += chunk.length))
      parts.push(chunk)
    }
    return Buffer.concat(parts)
  }
  const stat = await fs.stat(file)
  if (!stat.isFile()) throw new Error('Use a patch file or - for stdin.')
  bounded(stat.size)
  return fs.readFile(file)
}
function showSummary(p) {
  console.log(
    'DiffReceipt · ' +
      p.status.toUpperCase() +
      ' · ' +
      p.stats.files +
      ' changed · ' +
      p.stats.high +
      ' high priority · ' +
      p.stats.commands +
      ' commands',
  )
  console.log(p.summary)
  for (const r of p.repositories) {
    for (const c of r.checks)
      console.log('  ' + r.name + ' · ' + c.state + ' · ' + c.command + ' · exit ' + c.exitCode)
    for (const g of r.gaps) console.log('  ' + r.name + ' · ' + g)
  }
}
function watchKey(p) {
  return JSON.stringify([p.digest, p.repositories.map((r) => r.aligned)])
}
async function watch(options, policy) {
  const { signal, commands } = options
  let previous, candidate, lastError
  let stale = false
  while (!signal.aborted) {
    try {
      let p = await review({ ...options, commands: [] })
      const key = watchKey(p)
      if (!signal.aborted && (previous === undefined || (key !== previous && key === candidate))) {
        if (commands.length && !stale) p = await review(options)
        if (signal.aborted) break
        showSummary(p)
        if (gate(p, policy)) console.log('Review policy blocked.')
        previous = watchKey(p)
        stale = p.repositories.some((r) => r.stale)
      }
      candidate = key
      lastError = undefined
    } catch (e) {
      if (signal.aborted) break
      if (previous === undefined) throw e
      const message = clean(e.message)
      if (lastError !== message) console.error('DiffReceipt: ' + message)
      lastError = message
      candidate = undefined
    }
    try {
      await delay(500, undefined, { signal })
    } catch (e) {
      if (!signal.aborted) throw e
    }
  }
  process.exitCode = 130
}
async function main(args) {
  const cut = args.indexOf('--')
  const { values: o } = parseArgs({
    args: cut < 0 ? args : args.slice(0, cut),
    options: {
      ...Object.fromEntries(
        ['mode', 'base', 'head', 'patch', 'why', 'timeout', 'out', 'format', 'fail-on', 'config'].map((k) => [
          k,
          { type: 'string' },
        ]),
      ),
      ...Object.fromEntries(
        ['staged', 'direct', 'version', 'help', 'run-tests', 'watch'].map((k) => [k, { type: 'boolean' }]),
      ),
      repo: { type: 'string', multiple: true },
      run: { type: 'string', multiple: true },
    },
  })
  if (o.help) return console.log(usage)
  if (o.version) return console.log(require('../package.json').version)
  if (o.mode && o.staged) throw new Error('Choose either --staged or --mode.')
  if (o.direct && o.mode !== 'range') throw new Error('--direct requires --mode range.')
  const format = o.format || 'summary'
  if (!['summary', 'json', 'markdown', 'html', 'sarif'].includes(format))
    throw new Error('Unknown format. Run diffreceipt --help.')
  if (o.watch && (o.patch !== undefined || o.out !== undefined || format !== 'summary'))
    throw new Error('--watch requires a Git review with summary output and no --out.')
  const commands = (o.run || []).map((s) => {
    try {
      return JSON.parse(s)
    } catch {
      throw new Error('Each --run needs a JSON argument array.')
    }
  })
  if (cut >= 0) commands.push(args.slice(cut + 1))
  gate({ stats: { high: 0 } }, o['fail-on'])
  // An imported patch has no project, so only a file that is named counts there.
  const config =
    o.patch === undefined
      ? await readConfig(await repository(o.repo?.[0] || process.cwd()), o.config)
      : o.config
        ? await readConfig(null, o.config)
        : null
  if (o['run-tests']) {
    if (!config?.tests.length) throw new Error('--run-tests needs tests in the settings.')
    commands.push(...config.tests)
  }
  const policy = o['fail-on'] ?? config?.failOn
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  const options = {
    repos: o.repo,
    mode: o.staged ? 'staged' : o.mode,
    base: o.base,
    head: o.head,
    direct: o.direct,
    patch: o.patch !== undefined ? await patchFrom(o.patch) : undefined,
    name: o.patch && o.patch !== '-' ? path.basename(o.patch) : 'Imported patch',
    why: o.why,
    paths: config?.paths,
    commands,
    timeout: Number(o.timeout ?? 120) * 1000,
    signal: ctrl.signal,
  }
  if (o.watch) return watch(options, policy)
  const p = await review(options)
  const folder = o.out || format === 'summary' ? await save(p, o.out) : null
  if (format === 'json') console.log(JSON.stringify(p, null, 2))
  else if (format === 'sarif') console.log(JSON.stringify(sarif(p), null, 2))
  else if (format === 'markdown') process.stdout.write(markdown(p))
  else if (format === 'html') process.stdout.write(html(p))
  else {
    showSummary(p)
    console.log(clean(path.join(folder, 'review.html')))
  }
  if (gate(p, policy)) process.exitCode = 1
  if (ctrl.signal.aborted) process.exitCode = 130
}
main(process.argv.slice(2)).catch((e) => {
  console.error('DiffReceipt: ' + clean(e.message))
  process.exitCode = 2
})
