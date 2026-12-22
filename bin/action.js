'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const { review, save, gate, markdown } = require('../lib')
const { clean } = require('../lib/util')
const env = process.env
function input(s) {
  return (env['INPUT_' + s.toUpperCase()] || '').trim()
}
async function main() {
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(await fs.readFile(env.GITHUB_EVENT_PATH, 'utf8')) : {}
  const pr = event.pull_request
  const before =
    /^[a-f0-9]{40,64}$/i.test(event.before) && !/^0+$/.test(event.before) ? event.before : null
  let commands
  try {
    commands = JSON.parse(input('tests') || '[]')
  } catch {
    throw new Error('Invalid JSON in tests input.')
  }
  if (commands?.length && env.GITHUB_EVENT_NAME === 'pull_request_target')
    throw new Error('Test execution is disabled for pull_request_target.')
  const policy = input('fail-on') || 'failed'
  gate({}, policy)
  const pack = await review({
    repos: [env.GITHUB_WORKSPACE || process.cwd()],
    mode: 'range',
    direct: env.GITHUB_EVENT_NAME === 'push',
    base: input('base') || pr?.base?.sha || before || 'HEAD^',
    head: input('head') || pr?.head?.sha || 'HEAD',
    why: input('why') || pr?.title || '',
    commands,
    timeout: Number(input('timeout') || 120) * 1000,
  })
  const folder = await fs.mkdtemp(
    path.join(env.RUNNER_TEMP || require('node:os').tmpdir(), 'diffreceipt-'),
  )
  await save(pack, folder)
  const output = {
    path: folder,
    status: pack.status,
    digest: pack.digest,
    high: pack.stats.high,
    unverified: pack.unverified,
  }
  if (env.GITHUB_OUTPUT)
    await fs.appendFile(
      env.GITHUB_OUTPUT,
      Object.entries(output)
        .map(([k, v]) => k + '=' + clean(v) + '\n')
        .join(''),
    )
  if (env.GITHUB_STEP_SUMMARY) {
    const md = markdown(pack)
    await fs.appendFile(
      env.GITHUB_STEP_SUMMARY,
      Buffer.byteLength(md) > 900000
        ? md.slice(0, 180000) + '\n\nSee the full evidence artifact for all changes.\n'
        : md,
    )
  }
  console.log(
    'DiffReceipt · ' +
      pack.status +
      ' · ' +
      pack.stats.files +
      ' changed · ' +
      pack.stats.high +
      ' high priority',
  )
  if (gate(pack, policy)) {
    console.error('DiffReceipt blocked this run under policy ' + policy + '.')
    process.exitCode = 1
  }
}
main().catch((e) => {
  console.error('DiffReceipt: ' + clean(e.message))
  process.exitCode = 2
})
