'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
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
