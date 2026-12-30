'use strict'
;(function () {
  const all = [...document.querySelectorAll('.row')]
  const get = (id) => document.getElementById(id)
  const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null
  const checked = (r) => r.querySelector('input').checked
  function filter() {
    const q = get('search').value.toLowerCase(),
      k = get('filter').value
    let visible = 0
    for (const r of all) {
      r.hidden =
        !(
          k === 'all' ||
          k === r.dataset.risk ||
          k === r.dataset.kind ||
          (k === 'pending' && !checked(r))
        ) || !r.querySelector('.filename').textContent.toLowerCase().includes(q)
      if (!r.hidden) visible++
    }
    get('empty').hidden = visible !== 0 || all.length === 0
    get('progress').textContent = all.filter(checked).length + ' / ' + all.length + ' reviewed'
  }
  document.addEventListener('input', filter)
  document.addEventListener('change', filter)
  get('print')?.addEventListener('click', () => window.print())
  // j and k go to the next and previous file on the screen, and x marks it as reviewed.
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input[type=search], select, textarea')) return
    const key = e.key.toLowerCase()
    if (!['j', 'k', 'x'].includes(key)) return
    const shown = all.filter((r) => !r.hidden)
    const at = shown.indexOf(document.activeElement.closest('.row'))
    if (key === 'x') {
      if (at < 0) return
      // In the list of unreviewed files, the marked one goes away. Stay at the same place then.
      shown[at].querySelector('input').click()
      if (shown[at].hidden) (shown[at + 1] || shown[at - 1])?.querySelector('summary').focus()
    } else {
      const next = key === 'j' ? shown[at + 1] : shown[at < 0 ? shown.length - 1 : at - 1]
      next?.querySelector('summary').focus()
    }
    e.preventDefault()
  })
  let pre = []
  window.addEventListener('beforeprint', () => {
    pre = all.map((r) => r.open)
    all.forEach((r) => {
      r.hidden = false
      r.open = true
    })
  })
  window.addEventListener('afterprint', () => {
    all.forEach((r, i) => {
      r.open = pre[i]
    })
    filter()
  })
  if (api) {
    for (const name of ['refresh', 'export'])
      get(name)?.addEventListener('click', () => api.postMessage({ type: name }))
    document
      .querySelectorAll('[data-open]')
      .forEach((b) =>
        b.addEventListener('click', () => api.postMessage({ type: 'open', index: b.dataset.open })),
      )
  }
})()
