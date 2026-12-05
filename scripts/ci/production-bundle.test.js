import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import projectNaming from '../shared/project-names.cjs'

const root = path.resolve(import.meta.dirname, '../..')
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const { artifactPrefix } = projectNaming.getProjectNames(packageJson.name)
let tempDir

afterEach(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

function createWorkspace() {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'production-bundle-'))
  const workspace = path.join(tempDir, 'workspace')
  fs.mkdirSync(path.join(workspace, 'scripts', 'validate'), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'scripts', 'shared'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: packageJson.name, version: '1.0.0' }))
  fs.copyFileSync(path.join(root, 'scripts', 'shared', 'project-names.cjs'), path.join(workspace, 'scripts', 'shared', 'project-names.cjs'))
  fs.copyFileSync(path.join(root, 'scripts', 'validate', 'validate-production-bundle.mjs'), path.join(workspace, 'scripts', 'validate', 'validate-production-bundle.mjs'))
  for (const browser of ['chrome', 'firefox']) {
    const buildDir = path.join(workspace, 'dist', browser, `${artifactPrefix}-v1.0.0`)
    fs.mkdirSync(buildDir, { recursive: true })
    fs.writeFileSync(path.join(buildDir, 'background.js'), 'export const ready = true')
  }
  return workspace
}

function runValidator(workspace) {
  return spawnSync(process.execPath, ['scripts/validate/validate-production-bundle.mjs'], {
    cwd: workspace,
    encoding: 'utf8',
  })
}

describe('production bundle validation', () => {
  it.each([
    ['chrome', 'fixture.test.html'],
    ['firefox', 'fixture.spec.json'],
  ])('rejects nested non-JavaScript test/spec files in %s bundles', (browser, filename) => {
    const workspace = createWorkspace()
    const buildDir = path.join(workspace, 'dist', browser, `${artifactPrefix}-v1.0.0`)
    const nestedDir = path.join(buildDir, 'assets', 'nested')
    fs.mkdirSync(nestedDir, { recursive: true })
    fs.writeFileSync(path.join(nestedDir, filename), 'content is irrelevant')

    const result = runValidator(workspace)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${path.join(browser, `${artifactPrefix}-v1.0.0`, 'assets', 'nested', filename)}: test/spec file included`)
  })

  it('preserves existing JavaScript marker validation', () => {
    const workspace = createWorkspace()
    const buildDir = path.join(workspace, 'dist', 'chrome', `${artifactPrefix}-v1.0.0`)
    fs.writeFileSync(path.join(buildDir, 'background.js'), 'vi.mock("fixture")')

    const result = runValidator(workspace)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('background.js: vi.mock(')
  })
})
