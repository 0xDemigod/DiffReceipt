'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { review, save } = require('../lib')
async function main() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-demo-'))
  const root = path.join(parent, 'bookshop')
  fs.mkdirSync(root)
  function put(rel, body) {
    const file = path.join(root, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body + '\n')
  }
  function git(...args) {
    execFileSync(
      'git',
      [
        '-c',
        'user.name=DiffReceipt',
        '-c',
        'user.email=demo@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root },
    )
  }
  try {
    git('init', '-q', '-b', 'main')
    put('src/auth/orders.js', 'exports.canRead = (buyer, order) => Boolean(buyer)')
    put('src/api/orders.js', 'exports.status = () => 200')
    put('README.md', '# Bookshop')
    git('add', '-A')
    git('commit', '-qm', 'Start bookshop demo')
    put(
      'src/auth/orders.js',
      `function canAccess(buyer, order) {
  if (!buyer || !order) return false
  return Boolean(buyer.id) && buyer.id === order.buyerId
}
exports.canRead = canAccess`,
    )
    put(
      'src/api/orders.js',
      `const {canRead} = require('../auth/orders')
exports.status = (buyer, order) => canRead(buyer, order) ? 200 : 403`,
    )
    put('README.md', '# Bookshop\n\nOnly the buyer can view their order.')
    put(
      'test/orders.test.js',
      `const test = require('node:test')
const assert = require('node:assert/strict')
const {status} = require('../src/api/orders')
const order = {buyerId:'sam'}
test('buyer sees order', () => assert.equal(status({id:'sam'}, order), 200))
test('different buyer is denied', () => assert.equal(status({id:'kim'}, order), 403))
test('anonymous is denied', () => assert.equal(status(null, order), 403))
test('missing IDs are denied', () => assert.equal(status({}, {}), 403))`,
    )
    const p = await review({
      repos: [root],
      why: 'Only the buyer can open an order',
      commands: [['node', '--test', 'test/orders.test.js']],
    })
    if (p.status !== 'passed' || p.stats.passed !== 4 || p.stats.high < 1)
      throw new Error('Demo check failed: ' + JSON.stringify(p.stats))
    console.log('Four tests passed. Review ' + path.join(await save(p, process.argv[2]), 'review.html'))
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
