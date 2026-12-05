// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { analyzeTableRegions, enrichBlocksWithTableMetadata } from './TableRegionAnalyzer.js'

function makeRegion(type, { id = 'p1-r0', blockIds = [], boundingBox = { x: 40, y: 100, width: 300, height: 100 }, metadata = {} } = {}) {
  return {
    id,
    type,
    boundingBox,
    childRegionIds: [],
    blockIds,
    metadata: {
      lineCount: 2,
      fontSize: 12,
      gapThreshold: 36,
      ...metadata
    }
  }
}

function makeLine(y, { regionId = null, items = [], fontSize = 12, direction = 'ltr', x = 40, width = 200 } = {}) {
  return {
    text: items.map((i) => i.text).join(' '),
    boundingBox: { x, y, width, height: fontSize },
    fontSize,
    direction,
    items,
    regionId
  }
}

function makeItem(text, x, width = 60) {
  return {
    text,
    x,
    right: x + width,
    width,
    height: 12,
    fontSize: 12
  }
}

function makeStructuredCell(overrides = {}) {
  return {
    id: 'structured-cell-0',
    cellId: 'structured-cell-0',
    regionId: 'p1-r0',
    rowIndex: 0,
    columnIndex: 0,
    rowSpan: 2,
    colSpan: 1,
    spanType: 'merged',
    role: 'value',
    text: 'Revenue',
    boundingBox: { x: 40, y: 100, width: 80, height: 20 },
    sourceReferences: {
      blockIds: ['b1'],
      lineIds: [],
      sourceLineIndices: [0],
      sourceItemIndices: [0],
      sourceRegionId: 'p1-r0',
      sourceRegionType: 'table',
      groupId: null,
      groupRegionIds: []
    },
    spanCandidate: true,
    estimatedRowSpan: 2,
    estimatedColSpan: 1,
    confidence: 0.92,
    ...overrides
  }
}

