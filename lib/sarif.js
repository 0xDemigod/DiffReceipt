'use strict'
// Turns a review into SARIF 2.1.0, with one run for each repository.
// Signals are hints and not findings, so the highest level is a warning.
const levels = { high: 'warning', medium: 'note' }
const uri = (path) => path.split('/').map(encodeURIComponent).join('/')
function result(f, s) {
  const old = s.line && s.side === 'old'
  return {
    ruleId: s.key,
    level: levels[s.level],
    // A line that was removed is not in the file any more, so only the text can name it.
    message: { text: s.title + (old ? ' (removed line ' + s.line + ')' : '') + '. ' + s.review },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: uri(f.path) },
          region: { startLine: s.line && !old ? s.line : Math.max(1, f.ranges[0]?.line || 1) },
        },
      },
    ],
    properties: { status: f.status, ...(s.line ? { line: s.line, side: s.side } : {}) },
  }
}
function sarif(p) {
  const several = p.repositories.length > 1
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: p.repositories.map((r, i) => {
      const signals = r.files.flatMap((f) => f.signals.map((s) => [f, s]))
      const rules = new Map(signals.map(([, s]) => [s.key, s]))
      return {
        tool: {
          driver: {
            name: p.tool,
            version: p.version,
            informationUri: 'https://github.com/uniqueopensource/DiffReceipt',
            rules: [...rules.values()].map((s) => ({
              id: s.key,
              shortDescription: { text: s.title },
              help: { text: s.review },
              defaultConfiguration: { level: levels[s.level] },
            })),
          },
        },
        // Keeps the results of several repositories apart in one upload.
        ...(several ? { automationDetails: { id: 'diffreceipt/' + (i + 1) + '-' + r.name + '/' } } : {}),
        columnKind: 'utf16CodeUnits',
        results: signals.map(([f, s]) => result(f, s)),
        properties: { status: r.status, digest: r.digest },
      }
    }),
  }
}
module.exports = { sarif }
