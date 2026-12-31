'use strict'
const { readFileSync } = require('node:fs')
const { randomBytes } = require('node:crypto')
const path = require('node:path')
const asset = (file) => readFileSync(path.join(__dirname, file), 'utf8')
const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const code = (s) =>
  '<code>' +
  escape(s)
    .replaceAll('|', '&#124;')
    .replaceAll('`', '&#96;')
    .replaceAll('@', '&#64;')
    .replace(/[[\]*_~\\]/g, (v) => '&#' + v.charCodeAt(0) + ';') +
  '</code>'
const status = (s) =>
  ({
    passed: 'Tests passed',
    failed: 'Check failed',
    unverified: 'Unverified',
    error: 'Could not start',
    cancelled: 'Cancelled',
    timeout: 'Timed out',
  })[s]
const short = (s) => s?.slice(0, 9)
const ref = (r) =>
  r.mode === 'patch'
    ? 'Imported patch'
    : short(r.base) +
      ' → ' +
      (r.mode === 'range' ? short(r.head) : r.mode === 'staged' ? 'staged' : 'working tree')
const delta = (f) => (f.binary ? 'Binary' : '+' + f.additions + ' −' + f.deletions)
const byRisk = (a, b) =>
  ['high', 'medium', 'low'].indexOf(a.risk) - ['high', 'medium', 'low'].indexOf(b.risk)
const ordered = (r) => r.files.map((f, i) => ({ ...f, i })).sort(byRisk)
const line = (s) => (s.line ? ' (' + s.side + ' L' + s.line + ')' : '')
const count = (c) =>
  c.tests
    ? c.tests.passed + ' passed · ' + c.tests.failed + ' failed · ' + c.tests.skipped + ' skipped' + (c.tests.flaky ? ' · ' + c.tests.flaky + ' flaky' : '')
    : 'No recognized test count'
const runInfo = (c) =>
  count(c) +
  ' · ' +
  (c.exitCode == null ? c.error || c.signal || status(c.state) : 'exit ' + c.exitCode) +
  ' · ' +
  c.durationMs +
  ' ms'
const groupTitle = (p, r, i) => (p.repositories.length > 1 ? i + 1 + '. ' + r.name : r.name)
function markdown(p) {
  const out = [
    '# DiffReceipt · ' + status(p.status),
    '',
    p.summary,
    '',
    p.stats.files +
      (p.stats.files === 1 ? ' file · ' : ' files · ') +
      delta(p.stats) +
      ' · ' +
      p.stats.high +
      ' high priority · ' +
      p.stats.commands +
      (p.stats.commands === 1 ? ' command' : ' commands'),
    '',
    '**Stated intent** ' + (p.intent ? code(p.intent) : 'No reason supplied.'),
    '',
  ]
  for (const [i, r] of p.repositories.entries()) {
    out.push('## ' + code(groupTitle(p, r, i)) + ' · ' + status(r.status), '', code(ref(r)), '')
    if (r.note) out.push('Latest commit message ' + code(r.note), '')
    if (r.gaps.length) out.push(...r.gaps.map((g) => '- ' + g), '')
    out.push('### Observed checks', '')
    if (!r.checks.length) out.push('None recorded.')
    for (const c of r.checks)
      out.push('- **' + status(c.state) + '** ' + code(c.command) + ' · ' + runInfo(c))
    out.push('', '### Review order', '')
    for (const f of ordered(r)) {
      out.push(
        '- **' +
          f.risk.toUpperCase() +
          '** ' +
          code(f.path) +
          (f.previous ? ' from ' + code(f.previous) : '') +
          ' · ' +
          f.status +
          (f.generated ? ' · generated' : '') +
          ' · ' +
          delta(f),
      )
      if (f.symbols.length) out.push('  - Added declarations ' + f.symbols.map(code).join(', '))
      for (const s of f.signals) out.push('  - ' + s.title + line(s) + '. ' + s.review)
    }
    out.push('', 'Snapshot ' + code(r.digest), '')
  }
  out.push('---', '', p.scope, '', 'DiffReceipt ' + p.version + ' · ' + p.createdAt)
  return out.join('\n') + '\n'
}
const badge = (state, text = status(state)) => `<span class="badge ${state}">${escape(text)}</span>`
const numbers = (f) =>
  f.binary
    ? 'Binary'
    : `<span class="plus">+${f.additions}</span> <span class="minus">−${f.deletions}</span>`
