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