describe('TableRegionAnalyzer', () => {
  describe('adds table metadata only to table regions', () => {
    it('adds table metadata to table region', () => {
      const regions = [makeRegion('table')]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.table).toBeDefined()
      expect(result[0].metadata.table.columnCount).toBe(0)
      expect(result[0].metadata.table.rowCount).toBe(0)
      expect(result[0].metadata.table.hasMergedCells).toBe(false)
      expect(result[0].metadata.table.hasMultiLevelHeaders).toBe(false)
      expect(result[0].metadata.table.columns).toEqual([])
      expect(result[0].metadata.table.rows).toEqual([])
      expect(result[0].metadata.table.cells).toEqual([])
    })
  })

  describe('does not add table metadata to non-table regions', () => {
    it('preserves paragraph region unchanged', () => {
      const regions = [makeRegion('paragraph')]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.table).toBeUndefined()
      expect(result[0].type).toBe('paragraph')
    })

    it('preserves heading region unchanged', () => {
      const regions = [makeRegion('heading')]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.table).toBeUndefined()
      expect(result[0].type).toBe('heading')
    })

    it('preserves list region unchanged', () => {
      const regions = [makeRegion('list')]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.table).toBeUndefined()
      expect(result[0].type).toBe('list')
    })

    it('preserves unknown region unchanged', () => {
      const regions = [makeRegion('unknown')]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.table).toBeUndefined()
      expect(result[0].type).toBe('unknown')
    })
  })

  describe('preserves existing metadata', () => {
    it('keeps original metadata fields', () => {
      const regions = [makeRegion('table', {
        metadata: {
          lineCount: 5,
          fontSize: 14,
          gapThreshold: 42,
          dominantBlockRole: 'table-cell',
          hasStructuredBlocks: true
        }
      })]

      const result = analyzeTableRegions(regions, [], [])

      expect(result[0].metadata.lineCount).toBe(5)
      expect(result[0].metadata.fontSize).toBe(14)
      expect(result[0].metadata.gapThreshold).toBe(42)
      expect(result[0].metadata.dominantBlockRole).toBe('table-cell')
      expect(result[0].metadata.hasStructuredBlocks).toBe(true)
      expect(result[0].metadata.table).toBeDefined()
    })
  })

  describe('canonical structured metadata enrichment', () => {
    it('prefers canonical structured cells over legacy table cells and preserves structured metadata', () => {
      const structuredCell = makeStructuredCell()
      const legacyCell = {
        cellId: 'legacy-cell-0',
        rowIndex: 0,
        columnIndex: 0,
        text: 'Legacy Revenue',
        boundingBox: { x: 40, y: 100, width: 80, height: 20 },
        sourceLineIndex: 0,
        sourceItemIndex: 0,
        spanCandidate: false,
        estimatedColSpan: 1
      }

      const blocks = [{
        id: 'b1',
        text: 'Revenue 12.5B',
        lines: [{
          text: 'Revenue 12.5B',
          boundingBox: { x: 40, y: 100, width: 200, height: 20 },
          items: [
            { text: 'Revenue', x: 40, right: 120, width: 80, height: 20 },
            { text: '12.5B', x: 160, right: 200, width: 40, height: 20 }
          ]
        }]
      }]

      const pageLayout = {
        lines: [{
          text: 'Revenue 12.5B',
          boundingBox: { x: 40, y: 100, width: 200, height: 20 },
          items: blocks[0].lines[0].items
        }],
        regions: [makeRegion('table', {
          metadata: {
            table: {
              cells: [legacyCell]
            }
          }
        })],
        metadata: {
          structured: {
            regions: [{
              id: 'p1-r0',
              cells: [structuredCell]
            }]
          }
        }
      }

      const result = enrichBlocksWithTableMetadata(blocks, pageLayout)
      const item = result[0].lines[0].items[0]

      expect(item.cellId).toBe(structuredCell.cellId)
      expect(item.rowIndex).toBe(structuredCell.rowIndex)
      expect(item.columnIndex).toBe(structuredCell.columnIndex)
      expect(item.rowSpan).toBe(structuredCell.rowSpan)
      expect(item.colSpan).toBe(structuredCell.colSpan)
      expect(item.spanType).toBe(structuredCell.spanType)
      expect(item.role).toBe(structuredCell.role)
      expect(item.boundingBox).toEqual(structuredCell.boundingBox)
      expect(item.sourceReferences).toBe(structuredCell.sourceReferences)
      expect(item.structuredCell).toBe(structuredCell)
      expect(item.structuredCell).not.toBe(legacyCell)
    })
  })

  describe('does not mutate input', () => {
    it('original regions remain unchanged', () => {
      const regions = [makeRegion('table')]
      const originalMetadata = { ...regions[0].metadata }

      analyzeTableRegions(regions, [], [])

      expect(regions[0].metadata).toEqual(originalMetadata)
      expect(regions[0].metadata.table).toBeUndefined()
    })
  })

  describe('returns frozen regions and frozen table arrays', () => {
    it('freezes regions array', () => {
      const regions = [makeRegion('table')]

      const result = analyzeTableRegions(regions, [], [])

      expect(Object.isFrozen(result)).toBe(true)
      expect(Object.isFrozen(result[0])).toBe(true)
      expect(Object.isFrozen(result[0].metadata)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.columns)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.rows)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.cells)).toBe(true)
    })

    it('freezes non-table regions', () => {
      const regions = [makeRegion('paragraph')]

      const result = analyzeTableRegions(regions, [], [])

      expect(Object.isFrozen(result)).toBe(true)
      expect(Object.isFrozen(result[0])).toBe(true)
    })
  })

  describe('empty input returns frozen empty array', () => {
    it('returns empty frozen array for empty regions', () => {
      const result = analyzeTableRegions([], [], [])

      expect(result).toEqual([])
      expect(Object.isFrozen(result)).toBe(true)
    })

    it('returns empty frozen array for no arguments', () => {
      const result = analyzeTableRegions()

      expect(result).toEqual([])
      expect(Object.isFrozen(result)).toBe(true)
    })
  })

  describe('mixed region types', () => {
    it('enriches only table regions in mixed array', () => {
      const regions = [
        makeRegion('paragraph', { id: 'p1-r0' }),
        makeRegion('table', { id: 'p1-r1' }),
        makeRegion('heading', { id: 'p1-r2' }),
        makeRegion('table', { id: 'p1-r3' })
      ]

      const result = analyzeTableRegions(regions, [], [])

      expect(result).toHaveLength(4)
      expect(result[0].metadata.table).toBeUndefined()
      expect(result[1].metadata.table).toBeDefined()
      expect(result[2].metadata.table).toBeUndefined()
      expect(result[3].metadata.table).toBeDefined()
    })
  })

  describe('table metadata structure', () => {
    it('has correct field types', () => {
      const regions = [makeRegion('table')]

      const result = analyzeTableRegions(regions, [], [])

      const table = result[0].metadata.table
      expect(typeof table.columnCount).toBe('number')
      expect(typeof table.rowCount).toBe('number')
      expect(typeof table.hasMergedCells).toBe('boolean')
      expect(typeof table.hasMultiLevelHeaders).toBe('boolean')
      expect(Array.isArray(table.columns)).toBe(true)
      expect(Array.isArray(table.rows)).toBe(true)
      expect(Array.isArray(table.cells)).toBe(true)
      expect(table.grid).toBeDefined()
      expect(Array.isArray(table.grid.rows)).toBe(true)
      expect(Array.isArray(table.grid.columns)).toBe(true)
      expect(Array.isArray(table.grid.occupancy)).toBe(true)
    })
  })

  describe('column detection', () => {
    it('detects 2-column table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Value', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Age', 40), makeItem('25', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(2)
      expect(result[0].metadata.table.columns).toHaveLength(2)
      expect(result[0].metadata.table.columns[0].x).toBe(40)
      expect(result[0].metadata.table.columns[1].x).toBe(180)
    })

    it('detects 3-column table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 160), makeItem('City', 280)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 160), makeItem('NYC', 280)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 40), makeItem('25', 160), makeItem('LA', 280)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(3)
      expect(result[0].metadata.table.columns).toHaveLength(3)
    })

    it('detects columns from irregular rows with missing cells', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 160), makeItem('City', 280)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('NYC', 280)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(3)
      expect(result[0].metadata.table.columns).toHaveLength(3)
    })

    it('detects columns from merged header', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 120)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 180)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(2)
      expect(result[0].metadata.table.columns).toHaveLength(2)
    })

    it('falls back to empty columns when all items same x', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Line 1', 40), makeItem('text', 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Line 2', 40), makeItem('text', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(0)
      expect(result[0].metadata.table.columns).toEqual([])
    })

    it('falls back to empty columns for single-line table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Value', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(0)
      expect(result[0].metadata.table.columns).toEqual([])
    })

    it('RTL table detects visual columns left-to-right', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('שם', 40), makeItem('ערך', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(2)
      expect(result[0].metadata.table.columns[0].x).toBe(40)
      expect(result[0].metadata.table.columns[1].x).toBe(180)
    })

    it('numeric column align becomes right', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('123', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Age', 40), makeItem('456', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columns[1].align).toBe('right')
    })

    it('non-numeric column align becomes left', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Alice', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Age', 40), makeItem('Bob', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columns[1].align).toBe('left')
    })

    it('non-table regions are unchanged', () => {
      const region = makeRegion('paragraph')
      const lines = [
        makeLine(100, {
          items: [makeItem('Text', 40), makeItem('here', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table).toBeUndefined()
    })
  })

  describe('row detection', () => {
    it('detects 2-row table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Value', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(2)
      expect(result[0].metadata.table.rows).toHaveLength(2)
      expect(result[0].metadata.table.rows[0].y).toBe(100)
      expect(result[0].metadata.table.rows[1].y).toBe(120)
    })

    it('detects 3-row table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 160)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 160)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 40), makeItem('25', 160)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(3)
      expect(result[0].metadata.table.rows).toHaveLength(3)
    })

    it('handles irregular row heights', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          fontSize: 14,
          items: [makeItem('Header', 40)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          fontSize: 12,
          items: [makeItem('Data', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(2)
      expect(result[0].metadata.table.rows[0].height).toBe(14)
      expect(result[0].metadata.table.rows[1].height).toBe(12)
    })

    it('close but non-overlapping lines remain separate rows', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 50 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40)]
        }),
        makeLine(115, {
          regionId: 'p1-r0',
          items: [makeItem('B', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(2)
      expect(result[0].metadata.table.rows[0].lineIndices).toEqual([0])
      expect(result[0].metadata.table.rows[1].lineIndices).toEqual([1])
    })

    it('falls back to empty rows for single-line table', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Value', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(0)
      expect(result[0].metadata.table.rows).toEqual([])
    })

    it('falls back to empty rows when all lines same y', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(0)
      expect(result[0].metadata.table.rows).toEqual([])
    })

    it('falls back to empty rows for empty region', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 60 }
      })

      const result = analyzeTableRegions([region], [], [])

      expect(result[0].metadata.table.rowCount).toBe(0)
      expect(result[0].metadata.table.rows).toEqual([])
    })

    it('rows and columns both present', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(2)
      expect(result[0].metadata.table.rowCount).toBe(2)
      expect(result[0].metadata.table.columns).toHaveLength(2)
      expect(result[0].metadata.table.rows).toHaveLength(2)
    })

    it('non-table regions are unchanged for rows', () => {
      const region = makeRegion('paragraph')
      const lines = [
        makeLine(100, {
          items: [makeItem('Text', 40)]
        }),
        makeLine(120, {
          items: [makeItem('More', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table).toBeUndefined()
    })

    it('row objects are frozen', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(Object.isFrozen(result[0].metadata.table.rows)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.rows[0])).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.rows[0].lineIndices)).toBe(true)
    })

    it('rows have correct structure', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('B', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const row = result[0].metadata.table.rows[0]
      expect(typeof row.index).toBe('number')
      expect(typeof row.y).toBe('number')
      expect(typeof row.height).toBe('number')
      expect(Array.isArray(row.lineIndices)).toBe(true)
      expect(typeof row.lineCount).toBe('number')
    })

    it('row.index is visual order, row.lineIndices is original input index', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 80 }
      })
      const lines = [
        makeLine(999, { items: [makeItem('skip', 40)] }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Second', 40)]
        }),
        makeLine(999, { items: [makeItem('skip', 40)] }),
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('First', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.rowCount).toBe(2)
      expect(result[0].metadata.table.rows[0].index).toBe(0)
      expect(result[0].metadata.table.rows[0].lineIndices).toEqual([3])
      expect(result[0].metadata.table.rows[1].index).toBe(1)
      expect(result[0].metadata.table.rows[1].lineIndices).toEqual([1])
    })
  })

  describe('cell mapping', () => {
    it('maps 2x2 table correctly', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toHaveLength(4)
      expect(result[0].metadata.table.cells[0].rowIndex).toBe(0)
      expect(result[0].metadata.table.cells[0].columnIndex).toBe(0)
      expect(result[0].metadata.table.cells[0].text).toBe('Name')
      expect(result[0].metadata.table.cells[1].rowIndex).toBe(0)
      expect(result[0].metadata.table.cells[1].columnIndex).toBe(1)
      expect(result[0].metadata.table.cells[1].text).toBe('Age')
      expect(result[0].metadata.table.cells[2].rowIndex).toBe(1)
      expect(result[0].metadata.table.cells[2].columnIndex).toBe(0)
      expect(result[0].metadata.table.cells[2].text).toBe('Alice')
      expect(result[0].metadata.table.cells[3].rowIndex).toBe(1)
      expect(result[0].metadata.table.cells[3].columnIndex).toBe(1)
      expect(result[0].metadata.table.cells[3].text).toBe('30')
    })

    it('maps 3-column table correctly', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 160), makeItem('City', 280)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40), makeItem('30', 160), makeItem('NYC', 280)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 40), makeItem('25', 160), makeItem('LA', 280)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toHaveLength(9)
    })

    it('omits missing cells in irregular rows', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40), makeItem('Age', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toHaveLength(3)
    })

    it('maps incomplete row without creating extra columns', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 40, 60), makeItem('25', 180, 60)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('Charlie', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.columnCount).toBe(2)
      expect(result[0].metadata.table.cells).toHaveLength(7)
      expect(result[0].metadata.table.cells.filter((c) => c.rowIndex === 3)).toHaveLength(1)
      expect(result[0].metadata.table.cells.filter((c) => c.rowIndex === 3)[0].columnIndex).toBe(0)
    })

    it('sets spanCandidate true for wide items', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('X', 40, 40), makeItem('Y', 200, 40), makeItem('Z', 360, 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Wide', 40, 150), makeItem('B', 200, 40), makeItem('D', 360, 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const wideCell = result[0].metadata.table.cells.find((c) => c.text === 'Wide')
      expect(wideCell).toBeDefined()
      expect(wideCell.spanCandidate).toBe(true)
    })

    it('sets spanCandidate false for normal items', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells.every((c) => c.spanCandidate === false)).toBe(true)
    })

    it('RTL table maps by x-position', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('שם', 40), makeItem('ערך', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('Alice', 40), makeItem('30', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toHaveLength(4)
      expect(result[0].metadata.table.cells[0].columnIndex).toBe(0)
      expect(result[0].metadata.table.cells[1].columnIndex).toBe(1)
    })

    it('falls back to empty cells for empty columns', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('B', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toEqual([])
    })

    it('falls back to empty cells for empty rows', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells).toEqual([])
    })

    it('non-table regions have no cells', () => {
      const region = makeRegion('paragraph')
      const lines = [
        makeLine(100, {
          items: [makeItem('Text', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table).toBeUndefined()
    })

    it('cell objects are frozen', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(Object.isFrozen(result[0].metadata.table.cells)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.cells[0])).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.cells[0].boundingBox)).toBe(true)
    })

    it('cell has correct structure', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const cell = result[0].metadata.table.cells[0]
      expect(typeof cell.rowIndex).toBe('number')
      expect(typeof cell.columnIndex).toBe('number')
      expect(typeof cell.text).toBe('string')
      expect(typeof cell.boundingBox).toBe('object')
      expect(typeof cell.sourceLineIndex).toBe('number')
      expect(typeof cell.sourceItemIndex).toBe('number')
      expect(typeof cell.spanCandidate).toBe('boolean')
      expect(typeof cell.colSpanCandidate).toBe('boolean')
      expect(typeof cell.estimatedColSpan).toBe('number')
    })
  })

  describe('colSpan candidate detection', () => {
    it('normal cells have colSpanCandidate false and estimatedColSpan 1', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells.every((c) => c.colSpanCandidate === false)).toBe(true)
      expect(result[0].metadata.table.cells.every((c) => c.estimatedColSpan === 1)).toBe(true)
    })

    it('wide header crossing next column with missing neighbor sets colSpanCandidate true', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const headerCell = result[0].metadata.table.cells.find((c) => c.text === 'Personal Info')
      expect(headerCell).toBeDefined()
      expect(headerCell.colSpanCandidate).toBe(true)
      expect(headerCell.estimatedColSpan).toBe(2)
      expect(result[0].metadata.table.hasSpanCandidates).toBe(true)
    })

    it('wide cell with neighbor present sets colSpanCandidate false', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Wide', 40, 180), makeItem('Neighbor', 200, 60)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const wideCell = result[0].metadata.table.cells.find((c) => c.text === 'Wide')
      expect(wideCell).toBeDefined()
      expect(wideCell.colSpanCandidate).toBe(false)
      expect(result[0].metadata.table.hasSpanCandidates).toBe(false)
    })

    it('wide cell not crossing next column sets colSpanCandidate false', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Wide', 40, 120), makeItem('B', 200, 60)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const wideCell = result[0].metadata.table.cells.find((c) => c.text === 'Wide')
      expect(wideCell).toBeDefined()
      expect(wideCell.colSpanCandidate).toBe(false)
    })

    it('missing neighbor but normal width sets colSpanCandidate false', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('E', 40, 60), makeItem('F', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const cellC = result[0].metadata.table.cells.find((c) => c.text === 'C')
      expect(cellC).toBeDefined()
      expect(cellC.colSpanCandidate).toBe(false)
    })

    it('RTL table uses same x-based visual column logic', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('כותרת רחבה', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('שם', 40, 60), makeItem('גיל', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('Alice', 40, 60), makeItem('30', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      const headerCell = result[0].metadata.table.cells.find((c) => c.text === 'כותרת רחבה')
      expect(headerCell).toBeDefined()
      expect(headerCell.colSpanCandidate).toBe(true)
      expect(headerCell.estimatedColSpan).toBe(2)
    })

    it('table.hasSpanCandidates true only when candidate exists', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.hasSpanCandidates).toBe(false)
    })

    it('table.hasMergedCells remains false', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.hasMergedCells).toBe(false)
    })

    it('colSpanCandidate and estimatedColSpan are frozen', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(Object.isFrozen(result[0].metadata.table.cells)).toBe(true)
      expect(Object.isFrozen(result[0].metadata.table.cells[0])).toBe(true)
    })

    it('cell has cellId field', () => {
      const region = makeRegion('table', {
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])

      expect(result[0].metadata.table.cells[0].cellId).toBe('p1-r0-r0-c0-i0')
      expect(result[0].metadata.table.cells[1].cellId).toBe('p1-r0-r0-c1-i1')
      expect(result[0].metadata.table.cells[2].cellId).toBe('p1-r0-r1-c0-i0')
      expect(result[0].metadata.table.cells[3].cellId).toBe('p1-r0-r1-c1-i1')
    })
  })

  describe('fixture: simple 2x2 table', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      expect(table.rowCount).toBe(2)
      expect(table.cells).toHaveLength(4)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)

      const cellIds = table.cells.map((c) => c.cellId)
      expect(cellIds).toEqual([
        'p1-r0-r0-c0-i0',
        'p1-r0-r0-c1-i1',
        'p1-r0-r1-c0-i0',
        'p1-r0-r1-c1-i1'
      ])
    })
  })

  describe('fixture: 3-column table', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 160, 60), makeItem('City', 280, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 160, 60), makeItem('NYC', 280, 60)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 40, 60), makeItem('25', 160, 60), makeItem('LA', 280, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(3)
      expect(table.rowCount).toBe(3)
      expect(table.cells).toHaveLength(9)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('fixture: irregular row with missing cells', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      expect(table.rowCount).toBe(2)
      expect(table.cells).toHaveLength(3)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('fixture: merged-header candidate', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      expect(table.rowCount).toBe(3)
      expect(table.cells).toHaveLength(5)
      expect(table.hasSpanCandidates).toBe(true)
      expect(table.hasMergedCells).toBe(false)

      const headerCell = table.cells.find((c) => c.text === 'Personal Info')
      expect(headerCell.colSpanCandidate).toBe(true)
      expect(headerCell.estimatedColSpan).toBe(2)
    })
  })

  describe('fixture: RTL table', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('שם', 40, 60), makeItem('ערך', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          direction: 'rtl',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      expect(table.rowCount).toBe(2)
      expect(table.cells).toHaveLength(4)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('fixture: numeric column alignment', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('123', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Age', 40, 60), makeItem('456', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      expect(table.rowCount).toBe(2)
      expect(table.cells).toHaveLength(4)
      expect(table.columns[1].align).toBe('right')
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('fixture: single-line fallback', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(0)
      expect(table.rowCount).toBe(0)
      expect(table.cells).toHaveLength(0)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('fixture: same-x fallback', () => {
    it('produces stable metadata', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(0)
      expect(table.rowCount).toBe(2)
      expect(table.cells).toHaveLength(0)
      expect(table.hasSpanCandidates).toBe(false)
      expect(table.hasMergedCells).toBe(false)
    })
  })

  describe('canonical grid', () => {
    it('produces 2x2 grid for simple table', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(2)
      expect(grid.columns).toHaveLength(2)
      expect(grid.rows[0]).toHaveLength(2)
      expect(grid.rows[1]).toHaveLength(2)
      expect(grid.rows[0][0].cellId).toBe('p1-r0-r0-c0-i0')
      expect(grid.rows[0][1].cellId).toBe('p1-r0-r0-c1-i1')
      expect(grid.rows[1][0].cellId).toBe('p1-r0-r1-c0-i0')
      expect(grid.rows[1][1].cellId).toBe('p1-r0-r1-c1-i1')
    })

    it('derives column boundaries from all cells via median', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 42, 58), makeItem('Age', 182, 58)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 39, 62), makeItem('30', 179, 61)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 41, 59), makeItem('25', 181, 59)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns).toHaveLength(2)
      expect(grid.columns[0].columnIndex).toBe(0)
      expect(grid.columns[1].columnIndex).toBe(1)
      expect(grid.columns[0].x).toBe(41)
      expect(grid.columns[1].x).toBe(181)
    })

    it('handles irregular rows with missing cells', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(2)
      expect(grid.rows[0]).toHaveLength(2)
      expect(grid.rows[1]).toHaveLength(1)
      expect(grid.rows[1][0].columnIndex).toBe(0)
    })

    it('handles merged-cell placeholder (colSpanCandidate)', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(3)
      expect(grid.rows[0]).toHaveLength(1)
      expect(grid.rows[0][0].cellId).toBe('p1-r0-r0-c0-i0')
      expect(grid.rows[1]).toHaveLength(2)
      expect(grid.rows[2]).toHaveLength(2)
    })

    it('handles noisy column positions with median stabilization', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 100 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 50, 40), makeItem('B', 200, 40), makeItem('C', 350, 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('D', 42, 42), makeItem('E', 198, 42), makeItem('F', 348, 42)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('G', 55, 38), makeItem('H', 205, 38), makeItem('I', 355, 38)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns).toHaveLength(3)
      expect(grid.columns[0].x).toBe(50)
      expect(grid.columns[1].x).toBe(200)
      expect(grid.columns[2].x).toBe(350)
    })

    it('outlier row does not shift canonical x position', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 120 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 50), makeItem('B', 180, 50)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 42, 50), makeItem('D', 182, 50)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('E', 41, 50), makeItem('F', 181, 50)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('G', 43, 50), makeItem('H', 183, 50)]
        }),
        makeLine(180, {
          regionId: 'p1-r0',
          items: [makeItem('I', 48, 50), makeItem('J', 175, 50)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].x).toBe(41.5)
      expect(grid.columns[1].x).toBe(181.5)
    })

    it('one noisy column does not affect neighboring columns', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 500, height: 120 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 50), makeItem('B', 180, 50), makeItem('C', 320, 50)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('D', 42, 50), makeItem('E', 182, 50), makeItem('F', 322, 50)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('G', 41, 50), makeItem('H', 181, 50), makeItem('I', 321, 50)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('J', 43, 50), makeItem('K', 183, 50), makeItem('L', 323, 50)]
        }),
        makeLine(180, {
          regionId: 'p1-r0',
          items: [makeItem('M', 44, 50), makeItem('N', 176, 50), makeItem('O', 324, 50)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].x).toBe(42)
      expect(grid.columns[1].x).toBe(181.5)
      expect(grid.columns[2].x).toBe(322)
    })

    it('multiple noisy rows still produce stable columns', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 140 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 50), makeItem('B', 180, 50)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 42, 50), makeItem('D', 182, 50)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('E', 41, 50), makeItem('F', 181, 50)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('G', 43, 50), makeItem('H', 183, 50)]
        }),
        makeLine(180, {
          regionId: 'p1-r0',
          items: [makeItem('I', 48, 50), makeItem('J', 175, 50)]
        }),
        makeLine(200, {
          regionId: 'p1-r0',
          items: [makeItem('K', 36, 50), makeItem('L', 176, 50)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].x).toBe(41)
      expect(grid.columns[1].x).toBe(180.5)
    })

    it('missing intermediate rows do not shift column boundaries', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 120 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 50), makeItem('B', 180, 50)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 50)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('E', 40, 50), makeItem('F', 180, 50)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].x).toBe(40)
      expect(grid.columns[1].x).toBe(180)
    })

    it('merged header row does not shift canonical boundaries', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 120 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 42, 60), makeItem('30', 182, 60)]
        }),
        makeLine(170, {
          regionId: 'p1-r0',
          items: [makeItem('Bob', 41, 60), makeItem('25', 181, 60)]
        }),
        makeLine(190, {
          regionId: 'p1-r0',
          items: [makeItem('Carol', 43, 60), makeItem('28', 183, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].x).toBe(41)
      expect(grid.columns[1].x).toBe(181.5)
    })

    it('deterministic repeated reconstruction produces identical columns', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 100 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 43, 50), makeItem('B', 183, 50)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 50), makeItem('D', 180, 50)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('E', 41, 50), makeItem('F', 181, 50)]
        }),
        makeLine(160, {
          regionId: 'p1-r0',
          items: [makeItem('G', 90, 50), makeItem('H', 280, 50)]
        })
      ]

      const run1 = analyzeTableRegions([region], lines, [])
      const run2 = analyzeTableRegions([region], lines, [])
      const cols1 = run1[0].metadata.table.grid.columns
      const cols2 = run2[0].metadata.table.grid.columns

      expect(cols1[0].x).toBe(cols2[0].x)
      expect(cols1[0].width).toBe(cols2[0].width)
      expect(cols1[1].x).toBe(cols2[1].x)
      expect(cols1[1].width).toBe(cols2[1].width)
    })

    it('stable column ordering by columnIndex', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('C', 300, 60), makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('X', 300, 60), makeItem('Y', 40, 60), makeItem('Z', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.columns[0].columnIndex).toBeLessThan(grid.columns[1].columnIndex)
      expect(grid.columns[1].columnIndex).toBeLessThan(grid.columns[2].columnIndex)
    })

    it('empty grid for table with fewer than 2 rows', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(0)
      expect(grid.columns).toHaveLength(0)
    })

    it('empty grid for table with fewer than 2 columns', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('B', 40)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(0)
      expect(grid.columns).toHaveLength(0)
    })

    it('grid is frozen', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(Object.isFrozen(grid)).toBe(true)
      expect(Object.isFrozen(grid.rows)).toBe(true)
      expect(Object.isFrozen(grid.columns)).toBe(true)
      expect(Object.isFrozen(grid.rows[0])).toBe(true)
      expect(Object.isFrozen(grid.rows[0][0])).toBe(true)
      expect(Object.isFrozen(grid.columns[0])).toBe(true)
    })

    it('grid column structure is { columnIndex, x, width }', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const col = result[0].metadata.table.grid.columns[0]

      expect(typeof col.columnIndex).toBe('number')
      expect(typeof col.x).toBe('number')
      expect(typeof col.width).toBe('number')
    })

    it('grid row cell structure is { cellId, rowIndex, columnIndex }', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const cell = result[0].metadata.table.grid.rows[0][0]

      expect(typeof cell.cellId).toBe('string')
      expect(typeof cell.rowIndex).toBe('number')
      expect(typeof cell.columnIndex).toBe('number')
      expect(typeof cell.colSpan).toBe('number')
      expect(typeof cell.rowSpan).toBe('number')
      expect(typeof cell.spanType).toBe('string')
      expect(Object.keys(cell)).toEqual(['cellId', 'rowIndex', 'columnIndex', 'colSpan', 'rowSpan', 'spanType'])
    })

    it('sparse row is preserved when row has fewer cells', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('E', 40), makeItem('F', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows).toHaveLength(3)
      expect(grid.rows[0]).toHaveLength(2)
      expect(grid.rows[1]).toHaveLength(1)
      expect(grid.rows[2]).toHaveLength(2)
    })

    it('normal cells get colSpan=1, rowSpan=1, spanType=none', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const cell = result[0].metadata.table.grid.rows[0][0]

      expect(cell.colSpan).toBe(1)
      expect(cell.rowSpan).toBe(1)
      expect(cell.spanType).toBe('none')
    })

    it('safe merged header gets colSpan=2', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Personal Info', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('Name', 40, 60), makeItem('Age', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('Alice', 40, 60), makeItem('30', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid
      const headerCell = grid.rows[0].find((c) => c.cellId.includes('r0-c0'))

      expect(headerCell.colSpan).toBe(2)
      expect(headerCell.rowSpan).toBe(1)
      expect(headerCell.spanType).toBe('colspan-candidate')
    })

    it('unsafe span rejected when neighbor cell exists', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Wide', 40, 180), makeItem('Neighbor', 200, 60)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid
      const wideCell = grid.rows[0].find((c) => c.cellId.includes('r0-c0'))

      expect(wideCell.colSpan).toBe(1)
      expect(wideCell.spanType).toBe('none')
    })

    it('span accepted when estimatedColSpan equals columnCount', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 300)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table

      expect(table.columnCount).toBe(2)
      const headerCell = table.grid.rows[0].find((c) => c.cellId.includes('r0-c0'))
      expect(headerCell.colSpan).toBe(2)
      expect(headerCell.spanType).toBe('colspan-candidate')
    })

    it('rowSpan is always 1', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 100 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const allCells = result[0].metadata.table.grid.rows.flat()

      expect(allCells.every((c) => c.rowSpan === 1)).toBe(true)
    })

    it('grid cell objects are frozen', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const cell = result[0].metadata.table.grid.rows[0][0]

      expect(Object.isFrozen(cell)).toBe(true)
    })

    it('existing table.cells are unchanged', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const cells = result[0].metadata.table.cells
      const headerCell = cells.find((c) => c.text === 'Header')

      expect(headerCell.colSpanCandidate).toBe(true)
      expect(headerCell.estimatedColSpan).toBe(2)
      expect(headerCell.text).toBe('Header')
    })

    it('simple 2x2 occupancy all occupied', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ).toHaveLength(2)
      expect(occ[0]).toHaveLength(2)
      expect(occ[1]).toHaveLength(2)
      expect(occ[0][0].state).toBe('occupied')
      expect(occ[0][1].state).toBe('occupied')
      expect(occ[1][0].state).toBe('occupied')
      expect(occ[1][1].state).toBe('occupied')
    })

    it('irregular row creates missing cells', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ[0][0].state).toBe('occupied')
      expect(occ[0][1].state).toBe('occupied')
      expect(occ[1][0].state).toBe('occupied')
      expect(occ[1][1].state).toBe('missing')
    })

    it('colspan creates covered cells', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ[0][0].state).toBe('occupied')
      expect(occ[0][1].state).toBe('covered')
    })

    it('covered cell points to ownerCellId', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ[0][0].cellId).toBe(occ[0][1].ownerCellId)
      expect(occ[0][1].cellId).toBeNull()
    })

    it('occupancy dimensions equal rowCount x columnCount', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60), makeItem('C', 320, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('D', 40, 60), makeItem('E', 180, 60), makeItem('F', 320, 60)]
        }),
        makeLine(140, {
          regionId: 'p1-r0',
          items: [makeItem('G', 40, 60), makeItem('H', 180, 60), makeItem('I', 320, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const table = result[0].metadata.table
      const occ = table.grid.occupancy

      expect(occ).toHaveLength(table.rowCount)
      for (const row of occ) {
        expect(row).toHaveLength(table.columnCount)
      }
    })

    it('sparse grid.rows unchanged', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows[0]).toHaveLength(2)
      expect(grid.rows[1]).toHaveLength(1)
      expect(grid.occupancy[1]).toHaveLength(2)
    })

    it('empty grid has empty occupancy', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 200, height: 30 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ).toHaveLength(0)
    })

    it('all occupancy rows and cells frozen', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(Object.isFrozen(occ)).toBe(true)
      expect(Object.isFrozen(occ[0])).toBe(true)
      expect(Object.isFrozen(occ[0][0])).toBe(true)
    })

    it('rowSpan is always 1 in occupancy', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 180)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const allCells = result[0].metadata.table.grid.occupancy.flat()

      expect(allCells.every((c) => c.rowSpan === 1)).toBe(true)
    })

    it('existing table.cells unchanged with occupancy', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 200)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const cells = result[0].metadata.table.cells
      const headerCell = cells.find((c) => c.text === 'Header')

      expect(headerCell.colSpanCandidate).toBe(true)
      expect(headerCell.estimatedColSpan).toBe(2)
      expect(headerCell.text).toBe('Header')
    })

    it('simple 2x2 occupancy boundingBox', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ[0][0].boundingBox.x).toBe(40)
      expect(occ[0][0].boundingBox.y).toBe(100)
      expect(occ[0][1].boundingBox.x).toBe(180)
      expect(occ[1][0].boundingBox.y).toBe(120)
    })

    it('missing cell gets canonical boundingBox', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const missing = result[0].metadata.table.grid.occupancy[1][1]

      expect(missing.state).toBe('missing')
      expect(missing.boundingBox).toBeDefined()
      expect(typeof missing.boundingBox.x).toBe('number')
      expect(typeof missing.boundingBox.width).toBe('number')
    })

    it('covered cell gets slot boundingBox', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 200)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const covered = result[0].metadata.table.grid.occupancy[0][1]

      expect(covered.state).toBe('covered')
      expect(covered.boundingBox.width).toBe(result[0].metadata.table.grid.columns[1].width)
    })

    it('colspan owner gets expanded boundingBox', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('Header', 40, 200)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 200, 60)]
        }),
        makeLine(150, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 200, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy
      const owner = occ[0][0]
      const col0 = result[0].metadata.table.grid.columns[0]
      const col1 = result[0].metadata.table.grid.columns[1]

      expect(owner.state).toBe('occupied')
      expect(owner.colSpan).toBe(2)
      expect(owner.boundingBox.width).toBe(Math.round((col1.x + col1.width - col0.x) * 100) / 100)
    })

    it('boundingBox uses row y/height', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          fontSize: 14,
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(130, {
          regionId: 'p1-r0',
          fontSize: 12,
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy

      expect(occ[0][0].boundingBox.y).toBe(100)
      expect(occ[0][0].boundingBox.height).toBe(14)
      expect(occ[1][0].boundingBox.y).toBe(130)
      expect(occ[1][0].boundingBox.height).toBe(12)
    })

    it('boundingBox uses canonical column x/width', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 400, height: 80 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 42, 58), makeItem('B', 182, 58)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const occ = result[0].metadata.table.grid.occupancy
      const cols = result[0].metadata.table.grid.columns

      expect(occ[0][0].boundingBox.x).toBe(cols[0].x)
      expect(occ[0][0].boundingBox.width).toBe(cols[0].width)
    })

    it('all boundingBox objects are frozen', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40), makeItem('B', 180)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40), makeItem('D', 180)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const allCells = result[0].metadata.table.grid.occupancy.flat()

      expect(allCells.every((c) => Object.isFrozen(c.boundingBox))).toBe(true)
    })

    it('existing grid.rows unchanged with boundingBox', () => {
      const region = makeRegion('table', {
        id: 'p1-r0',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 }
      })
      const lines = [
        makeLine(100, {
          regionId: 'p1-r0',
          items: [makeItem('A', 40, 60), makeItem('B', 180, 60)]
        }),
        makeLine(120, {
          regionId: 'p1-r0',
          items: [makeItem('C', 40, 60), makeItem('D', 180, 60)]
        })
      ]

      const result = analyzeTableRegions([region], lines, [])
      const grid = result[0].metadata.table.grid

      expect(grid.rows[0]).toHaveLength(2)
      expect(grid.rows[1]).toHaveLength(2)
      expect(grid.rows[0][0]).not.toHaveProperty('boundingBox')
    })
  })

  describe('enrichBlocksWithTableMetadata', () => {
    it('enriches block items when pageLayout lines match', () => {
      const pageLines = [
        { text: 'Name Age', boundingBox: { x: 40, y: 100, width: 200, height: 14 }, fontSize: 12, items: [] },
        { text: 'Alice 30', boundingBox: { x: 40, y: 120, width: 200, height: 14 }, fontSize: 12, items: [] }
      ]
      const pageLayout = {
        lines: pageLines,
        regions: [{
          id: 'p1-r0',
          type: 'table',
          boundingBox: { x: 40, y: 100, width: 200, height: 60 },
          metadata: {
            table: {
              cells: [
                { sourceLineIndex: 0, sourceItemIndex: 0, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0, colSpanCandidate: false, estimatedColSpan: 1 },
                { sourceLineIndex: 0, sourceItemIndex: 1, cellId: 'p1-r0-r0-c1-i1', rowIndex: 0, columnIndex: 1, colSpanCandidate: false, estimatedColSpan: 1 }
              ]
            }
          }
        }]
      }

      const blocks = [{
        id: 'blk-1',
        lines: [
          {
            text: 'Name Age',
            boundingBox: { x: 40, y: 100, width: 200, height: 14 },
            items: [
              { text: 'Name', x: 40, y: 100, width: 60, height: 14 },
              { text: 'Age', x: 120, y: 100, width: 60, height: 14 }
            ]
          }
        ]
      }]

      const result = enrichBlocksWithTableMetadata(blocks, pageLayout)

      expect(result[0].lines[0].items[0].cellId).toBe('p1-r0-r0-c0-i0')
      expect(result[0].lines[0].items[0].rowIndex).toBe(0)
      expect(result[0].lines[0].items[0].columnIndex).toBe(0)
      expect(result[0].lines[0].items[1].cellId).toBe('p1-r0-r0-c1-i1')
      expect(result[0].lines[0].items[1].columnIndex).toBe(1)
    })

    it('handles block line order different from pageLayout line order', () => {
      const pageLines = [
        { text: 'Alice 30', boundingBox: { x: 40, y: 120, width: 200, height: 14 }, fontSize: 12, items: [] },
        { text: 'Name Age', boundingBox: { x: 40, y: 100, width: 200, height: 14 }, fontSize: 12, items: [] }
      ]
      const pageLayout = {
        lines: pageLines,
        regions: [{
          id: 'p1-r0',
          type: 'table',
          boundingBox: { x: 40, y: 100, width: 200, height: 60 },
          metadata: {
            table: {
              cells: [
                { sourceLineIndex: 1, sourceItemIndex: 0, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0, colSpanCandidate: false, estimatedColSpan: 1 }
              ]
            }
          }
        }]
      }

      const blocks = [{
        id: 'blk-1',
        lines: [
          {
            text: 'Name Age',
            boundingBox: { x: 40, y: 100, width: 200, height: 14 },
            items: [
              { text: 'Name', x: 40, y: 100, width: 60, height: 14 }
            ]
          }
        ]
      }]

      const result = enrichBlocksWithTableMetadata(blocks, pageLayout)

      expect(result[0].lines[0].items[0].cellId).toBe('p1-r0-r0-c0-i0')
    })

    it('unresolved block line does not throw and is not enriched', () => {
      const pageLines = [
        { text: 'Other line', boundingBox: { x: 40, y: 200, width: 200, height: 14 }, fontSize: 12, items: [] }
      ]
      const pageLayout = {
        lines: pageLines,
        regions: [{
          id: 'p1-r0',
          type: 'table',
          boundingBox: { x: 40, y: 100, width: 200, height: 60 },
          metadata: {
            table: {
              cells: [
                { sourceLineIndex: 0, sourceItemIndex: 0, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0, colSpanCandidate: false, estimatedColSpan: 1 }
              ]
            }
          }
        }]
      }

      const blocks = [{
        id: 'blk-1',
        lines: [
          {
            text: 'Unmatched line',
            boundingBox: { x: 40, y: 100, width: 200, height: 14 },
            items: [
              { text: 'Text', x: 40, y: 100, width: 60, height: 14 }
            ]
          }
        ]
      }]

      const result = enrichBlocksWithTableMetadata(blocks, pageLayout)

      expect(result[0].lines[0].items[0].cellId).toBeUndefined()
    })

    it('returns original blocks when pageLayout is null', () => {
      const blocks = [{ id: 'blk-1', lines: [] }]
      const result = enrichBlocksWithTableMetadata(blocks, null)
      expect(result).toBe(blocks)
    })

    it('returns original blocks when no table regions exist', () => {
      const pageLayout = {
        lines: [],
        regions: [{
          id: 'p1-r0',
          type: 'paragraph',
          metadata: {}
        }]
      }
      const blocks = [{ id: 'blk-1', lines: [] }]
      const result = enrichBlocksWithTableMetadata(blocks, pageLayout)
      expect(result).toBe(blocks)
    })
  })
})
