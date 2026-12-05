import path from 'node:path'

export default function isProductionAsset(source) {
  return !/\.(?:test|spec)\./i.test(path.basename(source))
}
