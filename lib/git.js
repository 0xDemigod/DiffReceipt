'use strict'
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs/promises')
const path = require('node:path')
const { parsePatch, untracked } = require('./analyze')
const { hash, bounded, clean, scrub, LIMIT, MAX_FILES } = require('./util')
const run = promisify(execFile)
async function git(root, ...args) {
  try {
    const { stdout } = await run(
      'git',
      [
        '--no-pager',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotePath=true',
        '-c',
        'diff.submodule=short',
        ...args,
      ],
      {
        cwd: root,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer: LIMIT,
        timeout: 45000,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
    )
    return stdout
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('Git or the selected folder was not found.')
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw new Error('Git output exceeds 16 MiB. Split this review.')
    if (e.killed) throw new Error('Git timed out after 45 seconds.')
    throw new Error(
      'Git ' +
        args[0] +
        ' failed. Check the repository, revision and available history. CI needs fetch-depth: 0.',
    )
  }
}
async function resolve(root, value) {
  if (
    typeof value !== 'string' ||
    value.startsWith('-') ||
    /[\x00-\x20]/.test(value) ||
    value.length > 1024
  )
    throw new Error('Invalid revision.')
  return (await git(root, 'rev-parse', '--verify', '--end-of-options', value + '^{commit}'))
    .toString()
    .trim()
}
async function repository(cwd) {
  return fs.realpath((await git(cwd, 'rev-parse', '--show-toplevel')).toString().replace(/\r?\n$/, ''))
}
// linguist-generated in .gitattributes decides over the name of a file.
async function attributes(root, files) {
  const byPath = new Map(files.map((f) => [f.path, f]))
  const paths = [...byPath.keys()]
  // In parts, because Windows limits how long a command can be.
  for (let i = 0; i < paths.length; ) {
    const part = []
    for (let size = 0; i < paths.length && (!part.length || size + paths[i].length < 8000); i++) {
      part.push(paths[i])
      size += paths[i].length + 1
    }
    const out = (await git(root, 'check-attr', '-z', 'linguist-generated', '--', ...part)).toString().split('\0')
    for (let n = 0; n + 2 < out.length; n += 3) {
      const f = byPath.get(out[n])
      if (!f) continue
      if (['set', 'true'].includes(out[n + 2])) f.generated = true
      else if (['unset', 'false'].includes(out[n + 2])) delete f.generated
    }
  }
}
async function snapshot(root, opt = {}) {
  const mode = opt.mode || 'worktree'
  if (!['worktree', 'staged', 'range'].includes(mode))
    throw new Error('Use worktree, staged or range mode.')
  if (mode !== 'range' && opt.head) throw new Error('Use range mode with a head revision.')
  if (mode === 'range' && !opt.base) throw new Error('Range reviews need a base revision.')
  const checkout = await resolve(root, 'HEAD')
  const head = mode === 'range' ? await resolve(root, opt.head || 'HEAD') : checkout
  const reference = opt.base ? await resolve(root, opt.base) : checkout
  const base =
    mode === 'range' && !opt.direct
      ? (await git(root, 'merge-base', reference, head)).toString().trim()
      : reference
  const params = [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--binary',
    '--full-index',
    '--no-relative',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--find-renames',
    '--ignore-submodules=none',
    '--unified=3',
  ]
  if (mode === 'staged') params.push('--cached')
  params.push(base)
  if (mode === 'range') params.push(head)
  if (mode !== 'range' && (await git(root, 'ls-files', '--unmerged', '-z')).length)
    throw new Error('Resolve merge conflicts first.')
  const diff = await git(root, ...params, '--')
  const files = parsePatch(diff)
  let size = diff.length
  const fingerprint = [base, head, mode, hash(diff)]
  if (mode === 'worktree') {
    const names = (await git(root, 'ls-files', '--others', '--exclude-standard', '-z'))
      .toString()
      .split('\0')
      .filter(Boolean)
    if (names.length + files.length > MAX_FILES)
      throw new Error('Too many files. Ignore generated output or review a staged diff.')
    for (const name of names) {
      const full = path.join(root, name)
      const stat = await fs.lstat(full)
      if (!stat.isSymbolicLink() && !stat.isFile())
        throw new Error(
          'Cannot review a special file or nested repository. Use a separate repository or stage the change.',
        )
      bounded(size + stat.size)
      const buf = stat.isSymbolicLink()
        ? await fs.readlink(full, { encoding: 'buffer' })
        : await fs.readFile(full)
      bounded((size += buf.length))
      files.push(untracked(name, buf, stat.isSymbolicLink()))
      fingerprint.push(name, stat.mode, hash(buf))
    }
  }
  await attributes(root, files)
  let aligned = true
  if (mode !== 'worktree') {
    const dirty = await git(
      root,
      'status',
      '--porcelain=v1',
      '--untracked-files=normal',
      '--ignore-submodules=none',
      '-z',
    )
    aligned =
      mode === 'range'
        ? head === checkout && !dirty.length
        : !(
            await git(
              root,
              'diff',
              '--no-ext-diff',
              '--no-textconv',
              '--ignore-submodules=none',
              '--name-only',
              '-z',
              '--',
            )
          ).length && !(await git(root, 'ls-files', '--others', '--exclude-standard', '-z')).length
  }
  const note =
    mode === 'range' && base !== head
      ? scrub((await git(root, 'log', '-1', '--format=%s', head, '--')).toString().trim()).slice(0, 240)
      : ''
  return {
    name: clean(path.basename(root)),
    mode,
    base,
    head,
    digest: hash(JSON.stringify(fingerprint)),
    bytes: size,
    aligned,
    note,
    files,
  }
}
function patchSnapshot(input, name = 'Imported patch') {
  bounded(Buffer.byteLength(input))
  const files = parsePatch(input)
  if (!files.length) throw new Error('The supplied patch is empty.')
  return {
    name: clean(name),
    mode: 'patch',
    base: null,
    head: null,
    digest: hash(input),
    bytes: Buffer.byteLength(input),
    aligned: false,
    note: '',
    files,
  }
}
module.exports = { snapshot, patchSnapshot, repository }
