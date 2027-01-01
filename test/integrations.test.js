'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { fixture, temp } = require('./support')
function invoke(file, args = [], cwd = process.cwd(), env = {}, input = '') {
  const proc = spawnSync(process.execPath, [path.resolve(__dirname, '../bin/' + file + '.js'), ...args], {
    encoding: 'utf8',
    cwd,
    input,
    timeout: 25000,
    env: { ...process.env, ...env },
  })
  if (proc.error) throw proc.error
  return proc
}
const diff = '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-old\n+new\n'
test('CLI handles stdin, policy and invalid inputs', () => {
  const q = invoke(
    'diffreceipt',
    ['--patch', '-', '--format', 'json', '--fail-on', 'unverified'],
    undefined,
    {},
    diff,
  )
  assert.equal(q.status, 1, q.stderr)
  assert.ok(JSON.parse(q.stdout).unverified)
  assert.equal(
    invoke('diffreceipt', ['--patch', '-', '--', 'node', '--test'], undefined, {}, diff).status,
    2,
  )
  assert.equal(invoke('diffreceipt', ['--run', 'wat']).status, 2)
  assert.match(invoke('diffreceipt', ['--help']).stdout, /--mode/)
})
async function until(fn, message) {
  const end = Date.now() + 15000
  while (!fn()) {
    if (Date.now() > end) throw new Error(message)
    await delay(50)
  }
}
function watcher(t, r, args = []) {
  const reports = temp(t)
  const child = spawn(process.execPath, [path.resolve(__dirname, '../bin/diffreceipt.js'), '--watch', ...args], {
    cwd: r.root,
    env: { ...process.env, TMP: reports, TEMP: reports, TMPDIR: reports },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '',
    stderr = ''
  child.stdout.setEncoding('utf8').on('data', (text) => {
    stdout += text
  })
  child.stderr.setEncoding('utf8').on('data', (text) => {
    stderr += text
  })
  const done = new Promise((resolve) => child.once('close', (code) => resolve(code)))
  t.after(async () => {
    child.kill()
    await done
  })
  const rows = () => stdout.split('\n').filter((line) => line.startsWith('DiffReceipt · '))
  const wait = async (count) => {
    await until(() => rows().length >= count || child.exitCode !== null, 'Watch summary did not arrive.')
    assert.ok(rows().length >= count, stderr)
  }
  const stop = async () => {
    child.kill('SIGINT')
    const result = await done
    if (process.platform !== 'win32') assert.equal(result, 130, stderr)
    assert.deepEqual(fs.readdirSync(reports), [])
  }
  const blocked = () => stdout.includes('Review policy blocked.')
  return { rows, wait, stop, blocked }
}
test('watch mode coalesces rapid changes and never runs configured commands by default', async (t) => {
  const r = fixture(t)
  r.put('.diffreceipt.json', JSON.stringify({
    tests: [[process.execPath, '-e', "require('node:fs').writeFileSync('ignored/ran', 'yes')"]],
  }))
  r.put('ignored/.keep', '')
  r.commit('watch settings')
  const w = watcher(t, r)
  await w.wait(1)
  assert.match(w.rows()[0], /0 changed .* 0 commands/)
  r.change()
  r.put('nested/new.js', 'one')
  r.put('main.js', 'module.exports = 3\n')
  await w.wait(2)
  assert.match(w.rows()[1], /2 changed .* 0 commands/)
  r.put('ignored/noise.txt', 'irrelevant')
  await delay(1200)
  assert.equal(w.rows().length, 2)
  assert.ok(!fs.existsSync(path.join(r.root, 'ignored/ran')))
  fs.unlinkSync(path.join(r.root, 'nested/new.js'))
  await w.wait(3)
  assert.match(w.rows()[2], /1 changed .* 0 commands/)
  await w.stop()
})
test('watch mode runs explicitly requested checks once, without restarting on their own edits', async (t) => {
  const r = fixture(t)
  r.put('check.cjs', "require('node:fs').appendFileSync('output.txt', 'ran\\n')\n")
  r.put('.diffreceipt.json', JSON.stringify({ tests: [[process.execPath, 'check.cjs']] }))
  r.commit('watch settings')
  const w = watcher(t, r, ['--run-tests'])
  await w.wait(1)
  r.change()
  await w.wait(2)
  assert.match(w.rows()[1], /1 commands/)
  await w.wait(3)
  assert.match(w.rows()[2], /2 changed .* 0 commands/)
  await delay(1200)
  assert.equal(fs.readFileSync(path.join(r.root, 'output.txt'), 'utf8'), 'ran\n')
  assert.equal(w.rows().length, 3)
  r.put('main.js', 'module.exports = 4\n')
  await w.wait(4)
  assert.match(w.rows()[3], /1 commands/)
  await w.wait(5)
  assert.equal(fs.readFileSync(path.join(r.root, 'output.txt'), 'utf8'), 'ran\nran\n')
  await w.stop()
})
test('watch mode interrupts an explicitly requested running check', { skip: process.platform === 'win32' }, async (t) => {
  const r = fixture(t)
  r.put('ignored/.keep', '')
  r.change()
  const w = watcher(t, r, [
    '--',
    process.execPath,
    '-e',
    "require('node:fs').writeFileSync('ignored/running', 'yes');setTimeout(()=>require('node:fs').writeFileSync('ignored/finished', 'yes'), 10000)",
  ])
  await until(() => fs.existsSync(path.join(r.root, 'ignored/running')), 'Check did not start.')
  await w.stop()
  assert.ok(!fs.existsSync(path.join(r.root, 'ignored/finished')))
})
test('watch mode reports high-priority policy blocks without exiting', async (t) => {
  const r = fixture(t)
  r.put('.diffreceipt.json', JSON.stringify({ paths: { billing: ['src/ledger/**'] } }))
  r.commit('watch settings')
  const w = watcher(t, r, ['--fail-on', 'high'])
  await w.wait(1)
  assert.ok(!w.blocked())
  r.put('src/ledger/new.js', 'one')
  await w.wait(2)
  await until(w.blocked, 'High-priority policy did not block.')
  assert.match(w.rows()[1], /1 high priority/)
  fs.unlinkSync(path.join(r.root, 'src/ledger/new.js'))
  await w.wait(3)
  assert.match(w.rows()[2], /0 high priority/)
  await w.stop()
  r.put('src/ledger/new.js', 'one')
  const q = invoke('diffreceipt', ['--format', 'json', '--fail-on', 'high'], r.root)
  assert.equal(q.status, 1, q.stderr)
  assert.equal(JSON.parse(q.stdout).stats.high, 1)
  const invalid = invoke('diffreceipt', ['--watch', '--fail-on', 'bogus'], r.root)
  assert.equal(invalid.status, 2, invalid.stderr)
  assert.match(invalid.stderr, /Policy must be/)
})
test('watch mode refuses imported patches, output directories and unrelated formats', (t) => {
  const r = fixture(t)
  for (const args of [['--patch', '-'], ['--out', 'receipt'], ['--format', 'json']]) {
    const q = invoke('diffreceipt', ['--watch', ...args], r.root, {}, diff)
    assert.equal(q.status, 2, q.stderr)
    assert.match(q.stderr, /--watch requires/)
  }
})
test('SARIF output keeps the file and line of every signal', (t) => {
  const r = fixture(t)
  r.put('src/my auth.js', 'authorize(a)\nkeep\n')
  r.commit('auth')
  r.put('src/my auth.js', 'keep\n// DROP TABLE orders\n')
  const other = fixture(t)
  other.put('package.json', '{}')
  const args = ['--format', 'sarif', '--fail-on', 'none']
  const read = (...more) => {
    const q = invoke('diffreceipt', [...args, ...more], r.root)
    assert.equal(q.status, 0, q.stderr)
    return JSON.parse(q.stdout)
  }
  const doc = read()
  assert.equal(doc.version, '2.1.0')
  assert.equal(doc.runs.length, 1)
  const [run] = doc.runs
  assert.equal(run.automationDetails, undefined)
  const seen = run.results.map((x) => [x.ruleId, x.level, x.locations[0].physicalLocation.artifactLocation.uri, x.locations[0].physicalLocation.region.startLine, x.properties.line, x.properties.side])
  assert.deepEqual(seen, [
    ['access', 'warning', 'src/my%20auth.js', 1, 1, 'old'],
    ['removal', 'warning', 'src/my%20auth.js', 2, 2, 'new'],
  ])
  assert.match(run.results[0].message.text, /removed line 1/)
  assert.deepEqual(run.tool.driver.rules.map((x) => x.id), ['access', 'removal'])
  const both = read('--repo', r.root, '--repo', other.root)
  assert.equal(both.runs.length, 2)
  assert.equal(both.runs[1].results[0].level, 'note')
  assert.equal(new Set(both.runs.map((x) => x.automationDetails.id)).size, 2)
  // No signals is still a valid file.
  const empty = fixture(t)
  assert.deepEqual(read('--repo', empty.root).runs[0].results, [])
})
test('CLI saves a real report and returns a failed test exit code', (t) => {
  const r = fixture(t)
  r.change()
  const dir = temp(t)
  const q = invoke(
    'diffreceipt',
    ['--out', dir, '--why', 'Fix defaults', '--', process.execPath, '-e', 'process.exit(13)'],
    r.root,
  )
  assert.equal(q.status, 1, q.stderr)
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'review.json')))
  assert.equal(p.repositories[0].checks[0].exitCode, 13)
  assert.equal(p.intent, 'Fix defaults')
})
test('project settings add signals and a policy, and never run tests by themselves', (t) => {
  const r = fixture(t)
  const run = (...args) => {
    const q = invoke('diffreceipt', ['--format', 'json', ...args], r.root)
    return { status: q.status, error: q.stderr, pack: q.stdout ? JSON.parse(q.stdout) : null }
  }
  r.put(
    '.diffreceipt.json',
    JSON.stringify({
      paths: { billing: ['src/ledger/**'], secrets: ['*.vault'] },
      failOn: 'high',
      tests: [[process.execPath, '--test', '--test-reporter=tap', 'main.test.js']],
    }),
  )
  r.commit('settings')
  for (const name of ['src/ledger/a/b.js', 'src/ledgers.js', 'deep/down/my.vault']) r.put(name, 'x\n')
  const first = run()
  assert.equal(first.status, 1, first.error)
  const signals = Object.fromEntries(first.pack.repositories[0].files.map((f) => [f.path, f.signals.map((s) => s.key) + ' ' + f.risk]))
  assert.deepEqual(signals, {
    'deep/down/my.vault': 'secrets high',
    'src/ledger/a/b.js': 'billing high',
    'src/ledgers.js': ' low',
  })
  assert.equal(first.pack.stats.high, 2)
  assert.equal(first.pack.stats.commands, 0, 'tests need their own flag')
  assert.equal(run('--fail-on', 'none').status, 0, 'a flag decides over the file')
  const tested = run('--run-tests', '--fail-on', 'none')
  assert.deepEqual([tested.pack.stats.commands, tested.pack.stats.passed], [1, 1])

  for (const [text, reason] of [
    ['{"failon":"high"}', /Unknown key "failon"/],
    ['{"paths":{"money":["a"]}}', /Unknown signal "money"/],
    ['{"paths":{"billing":"a"}}', /list of file patterns/],
    ['{"failOn":"always"}', /failOn must be/],
    ['{"tests":["npm test"]}', /argument arrays/],
    ['[]', /JSON object/],
    ['{', /not valid JSON/],
  ]) {
    r.put('.diffreceipt.json', text)
    const q = run()
    assert.equal(q.status, 2, text)
    assert.match(q.error, reason)
  }
  fs.rmSync(path.join(r.root, '.diffreceipt.json'))
  assert.equal(run('--fail-on', 'none').status, 0)
  assert.match(run('--run-tests').error, /needs tests in the settings/)
  assert.match(run('--config', 'missing.json').error, /not found/)
  const dir = temp(t)
  fs.writeFileSync(path.join(dir, 'other.json'), '{"paths":{"billing":["app.js"]}}')
  const q = invoke('diffreceipt', ['--patch', '-', '--format', 'json', '--config', path.join(dir, 'other.json')], undefined, {}, diff)
  assert.equal(JSON.parse(q.stdout).stats.high, 1, q.stderr)
})
function action(t, extra = {}) {
  const r = fixture(t)
  r.change()
  const head = r.commit('fix defaults')
  const dir = temp(t),
    output = path.join(dir, 'output'),
    summary = path.join(dir, 'summary'),
    event = path.join(dir, 'event')
  fs.writeFileSync(
    event,
    JSON.stringify({
      pull_request: { title: 'sample\n::error::text', head: { sha: head }, base: { sha: r.base } },
    }),
  )
  const env = {
    GITHUB_EVENT_PATH: event,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
    GITHUB_WORKSPACE: r.root,
    RUNNER_TEMP: dir,
    INPUT_TESTS: '[["node","--test","main.test.js"]]',
    ...extra,
  }
  const proc = invoke('action', [], r.root, env)
  const outputs = fs.existsSync(output)
    ? Object.fromEntries(
        fs
          .readFileSync(output, 'utf8')
          .trim()
          .split('\n')
          .map((s) => s.split(/=(.*)/s)),
      )
    : {}
  return { proc, outputs, summary }
}
test('Action uses PR base/head, records a real passing suite and supplies all outputs', (t) => {
  const { proc, outputs: o, summary } = action(t)
  assert.equal(proc.status, 0, proc.stderr)
  assert.equal(o.status, 'passed')
  assert.equal(o.unverified, 'false')
  assert.ok(/^[0-9a-f]{64}$/.test(o.digest))
  assert.match(fs.readFileSync(summary, 'utf8'), /1 passed/)
  assert.ok(!proc.stdout.includes('::error::'))
  assert.equal(fs.readdirSync(o.path).length, 3)
})
test('Action writes reports before enforcing policy, even with failed commands', (t) => {
  for (const [input, state] of [
    ['[]', 'unverified'],
    ['[["node","-e","process.exit(1)"]]', 'failed'],
  ]) {
    const { proc, outputs: o } = action(t, { INPUT_TESTS: input, 'INPUT_FAIL-ON': 'unverified' })
    assert.equal(proc.status, 1, proc.stderr)
    assert.equal(o.status, state)
    assert.equal(o.unverified, 'true')
    assert.ok(fs.existsSync(path.join(o.path, 'review.md')))
  }
})
test('MCP reviews a branch against a base, and refuses anything that is not a revision', (t) => {
  const r = fixture(t)
  r.git('checkout', '-qb', 'feature')
  r.put('added.js', 'one\n')
  r.commit('Add a file')
  r.put('local.js', 'not committed\n')
  const calls = [
    { base: 'main' },
    { base: '--output=/tmp/x' },
    { base: 'main; ls' },
    { base: '' },
    { base: 'missing' },
    { base: 'main', staged: true },
    { base: 5 },
    { base: 'main', head: 'HEAD' },
    { base: 'main', repo: '/tmp' },
    {},
  ]
  const input = calls
    .map((args, id) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'review_diff', arguments: args } }) + '\n')
    .join('')
  const q = invoke('mcp', ['--repo', r.root], r.root, {}, input)
  const out = q.stdout.trim().split('\n').map((s) => JSON.parse(s))
  const text = (i) => out[i].result.content[0].text
  assert.match(text(0), /added\.js/)
  assert.ok(!text(0).includes('local.js'))
  for (const i of [1, 2, 3, 4]) assert.equal(out[i].result.isError, true, JSON.stringify(calls[i]))
  for (const i of [5, 6, 7, 8]) assert.equal(out[i].error.code, -32602, JSON.stringify(calls[i]))
  assert.match(text(9), /local\.js/)
  assert.ok(!text(9).includes('added.js'))
})
test('Action will not run commands on pull_request_target or with malformed test settings', (t) => {
  assert.equal(action(t, { GITHUB_EVENT_NAME: 'pull_request_target' }).proc.status, 2)
  assert.equal(action(t, { INPUT_TESTS: 'not JSON' }).proc.status, 2)
})
test('MCP stdio lists one read-only tool, rejects injected paths and test arguments', (t) => {
  const r = fixture(t)
  r.change()
  const calls = [
    ['initialize', { protocolVersion: '2025-11-25' }],
    ['tools/list'],
    ['tools/call', { name: 'review_diff', arguments: { why: 'Fix defaults' } }],
    ['tools/call', { name: 'review_diff', arguments: { repo: '/tmp' } }],
    ['tools/call', { name: 'review_diff', arguments: { commands: [['node']] } }],
    ['ping'],
  ]
  const input =
    calls
      .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      .join('\n') + '\n'
  const q = invoke('mcp', ['--repo', r.root], r.root, {}, input)
  assert.equal(q.status, 0, q.stderr)
  const out = q.stdout
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(out.length, calls.length)
  assert.equal(out[1].result.tools.length, 1)
  assert.match(out[2].result.content[0].text, /main\.js/)
  assert.match(out[2].result.content[0].text, /Unverified/)
  assert.equal(out[3].error.code, -32602)
  assert.equal(out[4].error.code, -32602)
})
// Loads the editor extension with a stand-in for VS Code that answers its questions.
async function editor(t, settings, answers) {
  const Module = require('node:module')
  const load = Module._load
  const asked = [],
    commands = {}
  const ask = (kind) => async (...args) => {
    asked.push([kind, ...args])
    const answer = answers[kind]
    return typeof answer === 'function' ? answer(...args) : answer
  }
  const nothing = () => ({ dispose() {} })
  const vscode = {
    window: {
      showQuickPick: ask('pick'),
      showInputBox: ask('input'),
      showWarningMessage: ask('warn'),
      showErrorMessage: ask('error'),
      withProgress: (_, run) => run(null, { onCancellationRequested: nothing, isCancellationRequested: false }),
      createWebviewPanel: () => ({ webview: { onDidReceiveMessage: nothing }, onDidDispose: nothing, reveal() {}, dispose() {} }),
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: settings.root } }],
      getConfiguration: (section) => ({ get: (name) => settings[section + '.' + name] }),
    },
    commands: { registerCommand: (name, run) => ((commands[name] = run), nothing()) },
    Uri: { joinPath: () => null },
    ViewColumn: {},
    ProgressLocation: {},
  }
  Module._load = (name, ...rest) =>
    name === 'vscode' ? vscode : load(name.startsWith('./lib') ? path.resolve(__dirname, '../' + name) : name, ...rest)
  const file = require.resolve('../extension/main.js')
  try {
    delete require.cache[file]
    require(file).activate({ subscriptions: [], extensionUri: null })
  } finally {
    Module._load = load
    delete require.cache[file]
  }
  return { asked, run: (name) => commands['diffreceipt.' + name]() }
}
test('editor settings give the default base and saved tests, and a saved test is still confirmed', async (t) => {
  const r = fixture(t)
  r.change()
  const defaults = Object.fromEntries(
    Object.entries(require('../extension/package.json').contributes.configuration.properties).map(([k, v]) => [k, v.default]),
  )
  const open = (settings, answers) => editor(t, { root: r.root, ...defaults, ...settings }, answers)

  for (const [value, want] of [[undefined, 'origin/main'], ['origin/develop', 'origin/develop']]) {
    const e = await open(value ? { 'diffreceipt.defaultBase': value } : {}, {})
    await e.run('compare')
    assert.equal(e.asked[0][1].value, want)
  }
  const mine = [process.execPath, '--test', '--test-reporter=tap', 'main.test.js']
  const saved = { 'diffreceipt.testCommands': [mine] }
  const no = await open(saved, { pick: (items) => items[0], warn: undefined, input: 'why' })
  await no.run('test')
  const [, items] = no.asked.find(([kind]) => kind === 'pick')
  assert.deepEqual([items[0].args, items[1].label], [mine, 'node --test'])
  const [, , dialog] = no.asked.find(([kind]) => kind === 'warn')
  assert.equal(dialog.modal, true)
  assert.ok(dialog.detail.includes(JSON.stringify(mine)))
  assert.ok(!no.asked.some(([kind]) => kind === 'input'), 'stops when the command is not confirmed')

  const yes = await open(saved, { pick: (items) => items[0], warn: 'Run tests', input: '' })
  assert.deepEqual(await yes.run('test'), { status: 'passed', files: 1 })
  const usual = await open({}, { pick: (items) => items[0], warn: undefined })
  await usual.run('test')
  assert.equal(usual.asked[0][1][0].label, 'node --test')
  const wrong = await open({ 'diffreceipt.testCommands': ['npm test'] }, {})
  await wrong.run('test')
  assert.match(wrong.asked[0][1], /diffreceipt\.testCommands is not valid/)
})
