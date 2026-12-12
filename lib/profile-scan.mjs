/**
 * Read-only scan of the running profile and the installed Harness.
 *
 * Everything here is filesystem evidence: the profile manifest, the resolved
 * package directories, each bundle's loader patch, and the preset files those
 * patches declare. Nothing is executed and nothing is written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parsePatch } from './patch.mjs'

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
function exists(file) {
  try {
    return fs.existsSync(file)
  } catch {
    return false
  }
}
function statOrNull(file) {
  try {
    return fs.statSync(file)
  } catch {
    return null
  }
}
function realpath(dir) {
  try {
    return fs.realpathSync(dir)
  } catch {
    return null
  }
}

/**
 * Resolve a package name to its directory: profile-installed first, then the
 * installation's own packages (the Harness resolves those too).
 * @param {string} name
 * @param {string} profileDir
 * @param {string} packagesRoot directory that holds the `@deepseek-ai/*` packages
 */
function resolvePackage(name, profileDir, packagesRoot) {
  const candidates = [path.join(profileDir, 'node_modules', name)]
  if (name.startsWith('@deepseek-ai/')) candidates.push(path.join(packagesRoot, name.slice('@deepseek-ai/'.length)))
  else if (!name.includes('/')) candidates.push(path.join(packagesRoot, name))
  for (const dir of candidates) {
    if (exists(path.join(dir, 'package.json'))) return { dir, scope: dir.startsWith(profileDir) ? 'profile' : 'install' }
  }
  return null
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return []
  }
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name)
  } catch {
    return []
  }
}

/**
 * Map skill name -> owning package.
 *
 * Skill providers keep their files in several layouts, so this walks each
 * installed package a bounded way and records any directory that contains a
 * SKILL.md, using the directory name as the skill id:
 *   <pkg>/skills/<id>/SKILL.md      (dsh-agent-preset)
 *   <pkg>/assets/<id>/SKILL.md      (dsh-skill-office)
 *   <pkg>/src/host/skills/<id>/...  (ds-bot)
 */
function findSkillOwners({ profileDir, packagesRoot }) {
  const owners = new Map()
  const skip = new Set(['node_modules', '.git', 'dist', 'lib', 'locale', '.pnpm', 'coverage', 'test', 'tests'])
  const packageNames = new Set()

  for (const root of [path.join(profileDir, 'node_modules'), packagesRoot]) {
    for (const scope of listDirs(root)) {
      if (!scope.startsWith('@')) {
        packageNames.add(scope)
        continue
      }
      for (const pkg of listDirs(path.join(root, scope))) packageNames.add(`${scope}/${pkg}`)
    }
  }

  const walk = (dir, depth) => {
    if (depth > 4) return
    for (const entry of listDirs(dir)) {
      if (skip.has(entry)) continue
      const child = path.join(dir, entry)
      if (exists(path.join(child, 'SKILL.md')) && !owners.has(entry)) owners.set(entry, currentPackage)
      walk(child, depth + 1)
    }
  }

  let currentPackage = null
  for (const name of [...packageNames].sort()) {
    const resolved = resolvePackage(name, profileDir, packagesRoot)
    if (!resolved) continue
    currentPackage = name
    walk(resolved.dir, 0)
  }
  return owners
}

/**
 * @param {{profileDir: string, installDir: string}} options
 */
export function scanProfile({ profileDir, installDir }) {
  const harnessPkg = readJson(path.join(installDir, 'package.json')) ?? {}
  const profilePkg = readJson(path.join(profileDir, 'package.json')) ?? {}
  const packagesRoot = path.dirname(installDir)
  const bundles = profilePkg.dsh?.profile?.bundles ?? []
  const dependencies = profilePkg.dependencies ?? {}

  const packages = []
  const seen = new Set()
  const names = [...new Set([...bundles, ...Object.keys(dependencies)])].sort()

  for (const name of names) {
    if (seen.has(name)) continue
    seen.add(name)
    const spec = dependencies[name] ?? 'bundle'
    const resolved = resolvePackage(name, profileDir, packagesRoot)
    const manifest = resolved ? (readJson(path.join(resolved.dir, 'package.json')) ?? {}) : null
    let patchText = null
    const patchRel = manifest?.dsh?.bundle?.patch
    if (resolved && patchRel) {
      try {
        patchText = fs.readFileSync(path.join(resolved.dir, patchRel), 'utf8')
      } catch {
        patchText = null
      }
    }
    const parsed = patchText ? parsePatch(patchText) : { rows: [], presets: [] }

    // Presets may also be shipped as presets/*.patch.yml.
    const presetDir = resolved ? path.join(resolved.dir, 'presets') : null
    const presetFiles = presetDir ? listFiles(presetDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')) : []
    const filePresets = []
    for (const file of presetFiles) {
      try {
        const parsedFile = parsePatch(fs.readFileSync(path.join(presetDir, file), 'utf8'))
        for (const preset of parsedFile.presets) filePresets.push({ ...preset, file: `presets/${file}` })
      } catch {
        // an unreadable preset file is reported as absent, not guessed
      }
    }

    packages.push({
      name,
      version: manifest?.version ?? null,
      description: manifest?.description ?? null,
      installSpec: spec,
      installType: typeof spec === 'string' && spec.startsWith('link' + ':') ? 'link' : 'registry',
      scope: resolved?.scope ?? 'unresolved',
      dir: resolved?.dir ?? null,
      realDir: resolved ? realpath(resolved.dir) : null,
      isBundle: bundles.includes(name),
      hasPatch: Boolean(patchText),
      provides: parsed.rows,
      presets: [...parsed.presets.map((p) => ({ ...p, file: patchRel ?? null })), ...filePresets],
      readable: Boolean(manifest),
    })
  }

  return {
    harness: {
      version: harnessPkg.version ?? null,
      name: harnessPkg.name ?? null,
      installDir,
      // False means the install directory could not be read as a package: the
      // scan would silently build a ledger with no plugin, preset or harness
      // version. Callers must refuse to write in that case.
      readable: Boolean(harnessPkg.version || harnessPkg.name),
      packageCount: packages.length,
      resolvedCount: packages.filter((pkg) => pkg.readable).length,
    },
    profile: {
      dir: profileDir,
      name: profilePkg.name ?? null,
      bundles,
      dependencies: Object.keys(dependencies).sort(),
    },
    packages,
    skillOwners: Object.fromEntries([...findSkillOwners({ profileDir, packagesRoot })].sort()),
  }
}