function fileRow(f, index, editor) {
  const signals = f.signals
    .map((s) => `<p><b>${escape(s.title + line(s))}</b> · ${escape(s.review)}</p>`)
    .join('')
  const ranges = f.ranges
    .map((h) =>
      h.count
        ? 'L' + h.line + (h.count > 1 ? '–' + (h.line + h.count - 1) : '')
        : 'removed at old L' + h.old,
    )
    .join(', ')
  return `<details class="row" data-risk="${f.risk}" data-kind="${f.kind}" ${f.risk === 'high' ? 'open' : ''}>
    <summary><span class="chev" aria-hidden="true"></span>${badge(f.risk, f.risk)}<span class="filename"><bdi>${escape(f.path)}</bdi>${f.generated ? ' <small>generated</small>' : ''}</span>
    <span class="change">${f.status}</span><span class="delta">${numbers(f)}</span></summary>
    <div class="notes">
    ${f.previous ? '<p>From <code>' + escape(f.previous) + '</code></p>' : ''}
    ${signals || '<p>No specific rule matched. Review the changed behavior and its tests.</p>'}
    ${f.symbols.length ? '<p>Added declarations · <code>' + f.symbols.map(escape).join(', ') + '</code></p>' : ''}
    ${ranges ? '<p class="meta">' + f.hunks + ' change block' + (f.hunks === 1 ? '' : 's') + ' · ' + ranges + (f.hunks > 40 ? ' …' : '') + '</p>' : ''}
    <div class="buttons"><label><input type="checkbox"> Reviewed</label>
    ${editor && f.status !== 'deleted' && !f.binary ? `<button data-open="${index}/${f.i}">Open file ↗</button>` : ''}</div>
    </div></details>`
}
function html(p, { editor = false } = {}) {
  const nonce = randomBytes(18).toString('base64')
  const repos = p.repositories
    .map(
      (r, i) => `<section class="repository">
    <div class="repoHead"><h2>${escape(groupTitle(p, r, i))}</h2><code>${escape(ref(r))}</code>${badge(r.status)}</div>
    ${r.note ? '<p class="meta">Latest commit · ' + escape(r.note) + '</p>' : ''}
    <div class="evidence"><h3>Test evidence</h3>
    ${r.checks.map((c) => `<div class="command"><code>${escape(c.command)}</code>${badge(c.state)}<div class="meta">${escape(runInfo(c))} · ${escape(c.startedAt)}</div></div>`).join('')}
    ${r.gaps.map((g) => '<p class="gap">' + escape(g) + '</p>').join('')}
    </div>
    <div class="files">${
      ordered(r)
        .map((f) => fileRow(f, i, editor))
        .join('') || '<p>No changed files.</p>'
    }</div>
    <details class="identity"><summary>Snapshot · ${short(r.digest)}</summary><p>SHA-256 <code>${r.digest}</code></p>
    ${r.base ? `<p>Base <code>${r.base}</code></p><p>${r.mode === 'range' ? 'Head' : 'Checked out'} <code>${r.head}</code></p>` : ''}
    <p>${r.bytes} bytes · ${r.mode}</p></details></section>`,
    )
    .join('')
  const stats = p.stats
  const icon = readFileSync(path.join(__dirname, 'icon.png')).toString('base64')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>DiffReceipt · ${status(p.status)} · ${short(p.digest)}</title>
    <style nonce="${nonce}">${asset('report.css')}</style></head><body data-digest="${p.digest}">
    <main><header><img src="data:image/png;base64,${icon}" alt="" width="36" height="36"><b>DiffReceipt</b>
    <span class="meta id">/ ${short(p.digest)}</span><div class="tools">${editor ? '<button id="refresh">Refresh</button><button id="export">Export pack</button>' : '<button id="print">Print / PDF</button>'}</div></header>
    <div class="intro"><div class="kicker">Change review &nbsp; / &nbsp; ${p.createdAt.slice(0, 16).replace('T', ' ')} UTC</div>
    <h1>${escape(p.intent || 'No reason supplied')}</h1>
    <p class="meta">${p.intent ? 'Stated intent · ' : ''}${escape(p.summary)}</p></div>
    <div class="stats"><div><span>Changed files</span><strong>${stats.files}</strong><small>${numbers(stats)}</small></div>
    <div><span>High priority</span><strong>${stats.high}</strong><small>${stats.medium} medium</small></div>
    <div><span>Tests reported</span><strong>${stats.passed}</strong><small>passed · ${stats.failed} failed · ${stats.skipped} skipped</small></div>
    <div><span>Evidence</span>${badge(p.status)}<small>${stats.commands} command${stats.commands === 1 ? '' : 's'}</small></div></div>
    <div class="bar"><h2>Review queue</h2><span id="progress" class="meta" aria-live="polite">0 / ${stats.files} reviewed</span><button id="clear" disabled>Clear marks</button><span class="spacer"></span>
    <input type="search" id="search" aria-label="Filter file paths" placeholder="Find a file…">
    <select aria-label="Filter by priority" id="filter"><option value="all">All files</option><option value="high">High priority</option><option value="medium">Medium priority</option><option value="low">Low priority</option><option value="test">Test files</option><option value="pending">Unreviewed</option></select></div>
    <p class="meta keys">Keys · <kbd>j</kbd> next file · <kbd>k</kbd> previous file · <kbd>x</kbd> mark as reviewed · <kbd>Enter</kbd> open or close</p>
    <p id="empty" hidden>No files match your filters.</p>${repos}
    <footer>${escape(p.scope)} <span id="kept">Review marks last until you close or refresh this view.</span><br>DiffReceipt ${p.version} · UniqueOSS</footer></main>
    <script nonce="${nonce}">${asset('report.js')}</script></body></html>`
}
module.exports = { markdown, html }
