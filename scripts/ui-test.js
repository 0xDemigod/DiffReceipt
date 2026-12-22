'use strict'
const { JSDOM } = require('../tools/node_modules/jsdom')
const assert = require('node:assert/strict')
const { review, html } = require('../lib')
;(async () => {
  const patch = ['auth.js', 'readme.md', 'unit.test.js']
    .map((f) => '--- a/' + f + '\n+++ b/' + f + '\n@@ -1 +1 @@\n-old\n+new\n')
    .join('')
  const pack = await review({ patch, why: 'Review <img src=x> & keep active accounts' })
  const dom = new JSDOM(html(pack), { runScripts: 'dangerously' })
  const d = dom.window.document
  assert.equal(d.querySelectorAll('img').length, 1)
  const visible = () => [...d.querySelectorAll('.row')].filter((x) => !x.hidden).length
  const set = (id, value) => {
    const el = d.getElementById(id)
    el.value = value
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  }
  assert.equal(visible(), 3)
  set('filter', 'high')
  assert.equal(visible(), 1)
  set('search', 'readme')
  assert.equal(visible(), 0)
  assert.equal(d.getElementById('empty').hidden, false)
  set('search', '')
  set('filter', 'test')
  assert.equal(visible(), 1)
  set('filter', 'pending')
  d.querySelector('.row input').click()
  assert.equal(visible(), 2)
  assert.match(d.getElementById('progress').textContent, /1 \/ 3/)
  dom.window.dispatchEvent(new dom.window.Event('beforeprint'))
  assert.equal(visible(), 3)
  dom.window.dispatchEvent(new dom.window.Event('afterprint'))
  assert.equal(visible(), 2)
  dom.window.close()
  console.log('HTML filters, search, review marks, escaping and print mode passed.')
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
