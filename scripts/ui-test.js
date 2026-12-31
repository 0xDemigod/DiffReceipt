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
  // Keys go through the files on the screen, and do nothing while typing in the search box.
  set('filter', 'all')
  const at = () => d.activeElement.closest('.row')?.querySelector('.filename').textContent
  const names = [...d.querySelectorAll('.filename')].map((x) => x.textContent)
  const press = (key, more = {}) =>
    d.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
  const marks = () => [...d.querySelectorAll('.row input')].filter((x) => x.checked).length
  assert.ok(d.querySelector('.keys').textContent.includes('mark as reviewed'))
  press('j')
  assert.equal(at(), names[0])
  press('j')
  press('j')
  press('j')
  assert.equal(at(), names[2], 'stops at the last file')
  press('k')
  assert.equal(at(), names[1])
  const before = marks()
  press('x')
  assert.equal(marks(), before + 1)
  press('x')
  assert.equal(marks(), before)
  press('x', { ctrlKey: true })
  assert.equal(marks(), before)
  d.getElementById('search').focus()
  press('j')
  press('x')
  assert.equal(d.activeElement.id, 'search')
  assert.equal(marks(), before)
  d.activeElement.blur()
  set('filter', 'pending')
  const left = visible()
  press('j')
  const first = at()
  press('x')
  assert.equal(visible(), left - 1)
  assert.ok(at() && at() !== first, 'the focus goes on to the next file')
  // Back to one reviewed file.
  const back = [...d.querySelectorAll('.row')].find((r) => r.querySelector('.filename').textContent === first)
  back.querySelector('input').click()
  assert.equal(visible(), left)
  dom.window.dispatchEvent(new dom.window.Event('beforeprint'))
  assert.equal(visible(), 3)
  dom.window.dispatchEvent(new dom.window.Event('afterprint'))
  assert.equal(visible(), 2)
  // This page has no address, so it has no storage either.
  assert.match(d.getElementById('kept').textContent, /until you close/)
  dom.window.close()

  // Marks are kept for the same snapshot, and only for that one.
  let stored = {}
  const open = (p, blocked = false) => {
    const page = new JSDOM(html(p), {
      runScripts: 'dangerously',
      url: 'https://report.test/',
      beforeParse(w) {
        for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v)
        if (blocked)
          Object.defineProperty(w, 'localStorage', {
            get() {
              throw new w.DOMException('blocked', 'SecurityError')
            },
          })
      },
    })
    const doc = page.window.document
    return {
      marks: () => [...doc.querySelectorAll('.row input')].map((i) => i.checked),
      toggle: (i) => doc.querySelectorAll('.row input')[i].click(),
      clear: doc.getElementById('clear'),
      progress: () => doc.getElementById('progress').textContent,
      note: () => doc.getElementById('kept').textContent,
      close() {
        if (!blocked) stored = { ...page.window.localStorage }
        page.window.close()
      },
    }
  }
  let v = open(pack)
  assert.equal(v.clear.disabled, true)
  v.toggle(1)
  v.toggle(2)
  v.toggle(2)
  assert.equal(v.clear.disabled, false)
  v.close()
  v = open(pack)
  assert.deepEqual(v.marks(), [false, true, false])
  assert.match(v.progress(), /1 \/ 3/)
  assert.match(v.note(), /saved in this browser/)
  v.close()
  const other = await review({ patch: patch.replace('+new', '+newer') })
  assert.notEqual(other.digest, pack.digest)
  v = open(other)
  assert.deepEqual(v.marks(), [false, false, false])
  v.close()
  v = open(pack, true)
  v.toggle(0)
  assert.deepEqual(v.marks(), [true, false, false])
  assert.match(v.note(), /until you close/)
  v.clear.click()
  assert.deepEqual(v.marks(), [false, false, false])
  v.close()
  v = open(pack)
  v.clear.click()
  assert.deepEqual(v.marks(), [false, false, false])
  assert.match(v.progress(), /0 \/ 3/)
  v.close()
  assert.deepEqual(stored, {})
  console.log('HTML filters, search, review marks, escaping and print mode passed.')
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
