import fs from 'node:fs'
import fsExtra from 'fs-extra'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import isProductionAsset from '../shared/production-asset-filter.js'

let tempDir

afterEach(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('production asset copying', () => {
  it('excludes nested test/spec files regardless of extension and keeps legitimate assets', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'production-assets-'))
    const source = path.join(tempDir, 'source')
    const destination = path.join(tempDir, 'destination')
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(source, 'icon.svg'), '<svg />')
    fs.writeFileSync(path.join(source, 'nested', 'theme.test.css'), 'test')
    fs.writeFileSync(path.join(source, 'nested', 'fixture.spec.json'), '{}')
    fs.writeFileSync(path.join(source, 'nested', 'latest.testimony.txt'), 'keep')

    await fsExtra.copy(source, destination, { filter: isProductionAsset })

    expect(fs.existsSync(path.join(destination, 'icon.svg'))).toBe(true)
    expect(fs.existsSync(path.join(destination, 'nested', 'latest.testimony.txt'))).toBe(true)
    expect(fs.existsSync(path.join(destination, 'nested', 'theme.test.css'))).toBe(false)
    expect(fs.existsSync(path.join(destination, 'nested', 'fixture.spec.json'))).toBe(false)
  })
})
