'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const { keys } = require('./analyze')
const { checkCommands } = require('./checks')
const { bounded } = require('./util')
const NAME = '.diffreceipt.json'
const policies = ['none', 'failed', 'unverified', 'high']
function check(config, name) {
  const fail = (text) => {
    throw new Error(name + ': ' + text)
  }
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
  if (!object(config)) fail('Use a JSON object.')
  for (const k of Object.keys(config))
    if (!['paths', 'failOn', 'tests'].includes(k)) fail('Unknown key "' + k + '". Use paths, failOn or tests.')
  const { paths = {}, failOn, tests = [] } = config
  if (!object(paths)) fail('paths needs an object.')
  for (const [k, list] of Object.entries(paths)) {
    if (!keys.includes(k)) fail('Unknown signal "' + k + '" in paths. Use ' + keys.join(', ') + '.')
    if (!Array.isArray(list) || list.length > 200 || list.some((s) => typeof s !== 'string' || !s || s.length > 500))
      fail('paths.' + k + ' needs a list of file patterns.')
  }
  if (failOn !== undefined && !policies.includes(failOn)) fail('failOn must be ' + policies.join(', ') + '.')
  try {
    checkCommands(tests)
  } catch (e) {
    fail('tests: ' + e.message)
  }
  return { paths, failOn, tests }
}
// Reads the given file, or .diffreceipt.json in a project if there is one.
async function readConfig(root, file) {
  const full = file ? path.resolve(file) : path.join(root, NAME)
  let text
  try {
    const stat = await fs.stat(full)
    bounded(stat.size)
    text = await fs.readFile(full, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT' && !file) return null
    throw e.code === 'ENOENT' ? new Error('The config file was not found.') : e
  }
  let config
  try {
    config = JSON.parse(text)
  } catch {
    throw new Error(path.basename(full) + ' is not valid JSON.')
  }
  return check(config, path.basename(full))
}
module.exports = { readConfig }
