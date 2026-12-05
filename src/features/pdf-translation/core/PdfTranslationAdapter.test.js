// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PdfTranslationAdapter } from './PdfTranslationAdapter.js'
import { TranslationBatcher } from '@/features/translation/core/utils/TranslationBatcher.js'

function makeStructuredBlock(id, lines, extra = {}) {
  return {
    id,
    text: lines.join(' '),
    role: 'table-region',
    sourceTextHash: `hash-${id}`,
    pageNumber: 1,
    columnIndex: 0,
    readingOrderIndex: 0,
    roleMetadata: {
      isStructured: true,
      fontSize: 10
    },
    lines: lines.map((text, i) => ({
      text,
      boundingBox: { x: 40, y: 200 + i * 18, width: 300, height: 14 },
      fontSize: 10,
      direction: 'ltr',
      items: [],
      roleMetadata: {}
    })),
    ...extra
  }
}

function makeStructuredBlockWithCells(id, lineTexts, lineItems) {
  return {
    id,
    text: lineTexts.join(' '),
    role: 'table-region',
    sourceTextHash: `hash-${id}`,
    pageNumber: 1,
    columnIndex: 0,
    readingOrderIndex: 0,
    roleMetadata: {
      isStructured: true,
      fontSize: 10
    },
    lines: lineTexts.map((text, i) => ({
      text,
      boundingBox: { x: 40, y: 200 + i * 18, width: 300, height: 14 },
      fontSize: 10,
      direction: 'ltr',
      items: lineItems[i] || [],
      roleMetadata: {}
    }))
  }
}

function makeCanonicalStructuredCell(overrides = {}) {
  return {
    id: 'canonical-cell-0',
    cellId: 'canonical-cell-0',
    regionId: 'region-canonical',
    rowIndex: 0,
    columnIndex: 0,
    rowSpan: 1,
    colSpan: 1,
    spanType: 'none',
    role: 'metric',
    text: 'Revenue',
    boundingBox: { x: 40, y: 100, width: 80, height: 20 },
    sourceReferences: {
      blockIds: ['block-canonical'],
      lineIds: [],
      sourceLineIndices: [0],
      sourceItemIndices: [0],
      sourceRegionId: 'region-canonical',
      sourceRegionType: 'kpi',
      groupId: null,
      groupRegionIds: []
    },
    spanCandidate: false,
    estimatedRowSpan: 1,
    estimatedColSpan: 1,
    confidence: 0.95,
    ...overrides
  }
}

function makeParagraphBlock(id, text, extra = {}) {
  return {
    id,
    text,
    role: 'paragraph',
    sourceTextHash: `hash-${id}`,
    pageNumber: 1,
    columnIndex: 0,
    readingOrderIndex: 0,
    roleMetadata: {},
    lines: [{ text, boundingBox: { x: 40, y: 100, width: 300, height: 14 }, fontSize: 10, direction: 'ltr', items: [], roleMetadata: {} }],
    ...extra
  }
}

describe('PdfTranslationAdapter', () => {
  it('maps JSON payload results back to their original block IDs', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([
      { id: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' },
      { id: 'block-b', text: 'World', sourceTextHash: 'hash-b' }
    ])

    const response = {
      success: true,
      translatedText: JSON.stringify([
        { blockId: 'block-a', text: 'Hola' },
        { blockId: 'block-b', text: 'Mundo' }
      ]),
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es'
    }

    const mapped = adapter.mapBatchResponse(batchItems, response, {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es'
    })

    expect(mapped).toEqual([
      expect.objectContaining({
        blockId: 'block-a',
        translatedText: 'Hola',
        status: 'translated',
        sourceTextHash: 'hash-a'
      }),
      expect.objectContaining({
        blockId: 'block-b',
        translatedText: 'Mundo',
        status: 'translated',
        sourceTextHash: 'hash-b'
      })
    ])
  })

  it('keeps multiple translated parts grouped under the same block ID', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([
      { id: 'block-a', text: 'Line 1', sourceTextHash: 'hash-a' },
      { id: 'block-a', text: 'Line 2', sourceTextHash: 'hash-a' }
    ])

    const response = {
      success: true,
      translatedText: JSON.stringify([
        { blockId: 'block-a', text: 'Línea 1' },
        { blockId: 'block-a', text: 'Línea 2' }
      ])
    }

    const mapped = adapter.mapBatchResponse(batchItems, response, {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es'
    })

    expect(mapped).toHaveLength(1)
    expect(mapped[0]).toEqual(expect.objectContaining({
      blockId: 'block-a',
      translatedText: 'Línea 1 Línea 2',
      status: 'translated'
    }))
  })

  it('builds a PDF-specific translation request without select-element mode', () => {
    const adapter = new PdfTranslationAdapter()

    const request = adapter.buildTranslationRequest([
      { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
    ], {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es',
      messageId: 'msg-1',
      sessionId: 'session-1',
      documentIdentity: 'pdf-123',
      pageNumbers: [1]
    })

    expect(request).toEqual(expect.objectContaining({
      action: 'TRANSLATE',
      context: 'pdf-translation',
      data: expect.objectContaining({
        mode: 'pdf-translation',
        pdfTranslation: true,
        documentIdentity: 'pdf-123'
      })
    }))
    expect(request.data.mode).not.toBe('select-element')
  })

  it('sends structured array as data.text, not a string', () => {
    const adapter = new PdfTranslationAdapter()
    const items = [
      { blockId: 'b1', text: 'Hello', sourceTextHash: 'h1' },
      { blockId: 'b2', text: 'World', sourceTextHash: 'h2' }
    ]

    const request = adapter.buildTranslationRequest(items, {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es',
      messageId: 'msg-1',
      sessionId: 's1'
    })

    expect(Array.isArray(request.data.text)).toBe(true)
    expect(request.data.text).toHaveLength(2)
    expect(typeof request.data.text).not.toBe('string')
  })

  it('consumes direct results from OptimizedJsonHandler with blockId + t fields', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([
      { id: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' },
      { id: 'block-b', text: 'World', sourceTextHash: 'hash-b' }
    ])

    const response = {
      success: true,
      streaming: true,
      results: [
        { blockId: 'block-a', t: 'Hola', text: 'Hola', status: 'translated', provider: 'google' },
        { blockId: 'block-b', t: 'Mundo', text: 'Mundo', status: 'translated', provider: 'google' }
      ],
      metadata: { batchCount: 1 }
    }

    const mapped = adapter.mapBatchResponse(batchItems, response, {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es'
    })

    expect(mapped).toEqual([
      expect.objectContaining({
        blockId: 'block-a',
        translatedText: 'Hola',
        status: 'translated'
      }),
      expect.objectContaining({
        blockId: 'block-b',
        translatedText: 'Mundo',
        status: 'translated'
      })
    ])
  })

  it('marks empty translated text as error in direct results', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([
      { id: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
    ])

    const response = {
      success: true,
      streaming: true,
      results: [
        { blockId: 'block-a', t: '', text: '', status: 'translated', provider: 'google' }
      ],
      metadata: { batchCount: 1 }
    }

    const mapped = adapter.mapBatchResponse(batchItems, response, {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'es'
    })

    expect(mapped).toEqual([
      expect.objectContaining({
        blockId: 'block-a',
        translatedText: '',
        status: 'error',
        error: 'Empty translation result'
      })
    ])
  })

  it.each([
    ['TIMEOUT', 'timeout'],
    ['BROWSER_API_UNAVAILABLE', 'provider-unavailable'],
    ['API_ERROR', 'provider-error'],
    [undefined, 'unknown'],
    ['USER_CANCELLED', 'cancelled']
  ])('preserves %s failure type as %s', (type, failureReason) => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }])
    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: { message: 'Provider failed', type }
    })

    expect(mapped[0]).toMatchObject({
      status: 'error',
      error: 'Provider failed',
      failureReason
    })
  })

  it('prefers canonical errorDetails over conflicting legacy error', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello' }])

    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: { message: 'Legacy timeout', type: 'TIMEOUT' },
      errorDetails: { message: 'Canonical provider failure', type: 'API_ERROR' }
    })

    expect(mapped[0]).toMatchObject({
      error: 'Legacy timeout',
      failureReason: 'provider-error',
      errorDetails: {
        message: 'Canonical provider failure',
        type: 'API_ERROR'
      }
    })
  })

  it('falls back to legacy error when errorDetails is missing', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello' }])

    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: { message: 'Timed out', type: 'TIMEOUT' }
    })

    expect(mapped[0].failureReason).toBe('timeout')
  })

  it('falls back to legacy error when errorDetails is malformed', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello' }])

    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: { message: 'Cancelled', type: 'USER_CANCELLED' },
      errorDetails: { message: 42, type: 'TIMEOUT' }
    })

    expect(mapped[0].failureReason).toBe('cancelled')
  })

  it.each([
    ['TRANSLATION_TIMEOUT', 'timeout'],
    ['USER_CANCELLED', 'cancelled'],
    ['BROWSER_API_UNAVAILABLE', 'provider-unavailable'],
    ['CIRCUIT_BREAKER_OPEN', 'provider-unavailable'],
    ['API_KEY_INVALID', 'provider-error'],
    ['UNKNOWN', 'unknown']
  ])('classifies canonical %s as %s', (type, failureReason) => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello' }])
    const errorDetails = { message: 'Canonical failure', type }

    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: 'Legacy failure',
      errorDetails
    })

    expect(mapped[0]).toMatchObject({
      failureReason,
      errorDetails
    })
  })

  it('keeps circuit operational identity for server-caused breaker failures', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello' }])
    const errorDetails = {
      message: 'Circuit breaker open',
      type: 'CIRCUIT_BREAKER_OPEN',
      originalType: 'SERVER_ERROR',
      statusCode: 500,
    }

    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: 'Legacy failure',
      errorDetails,
    })

    expect(mapped[0]).toMatchObject({
      failureReason: 'provider-unavailable',
      errorDetails,
    })
  })

  it('preserves canonical failure identity while excluding unsafe metadata', () => {
    const adapter = new PdfTranslationAdapter()
    const batchItems = adapter.toProviderItems([{ id: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }])
    const mapped = adapter.mapBatchResponse(batchItems, {
      success: false,
      error: {
        message: 'Provider failed',
        type: 'PROVIDER_ERROR',
        originalType: 'HTTP_ERROR',
        statusCode: 503,
        context: 'pdf-translation',
        providerName: 'Provider',
        providerId: 'provider-id',
        code: 'UPSTREAM_FAILURE',
        errorCode: 'E_UPSTREAM',
        translationOutcome: { partial: true },
        cause: 'private',
        arbitrary: { ignored: true }
      }
    })

    expect(mapped[0]).toMatchObject({
      error: 'Provider failed',
      errorDetails: {
        message: 'Provider failed',
        type: 'PROVIDER_ERROR',
        originalType: 'HTTP_ERROR',
        statusCode: 503,
        context: 'pdf-translation',
        providerName: 'Provider',
        providerId: 'provider-id',
        code: 'UPSTREAM_FAILURE',
        errorCode: 'E_UPSTREAM',
        translationOutcome: { partial: true }
      }
    })
    expect(mapped[0].errorDetails).not.toHaveProperty('cause')
    expect(mapped[0].errorDetails).not.toHaveProperty('arbitrary')
  })

  describe('structured block cell-aware translation', () => {
    it('emits per-cell items for multi-item structured lines', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-1', [
        'Low-Intermediate Level (A2+)',
        'Mon 30 Mar 6.00-8.15pm Classes'
      ], [
        [{ text: 'Low-Intermediate Level (A2+)', x: 40, y: 200, width: 300, height: 14 }],
        [
          { text: 'Mon 30 Mar', x: 40, y: 218, width: 100, height: 14 },
          { text: '6.00-8.15pm', x: 160, y: 218, width: 100, height: 14 },
          { text: 'Classes', x: 270, y: 218, width: 60, height: 14 }
        ]
      ])

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(4)
      expect(items[0]).toMatchObject({ blockId: 'sched-1', lineIndex: 0, t: 'Low-Intermediate Level (A2+)', isStructured: true, cellId: 'sched-1|line:0|item:0' })
      expect(items[0].cellIndex).toBeUndefined()
      expect(items[1]).toMatchObject({ blockId: 'sched-1', lineIndex: 1, cellIndex: 0, t: 'Mon 30 Mar', isStructured: true, cellId: 'sched-1|line:1|cell:0' })
      expect(items[2]).toMatchObject({ blockId: 'sched-1', lineIndex: 1, cellIndex: 1, t: '6.00-8.15pm', isStructured: true, cellId: 'sched-1|line:1|cell:1' })
      expect(items[3]).toMatchObject({ blockId: 'sched-1', lineIndex: 1, cellIndex: 2, t: 'Classes', isStructured: true, cellId: 'sched-1|line:1|cell:2' })
      expect(new Set(items.map((item) => item.cellId)).size).toBe(items.length)
    })

    it('uses adapter cellIndex over conflicting source occurrence metadata', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('conflicting-indexes', ['A B'], [[
        { text: 'A', x: 40, y: 200, width: 60, height: 14, sourceItemIndex: 0, index: 0, sourceReferences: { sourceItemIndices: [0] } },
        { text: 'B', x: 120, y: 200, width: 60, height: 14, sourceItemIndex: 0, index: 0, sourceReferences: { sourceItemIndices: [0] } }
      ]])

      const items = adapter.toProviderItems([block])

      expect(items.map((item) => item.cellId)).toEqual([
        'conflicting-indexes|line:0|cell:0',
        'conflicting-indexes|line:0|cell:1'
      ])
    })

    it('emits per-line items for structured single-item lines', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlock('sched-2', ['Row 1', 'Row 2', 'Row 3'])

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(3)
      expect(items.every((i) => i.isStructured === true)).toBe(true)
      expect(items.every((i) => i.cellIndex == null)).toBe(true)
      expect(items.map((item) => item.cellId)).toEqual([
        'sched-2|line:0|item:0',
        'sched-2|line:1|item:0',
        'sched-2|line:2|item:0'
      ])
    })

    it('preserves deterministic child identities through 24/8 intelligent batches', () => {
      const adapter = new PdfTranslationAdapter()
      const lineTexts = Array.from({ length: 4 }, (_, index) => `Row ${index}`)
      const lineItems = Array.from({ length: 4 }, () => Array.from({ length: 8 }, (_, index) => ({ text: `Cell ${index}`, x: index * 20, y: 200, width: 10, height: 14 })))
      const items = adapter.toProviderItems([makeStructuredBlockWithCells('table-32', lineTexts, lineItems)])
      const batches = TranslationBatcher.createIntelligentBatches(items, 24, 5000)

      expect(batches.map((batch) => batch.length)).toEqual([24, 8])
      expect(batches.flat().map((item) => item.cellId)).toEqual(items.map((item) => item.cellId))
      expect(new Set(batches.flat().map((item) => item.cellId)).size).toBe(32)
    })

    it('returns translatedCells for structured blocks with multi-item lines', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-3', ['Header', 'Row A  Col B'], [
        [{ text: 'Header', x: 40, y: 200, width: 300, height: 14 }],
        [
          { text: 'Row A', x: 40, y: 218, width: 130, height: 14 },
          { text: 'Col B', x: 180, y: 218, width: 130, height: 14 }
        ]
      ])
      const items = adapter.toProviderItems([block])

      const response = {
        success: true,
        streaming: true,
        results: [
          { blockId: 'sched-3', t: 'هدر' },
          { blockId: 'sched-3', t: 'ردیف الف' },
          { blockId: 'sched-3', t: 'ستون ب' }
        ]
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells).toHaveLength(2)
      expect(mapped[0].translatedCells[0]).toEqual({ lineIndex: 0, cells: ['هدر'] })
      expect(mapped[0].translatedCells[1]).toEqual({
        lineIndex: 1,
        cells: ['ردیف الف', 'ستون ب'],
        cellIds: ['sched-3|line:1|cell:0', 'sched-3|line:1|cell:1']
      })
      expect(mapped[0].translatedText).toBe('هدر\nردیف الف ستون ب')
    })

    it('reassembles structured cell translations with newlines via grouped path', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-4', ['Row 1', 'Row 2  Col 2'], [
        [{ text: 'Row 1', x: 40, y: 200, width: 300, height: 14 }],
        [
          { text: 'Row 2', x: 40, y: 218, width: 130, height: 14 },
          { text: 'Col 2', x: 180, y: 218, width: 130, height: 14 }
        ]
      ])
      const items = adapter.toProviderItems([block])

      const response = {
        success: true,
        translatedText: JSON.stringify([
          { text: 'سطر 1' },
          { text: 'سطر 2' },
          { text: 'ستون 2' }
        ])
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].blockId).toBe('sched-4')
      expect(mapped[0].translatedText).toBe('سطر 1\nسطر 2 ستون 2')
      expect(mapped[0].translatedCells).toHaveLength(2)
    })

    it('preserves canonical structured cell metadata when structured regions are provided', () => {
      const adapter = new PdfTranslationAdapter()
      const structuredCell0 = makeCanonicalStructuredCell({
        id: 'canonical-cell-0',
        cellId: 'canonical-cell-0',
        columnIndex: 0,
        text: 'Revenue'
      })
      const structuredCell1 = makeCanonicalStructuredCell({
        id: 'canonical-cell-1',
        cellId: 'canonical-cell-1',
        columnIndex: 1,
        text: '12.5B',
        sourceReferences: {
          blockIds: ['block-canonical'],
          lineIds: [],
          sourceLineIndices: [0],
          sourceItemIndices: [1],
          sourceRegionId: 'region-canonical',
          sourceRegionType: 'kpi',
          groupId: null,
          groupRegionIds: []
        }
      })
      const block = makeStructuredBlockWithCells('block-canonical', ['Revenue 12.5B'], [[
        {
          text: 'Revenue',
          x: 40,
          y: 200,
          width: 120,
          height: 14,
          cellId: structuredCell0.cellId,
          rowIndex: 0,
          columnIndex: 0,
          structuredCell: structuredCell0
        },
        {
          text: '12.5B',
          x: 180,
          y: 200,
          width: 120,
          height: 14,
          cellId: structuredCell1.cellId,
          rowIndex: 0,
          columnIndex: 1,
          structuredCell: structuredCell1
        }
      ]])
      block.roleMetadata.regionId = 'region-canonical'

      const structuredRegions = [{
        id: 'region-canonical',
        kind: 'kpi',
        subtype: 'kpi-card',
        confidence: 0.91,
        structureSignals: {
          semantic: {
            metricCount: 1
          }
        },
        relationships: {},
        sourceReferences: {},
        cells: [structuredCell0, structuredCell1]
      }]

      const items = adapter.toProviderItems([block], [], structuredRegions)

      expect(items).toHaveLength(2)
      expect(items[0].semanticContext).toEqual(expect.objectContaining({
        regionType: 'kpi-candidate',
        readingRole: 'metric'
      }))
      expect(items[0].structuredCell).toBe(structuredCell0)
      expect(items[1].structuredCell).toBe(structuredCell1)

      const mapped = adapter.mapBatchResponse(items, {
        success: true,
        translatedText: JSON.stringify([
          { blockId: 'block-canonical', text: 'Revenue' },
          { blockId: 'block-canonical', text: '12.5B' }
        ]),
        provider: 'googlev2',
        sourceLanguage: 'en',
        targetLanguage: 'fa'
      }, {
        provider: 'googlev2',
        sourceLanguage: 'en',
        targetLanguage: 'fa'
      })

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedText).toBe('Revenue 12.5B')
      expect(mapped[0].translatedCells).toHaveLength(1)
      expect(mapped[0].translatedCells[0].cells).toEqual(['Revenue', '12.5B'])
      expect(mapped[0].translatedCells[0].structuredCells).toEqual([structuredCell0, structuredCell1])
    })

    it('keeps normal block parts joined with space', () => {
      const adapter = new PdfTranslationAdapter()
      const batchItems = adapter.toProviderItems([
        makeParagraphBlock('p1', 'Part A'),
        makeParagraphBlock('p1', 'Part B')
      ])

      const response = {
        success: true,
        translatedText: JSON.stringify([
          { text: 'Parte A' },
          { text: 'Parte B' }
        ])
      }

      const mapped = adapter.mapBatchResponse(batchItems, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedText).toBe('Parte A Parte B')
      expect(mapped[0].translatedCells).toBeUndefined()
    })

    it('falls back safely when structured response is incomplete', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-5', ['Line A', 'Line B  Line C'], [
        [{ text: 'Line A', x: 40, y: 200, width: 300, height: 14 }],
        [
          { text: 'Line B', x: 40, y: 218, width: 130, height: 14 },
          { text: 'Line C', x: 180, y: 218, width: 130, height: 14 }
        ]
      ])
      const items = adapter.toProviderItems([block])

      const response = {
        success: true,
        streaming: true,
        results: [
          { blockId: 'sched-5', t: 'فقط خط اول' }
        ]
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].blockId).toBe('sched-5')
      expect(mapped[0].translatedText).toContain('فقط خط اول')
      expect(mapped[0].status).toBe('translated')
    })

    it('does not emit per-cell items when cell count exceeds cap', () => {
      const adapter = new PdfTranslationAdapter()
      const manyItems = Array.from({ length: 12 }, (_, i) => ({
        text: `Cell${i}`, x: 40 + i * 25, y: 200, width: 25, height: 14
      }))
      const block = makeStructuredBlockWithCells('big-cells', ['Wide row'], [manyItems])

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(1)
      expect(items[0].cellIndex).toBeUndefined()
    })

    it('preserves sourceTextHash on per-cell items', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-6', ['A  B'], [
        [
          { text: 'A', x: 40, y: 200, width: 130, height: 14 },
          { text: 'B', x: 180, y: 200, width: 130, height: 14 }
        ]
      ])

      const items = adapter.toProviderItems([block])

      expect(items.every((item) => item.sourceTextHash === 'hash-sched-6')).toBe(true)
    })

    it('mixed structured and paragraph blocks emit correct item counts', () => {
      const adapter = new PdfTranslationAdapter()
      const blocks = [
        makeParagraphBlock('p1', 'Normal text'),
        makeStructuredBlock('s1', ['Row 1', 'Row 2']),
        makeParagraphBlock('p2', 'More text')
      ]

      const items = adapter.toProviderItems(blocks)

      expect(items).toHaveLength(4)
      expect(items.filter((i) => i.blockId === 'p1')).toHaveLength(1)
      expect(items.filter((i) => i.blockId === 's1')).toHaveLength(2)
      expect(items.filter((i) => i.blockId === 'p2')).toHaveLength(1)
    })

    it('emits per-line items and preserves row boundaries for long structured blocks', () => {
      const adapter = new PdfTranslationAdapter()
      const longLines = Array.from({ length: 35 }, (_, i) => `Line ${i}`)
      const block = makeStructuredBlock('big-block', longLines)

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(35)
      expect(items.every((item) => item.isStructured === true)).toBe(true)
      expect(items.map((item) => item.lineIndex)).toEqual(longLines.map((_, index) => index))

      const response = {
        success: true,
        streaming: true,
        results: longLines.map((_, index) => ({
          blockId: 'big-block',
          t: `ترجمه ${index}`
        }))
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedCells).toBeUndefined()
      expect(mapped[0].translatedText.split('\n')).toHaveLength(longLines.length)
      expect(mapped[0].translatedText).toContain('ترجمه 0')
      expect(mapped[0].translatedText).toContain(`ترجمه ${longLines.length - 1}`)
    })

    it('returns undefined translatedCells for single-item structured blocks', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlock('simple', ['Row A', 'Row B'])
      const items = adapter.toProviderItems([block])

      const response = {
        success: true,
        streaming: true,
        results: [
          { blockId: 'simple', t: 'ردیف الف' },
          { blockId: 'simple', t: 'ردیف ب' }
        ]
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedCells).toBeUndefined()
    })

    it('emits per-cell items for single-line multi-item table-cell blocks', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('tc-1', ['Key performance indicator  Annual target'], [
        [
          { text: 'Key performance indicator', x: 116.48, y: 676.9, width: 114.03, height: 9 },
          { text: 'Annual target', x: 432.6, y: 676.9, width: 58.01, height: 9 }
        ]
      ])
      block.role = 'table-cell'

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(2)
      expect(items[0]).toMatchObject({ blockId: 'tc-1', lineIndex: 0, cellIndex: 0, t: 'Key performance indicator', isStructured: true })
      expect(items[1]).toMatchObject({ blockId: 'tc-1', lineIndex: 0, cellIndex: 1, t: 'Annual target', isStructured: true })
    })

    it('maps single-line multi-item table-cell response to translatedCells', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('tc-2', ['Objective  Target'], [
        [
          { text: 'Objective', x: 217.34, y: 323, width: 45.05, height: 10 },
          { text: 'Target', x: 483.12, y: 323, width: 30.58, height: 10 }
        ]
      ])
      block.role = 'table-cell'

      const items = adapter.toProviderItems([block])
      expect(items).toHaveLength(2)

      const response = {
        success: true,
        streaming: true,
        results: [
          { blockId: 'tc-2', t: 'هدف' },
          { blockId: 'tc-2', t: 'هدف سالانه' }
        ]
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped).toHaveLength(1)
      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells).toHaveLength(1)
      expect(mapped[0].translatedCells[0]).toEqual({
        lineIndex: 0,
        cells: ['هدف', 'هدف سالانه'],
        cellIds: ['tc-2|line:0|cell:0', 'tc-2|line:0|cell:1']
      })
      expect(mapped[0].translatedText).toBe('هدف هدف سالانه')
    })

    it('still emits flat text for single-line paragraph blocks with single item', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('p-single', 'Just a paragraph')

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(1)
      expect(items[0].cellIndex).toBeUndefined()
      expect(items[0].isStructured).toBeUndefined()
    })

    it('still emits per-cell items for multi-line structured blocks', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('sched-7', ['Header', 'A  B'], [
        [{ text: 'Header', x: 40, y: 200, width: 300, height: 14 }],
        [
          { text: 'A', x: 40, y: 218, width: 130, height: 14 },
          { text: 'B', x: 180, y: 218, width: 130, height: 14 }
        ]
      ])

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(3)
      expect(items[0]).toMatchObject({ lineIndex: 0, isStructured: true })
      expect(items[0].cellIndex).toBeUndefined()
      expect(items[1]).toMatchObject({ lineIndex: 1, cellIndex: 0, isStructured: true })
      expect(items[2]).toMatchObject({ lineIndex: 1, cellIndex: 1, isStructured: true })
    })

    it('line cap still applies to single-line multi-item blocks exceeding max', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlock('big-single', ['Just one line'])
      block.roleMetadata.isStructured = true

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(1)
      expect(items[0].cellIndex).toBeUndefined()
    })

    it('max cells per line cap applies to single-line blocks', () => {
      const adapter = new PdfTranslationAdapter()
      const manyItems = Array.from({ length: 12 }, (_, i) => ({
        text: `Cell${i}`, x: 40 + i * 25, y: 200, width: 25, height: 14
      }))
      const block = makeStructuredBlockWithCells('tc-many', ['Wide row'], [manyItems])

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(1)
      expect(items[0].cellIndex).toBeUndefined()
    })
  })

  describe('translatedCells metadata arrays', () => {
    it('includes cellIds when metadata exists', () => {
      const adapter = new PdfTranslationAdapter()
      const block = {
        id: 'blk-1',
        text: 'Header Value',
        role: 'table-region',
        sourceTextHash: 'h1',
        pageNumber: 1,
        columnIndex: 0,
        readingOrderIndex: 0,
        roleMetadata: { isStructured: true, fontSize: 10 },
        lines: [
          {
            text: 'Header Value',
            boundingBox: { x: 40, y: 200, width: 300, height: 14 },
            fontSize: 10,
            direction: 'ltr',
            items: [
              { text: 'Header', x: 40, y: 200, width: 60, height: 14, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0 },
              { text: 'Value', x: 180, y: 200, width: 60, height: 14, cellId: 'p1-r0-r0-c1-i1', rowIndex: 0, columnIndex: 1 }
            ],
            roleMetadata: {}
          }
        ]
      }

      const items = adapter.toProviderItems([block])

      expect(items[0].cellId).toBe('p1-r0-r0-c0-i0')
      expect(items[0].tableRowIndex).toBe(0)
      expect(items[0].tableColumnIndex).toBe(0)
      expect(items[1].cellId).toBe('p1-r0-r0-c1-i1')
      expect(items[1].tableColumnIndex).toBe(1)

      const response = {
        success: true,
        translatedText: JSON.stringify(['تمرين', 'قيمة'])
      }

      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells[0].cellIds).toEqual(['p1-r0-r0-c0-i0', 'p1-r0-r0-c1-i1'])
      expect(mapped[0].translatedCells[0].columnIndices).toEqual([0, 1])
      expect(mapped[0].translatedCells[0].rowIndices).toEqual([0, 0])
    })

    it('metadata arrays align with cells array', () => {
      const adapter = new PdfTranslationAdapter()
      const block = {
        id: 'blk-1',
        text: 'A B',
        role: 'table-region',
        sourceTextHash: 'h1',
        pageNumber: 1,
        columnIndex: 0,
        readingOrderIndex: 0,
        roleMetadata: { isStructured: true, fontSize: 10 },
        lines: [
          {
            text: 'A B',
            boundingBox: { x: 40, y: 200, width: 300, height: 14 },
            fontSize: 10,
            direction: 'ltr',
            items: [
              { text: 'A', x: 40, y: 200, width: 60, height: 14, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0 },
              { text: 'B', x: 180, y: 200, width: 60, height: 14, cellId: 'p1-r0-r0-c1-i1', rowIndex: 0, columnIndex: 1 }
            ],
            roleMetadata: {}
          }
        ]
      }

      const items = adapter.toProviderItems([block])
      const response = { success: true, translatedText: JSON.stringify(['X', 'Y']) }
      const mapped = adapter.mapBatchResponse(items, response)
      const tc = mapped[0].translatedCells[0]

      expect(tc.cells).toHaveLength(2)
      expect(tc.cellIds).toHaveLength(2)
      expect(tc.columnIndices).toHaveLength(2)
      expect(tc.rowIndices).toHaveLength(2)
    })

    it('missing metadata falls back to old shape', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('blk-no-meta', ['A B'], [[
        { text: 'A', x: 40, y: 200, width: 60, height: 14 },
        { text: 'B', x: 180, y: 200, width: 60, height: 14 }
      ]])

      const items = adapter.toProviderItems([block])
      const response = { success: true, translatedText: JSON.stringify(['X', 'Y']) }
      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells[0].cells).toEqual(['X', 'Y'])
      expect(mapped[0].translatedCells[0].cellIds).toEqual([
        'blk-no-meta|line:0|cell:0',
        'blk-no-meta|line:0|cell:1'
      ])
      expect(mapped[0].translatedCells[0].columnIndices).toBeUndefined()
    })

    it('colSpanCandidate and estimatedColSpan are preserved', () => {
      const adapter = new PdfTranslationAdapter()
      const block = {
        id: 'blk-span',
        text: 'Wide Header Normal',
        role: 'table-region',
        sourceTextHash: 'h1',
        pageNumber: 1,
        columnIndex: 0,
        readingOrderIndex: 0,
        roleMetadata: { isStructured: true, fontSize: 10 },
        lines: [
          {
            text: 'Wide Header Normal',
            boundingBox: { x: 40, y: 200, width: 300, height: 14 },
            fontSize: 10,
            direction: 'ltr',
            items: [
              { text: 'Wide Header', x: 40, y: 200, width: 180, height: 14, cellId: 'p1-r0-r0-c0-i0', rowIndex: 0, columnIndex: 0, colSpanCandidate: true, estimatedColSpan: 2 },
              { text: 'Normal', x: 240, y: 200, width: 60, height: 14, cellId: 'p1-r0-r0-c1-i1', rowIndex: 0, columnIndex: 1, colSpanCandidate: false, estimatedColSpan: 1 }
            ],
            roleMetadata: {}
          }
        ]
      }

      const items = adapter.toProviderItems([block])
      const response = { success: true, translatedText: JSON.stringify(['عنوان واسع', 'عادي']) }
      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped[0].translatedCells[0].colSpanCandidates).toEqual([true, false])
      expect(mapped[0].translatedCells[0].estimatedColSpans).toEqual([2, 1])
    })

    it('existing overlay-compatible format unchanged', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeStructuredBlockWithCells('blk-compat', ['Name Age'], [[
        { text: 'Name', x: 40, y: 200, width: 60, height: 14 },
        { text: 'Age', x: 180, y: 200, width: 60, height: 14 }
      ]])

      const items = adapter.toProviderItems([block])
      const response = { success: true, translatedText: JSON.stringify(['اسم', 'عمر']) }
      const mapped = adapter.mapBatchResponse(items, response)

      expect(mapped[0].translatedCells).toHaveLength(1)
      expect(mapped[0].translatedCells[0].lineIndex).toBe(0)
      expect(mapped[0].translatedCells[0].cells).toEqual(['اسم', 'عمر'])
      expect(mapped[0].translatedText).toBe('اسم عمر')
    })
  })

  describe('semantic context mapping', () => {
    it('KPI block receives regionType', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-kpi', 'Revenue')
      block.roleMetadata.regionId = 'region-kpi'
      const semanticRegions = [{
        id: 'region-kpi',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-kpi'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.85,
            signals: {},
            metrics: []
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items).toHaveLength(1)
      expect(items[0].semanticContext).toBeDefined()
      expect(items[0].semanticContext.regionType).toBe('kpi-candidate')
    })

    it('Financial metric receives financialSubtype', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-fin', '$12.5B')
      block.roleMetadata.regionId = 'region-fin'
      const semanticRegions = [{
        id: 'region-fin',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-fin'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.9,
            signals: {},
            metrics: [{
              label: 'Revenue',
              value: '$12.5B',
              unit: 'currency',
              financial: { subtype: 'metric-with-delta', magnitude: 'B', polarity: 'neutral' }
            }]
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext).toBeDefined()
      expect(items[0].semanticContext.financialSubtype).toBe('metric-with-delta')
    })

    it('Statement fragment sets statementFragment=true', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-stmt', 'Revenue: $12.3B')
      block.roleMetadata.regionId = 'region-stmt'
      const semanticRegions = [{
        id: 'region-stmt',
        boundingBox: { x: 40, y: 100, width: 400, height: 100 },
        childRegionIds: [],
        blockIds: ['blk-stmt'],
        metadata: {
          semantic: {
            type: 'key-value-candidate',
            confidence: 0.8,
            signals: {},
            pairs: [],
            financialStatement: {
              type: 'statement-fragment',
              confidence: 0.8,
              rowCount: 4,
              totalRowCount: 1,
              negativeRowCount: 0,
              hasConsistentCurrency: true,
              primaryCurrency: '$',
              sourceLineIndices: [0, 1, 2, 3],
              signals: {}
            }
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext).toBeDefined()
      expect(items[0].semanticContext.statementFragment).toBe(true)
    })

    it('Dashboard member sets dashboardGroup=true', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-dash', '12,300')
      block.roleMetadata.regionId = 'region-dash'
      const semanticRegions = [{
        id: 'region-dash',
        boundingBox: { x: 40, y: 100, width: 100, height: 50 },
        childRegionIds: [],
        blockIds: ['blk-dash'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.9,
            signals: {},
            metrics: [],
            dashboardGroup: {
              groupId: 'dashboard-p1-r0',
              layout: 'row',
              confidence: 0.85,
              regionIds: ['region-dash', 'region-dash2'],
              role: 'member'
            }
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext).toBeDefined()
      expect(items[0].semanticContext.dashboardGroup).toBe(true)
    })

    it('Parent/child relationships map correctly', () => {
      const adapter = new PdfTranslationAdapter()
      const blockChild = makeParagraphBlock('blk-child', 'Revenue')
      blockChild.roleMetadata.regionId = 'region-child'
      const blockParent = makeParagraphBlock('blk-parent', 'Total $100B')
      blockParent.roleMetadata.regionId = 'region-parent'

      const semanticRegions = [
        {
          id: 'region-parent',
          boundingBox: { x: 40, y: 100, width: 500, height: 200 },
          childRegionIds: ['region-child'],
          blockIds: ['blk-parent'],
          metadata: {
            semantic: {
              type: 'kpi-candidate',
              confidence: 0.8,
              signals: {},
              metrics: [],
              relationships: {
                parentRegionId: null,
                childRegionIds: ['region-child'],
                previousRegionId: null,
                nextRegionId: null,
                dashboardGroupId: null
              }
            }
          }
        },
        {
          id: 'region-child',
          boundingBox: { x: 60, y: 120, width: 200, height: 80 },
          childRegionIds: [],
          blockIds: ['blk-child'],
          metadata: {
            semantic: {
              type: 'kpi-candidate',
              confidence: 0.9,
              signals: {},
              metrics: [],
              relationships: {
                parentRegionId: 'region-parent',
                childRegionIds: [],
                previousRegionId: null,
                nextRegionId: null,
                dashboardGroupId: null
              }
            }
          }
        }
      ]

      const items = adapter.toProviderItems([blockChild, blockParent], semanticRegions)

      const childItem = items.find((it) => it.blockId === 'blk-child')
      const parentItem = items.find((it) => it.blockId === 'blk-parent')

      expect(childItem.semanticContext).toBeDefined()
      expect(childItem.semanticContext.relationshipRole).toBe('child')

      expect(parentItem.semanticContext).toBeDefined()
      expect(parentItem.semanticContext.relationshipRole).toBe('parent')
    })

    it('Standalone region maps relationshipRole=standalone', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-stand', 'Hello')
      block.roleMetadata.regionId = 'region-stand'
      const semanticRegions = [{
        id: 'region-stand',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-stand'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.7,
            signals: {},
            metrics: [],
            relationships: {
              parentRegionId: null,
              childRegionIds: [],
              previousRegionId: null,
              nextRegionId: null,
              dashboardGroupId: null
            }
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext).toBeDefined()
      expect(items[0].semanticContext.relationshipRole).toBe('standalone')
    })

    it('Missing semantic metadata omits semanticContext', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-no-sem', 'Hello world')

      const items = adapter.toProviderItems([block])

      expect(items[0].semanticContext).toBeUndefined()
    })

    it('Block with no regionId omits semanticContext', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-no-region', 'Hello')
      const semanticRegions = [{
        id: 'other-region',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: [],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.8,
            signals: {},
            metrics: []
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext).toBeUndefined()
    })

    it('Provider items remain frozen', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-frozen', '$12.5B')
      block.roleMetadata.regionId = 'region-frozen'
      const semanticRegions = [{
        id: 'region-frozen',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-frozen'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.9,
            signals: {},
            metrics: [{
              label: 'Revenue',
              value: '$12.5B',
              unit: 'currency',
              financial: { subtype: 'summary-row', magnitude: 'B', polarity: 'neutral' }
            }],
            relationships: {
              parentRegionId: null,
              childRegionIds: [],
              previousRegionId: null,
              nextRegionId: null,
              dashboardGroupId: null
            }
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(Object.isFrozen(items[0].semanticContext)).toBe(true)
    })

    it('Existing adapter output unchanged except additive semanticContext', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-additive', 'Revenue: $12.3B')
      block.roleMetadata.regionId = 'region-add'
      const semanticRegions = [{
        id: 'region-add',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-additive'],
        metadata: {
          semantic: {
            type: 'key-value-candidate',
            confidence: 0.8,
            signals: {},
            pairs: [],
            financialStatement: { type: 'statement-fragment', confidence: 0.8, rowCount: 3, totalRowCount: 0, negativeRowCount: 0, hasConsistentCurrency: true, primaryCurrency: '$', sourceLineIndices: [0, 1, 2], signals: {} },
            relationships: { parentRegionId: null, childRegionIds: [], previousRegionId: null, nextRegionId: null, dashboardGroupId: null }
          }
        }
      }]

      const itemsWithout = adapter.toProviderItems([block])
      const itemsWith = adapter.toProviderItems([block], semanticRegions)

      const withoutCtx = itemsWithout[0]
      const withCtx = itemsWith[0]

      expect(withCtx.i).toBe(withoutCtx.i)
      expect(withCtx.b).toBe(withoutCtx.b)
      expect(withCtx.blockId).toBe(withoutCtx.blockId)
      expect(withCtx.r).toBe(withoutCtx.r)
      expect(withCtx.t).toBe(withoutCtx.t)
      expect(withCtx.text).toBe(withoutCtx.text)
      expect(withCtx.sourceTextHash).toBe(withoutCtx.sourceTextHash)
      expect(withCtx.pageNumber).toBe(withoutCtx.pageNumber)
      expect(withCtx.columnIndex).toBe(withoutCtx.columnIndex)
      expect(withCtx.readingOrderIndex).toBe(withoutCtx.readingOrderIndex)
      expect(withCtx.position).toBe(withoutCtx.position)

      expect(withCtx.semanticContext).toBeDefined()
      expect(withCtx.semanticContext.regionType).toBe('key-value-candidate')
      expect(withCtx.semanticContext.statementFragment).toBe(true)
      expect(withCtx.semanticContext.relationshipRole).toBe('standalone')
      expect(withoutCtx.semanticContext).toBeUndefined()
    })

    it('readingRole is metric for single-metric KPI', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-rr-metric', '$12.5B')
      block.roleMetadata.regionId = 'region-rr'
      const semanticRegions = [{
        id: 'region-rr',
        boundingBox: { x: 40, y: 100, width: 200, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-rr-metric'],
        metadata: {
          semantic: {
            type: 'kpi-candidate',
            confidence: 0.9,
            signals: {},
            metrics: [{ label: 'Revenue', value: '$12.5B', unit: 'currency' }]
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext.readingRole).toBe('metric')
    })

    it('readingRole is summary for key-value-candidate', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-rr-kv', 'Revenue: $12.3B')
      block.roleMetadata.regionId = 'region-rr-kv'
      const semanticRegions = [{
        id: 'region-rr-kv',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-rr-kv'],
        metadata: {
          semantic: {
            type: 'key-value-candidate',
            confidence: 0.8,
            signals: {},
            pairs: [
              { label: 'Revenue', value: '$12.3B', separator: 'colon', financial: null },
              { label: 'Assets', value: '$8.2B', separator: 'colon', financial: null }
            ]
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext.readingRole).toBe('summary')
    })

    it('financialSubtype unified across key-value pairs', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-kv-fin', 'Revenue: $12.3B')
      block.roleMetadata.regionId = 'region-kv-fin'
      const semanticRegions = [{
        id: 'region-kv-fin',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-kv-fin'],
        metadata: {
          semantic: {
            type: 'key-value-candidate',
            confidence: 0.8,
            signals: {},
            pairs: [
              { label: 'Revenue', value: '$12.3B', separator: 'colon', financial: { subtype: 'summary-row', magnitude: 'B', polarity: 'neutral' } },
              { label: 'Assets', value: '$8.2B', separator: 'colon', financial: { subtype: 'summary-row', magnitude: 'B', polarity: 'neutral' } }
            ]
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext.financialSubtype).toBe('summary-row')
    })

    it('financialSubtype omitted when pairs have mixed subtypes', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-kv-mix', 'Revenue: $12.3B')
      block.roleMetadata.regionId = 'region-kv-mix'
      const semanticRegions = [{
        id: 'region-kv-mix',
        boundingBox: { x: 40, y: 100, width: 300, height: 60 },
        childRegionIds: [],
        blockIds: ['blk-kv-mix'],
        metadata: {
          semantic: {
            type: 'key-value-candidate',
            confidence: 0.8,
            signals: {},
            pairs: [
              { label: 'Revenue', value: '$12.3B', separator: 'colon', financial: { subtype: 'summary-row', magnitude: 'B', polarity: 'neutral' } },
              { label: 'Loss', value: '($5B)', separator: 'colon', financial: { subtype: 'total-row', polarity: 'negative' } }
            ]
          }
        }
      }]

      const items = adapter.toProviderItems([block], semanticRegions)

      expect(items[0].semanticContext.financialSubtype).toBeUndefined()
    })

    it('toProviderItems works without semanticRegions parameter', () => {
      const adapter = new PdfTranslationAdapter()
      const block = makeParagraphBlock('blk-no-param', 'Revenue')

      const items = adapter.toProviderItems([block])

      expect(items).toHaveLength(1)
      expect(items[0].semanticContext).toBeUndefined()
    })
  })

  describe('buildSemanticBatchHint', () => {
    it('returns null when no semanticContext exists', () => {
      const adapter = new PdfTranslationAdapter()
      const items = adapter.toProviderItems([
        { id: 'blk-1', text: 'Hello', sourceTextHash: 'h1' }
      ])

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint).toBeNull()
    })

    it('collects regionTypes', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'kpi-candidate' } },
        { blockId: 'b2', semanticContext: { regionType: 'key-value-candidate' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.regionTypes).toEqual(['kpi-candidate', 'key-value-candidate'])
    })

    it('collects financialSubtypes', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'kpi-candidate', financialSubtype: 'metric-with-delta' } },
        { blockId: 'b2', semanticContext: { regionType: 'kpi-candidate', financialSubtype: 'summary-row' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.financialSubtypes).toEqual(['metric-with-delta', 'summary-row'])
    })

    it('sets hasStatementFragment', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'key-value-candidate', statementFragment: true } },
        { blockId: 'b2', semanticContext: { regionType: 'kpi-candidate' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.hasStatementFragment).toBe(true)
    })

    it('sets hasDashboardGroup', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'kpi-candidate', dashboardGroup: true } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.hasDashboardGroup).toBe(true)
    })

    it('collects readingRoles', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { readingRole: 'metric' } },
        { blockId: 'b2', semanticContext: { readingRole: 'summary' } },
        { blockId: 'b3', semanticContext: { readingRole: 'metric' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.readingRoles).toEqual(['metric', 'summary'])
    })

    it('collects relationshipRoles', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { relationshipRole: 'parent' } },
        { blockId: 'b2', semanticContext: { relationshipRole: 'child' } },
        { blockId: 'b3', semanticContext: { relationshipRole: 'standalone' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.relationshipRoles).toEqual(['parent', 'child', 'standalone'])
    })

    it('de-duplicates arrays', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'kpi-candidate', readingRole: 'metric' } },
        { blockId: 'b2', semanticContext: { regionType: 'kpi-candidate', readingRole: 'metric' } },
        { blockId: 'b3', semanticContext: { regionType: 'kpi-candidate', readingRole: 'metric' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.regionTypes).toEqual(['kpi-candidate'])
      expect(hint.readingRoles).toEqual(['metric'])
    })

    it('returned hint object and arrays are frozen', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { regionType: 'kpi-candidate', readingRole: 'metric', financialSubtype: 'summary-row' } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(Object.isFrozen(hint)).toBe(true)
      expect(Object.isFrozen(hint.regionTypes)).toBe(true)
      expect(Object.isFrozen(hint.financialSubtypes)).toBe(true)
      expect(Object.isFrozen(hint.readingRoles)).toBe(true)
      expect(Object.isFrozen(hint.relationshipRoles)).toBe(true)
    })

    it('hasSemanticContext is true when hint exists', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', semanticContext: { dashboardGroup: true } }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint.hasSemanticContext).toBe(true)
    })

    it('returns null for empty items array', () => {
      const adapter = new PdfTranslationAdapter()

      const hint = adapter.buildSemanticBatchHint([])

      expect(hint).toBeNull()
    })

    it('returns null for items with only undefined semanticContext', () => {
      const adapter = new PdfTranslationAdapter()
      const items = [
        { blockId: 'b1', text: 'Hello' },
        { blockId: 'b2', text: 'World' }
      ]

      const hint = adapter.buildSemanticBatchHint(items)

      expect(hint).toBeNull()
    })
  })

  describe('buildTranslationRequest with semanticHint', () => {
    it('includes contextMetadata.semanticHint when present', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        semanticHint: {
          hasSemanticContext: true,
          regionTypes: ['kpi-candidate'],
          financialSubtypes: ['summary-row'],
          hasStatementFragment: false,
          hasDashboardGroup: true,
          readingRoles: ['metric'],
          relationshipRoles: ['standalone']
        }
      })

      expect(request.data.options.contextMetadata).toBeDefined()
      expect(request.data.options.contextMetadata.semanticHint).toEqual({
        hasSemanticContext: true,
        regionTypes: ['kpi-candidate'],
        financialSubtypes: ['summary-row'],
        hasStatementFragment: false,
        hasDashboardGroup: true,
        readingRoles: ['metric'],
        relationshipRoles: ['standalone']
      })
    })

    it('existing request shape unchanged when no semanticHint', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1'
      })

      expect(request.data.options.contextMetadata).toBeUndefined()
      expect(request.data.options.rawJsonPayload).toBe(true)
      expect(request.data.options.pdfTranslation).toBe(true)
      expect(request.data.options.sessionId).toBe('session-1')
    })

    it('existing request shape unchanged when semanticHint is null', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        semanticHint: null
      })

      expect(request.data.options.contextMetadata).toBeUndefined()
    })

    it('preserves existing contextMetadata without semanticHint', () => {
      const adapter = new PdfTranslationAdapter()

      const existingMetadata = { dialogueContext: 'previous exchange', pageTitle: 'Report' }
      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        contextMetadata: existingMetadata
      })

      expect(request.data.options.contextMetadata).toEqual(existingMetadata)
      expect(request.data.options.contextMetadata.dialogueContext).toBe('previous exchange')
      expect(request.data.options.contextMetadata.pageTitle).toBe('Report')
    })

    it('merges contextMetadata and semanticHint additively', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        contextMetadata: { dialogueContext: 'previous exchange', pageTitle: 'Report' },
        semanticHint: {
          hasSemanticContext: true,
          regionTypes: ['kpi-candidate'],
          financialSubtypes: [],
          hasStatementFragment: false,
          hasDashboardGroup: true,
          readingRoles: [],
          relationshipRoles: []
        }
      })

      expect(request.data.options.contextMetadata.dialogueContext).toBe('previous exchange')
      expect(request.data.options.contextMetadata.pageTitle).toBe('Report')
      expect(request.data.options.contextMetadata.semanticHint).toBeDefined()
      expect(request.data.options.contextMetadata.semanticHint.regionTypes).toEqual(['kpi-candidate'])
    })

    it('explicit semanticHint overrides contextMetadata.semanticHint', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        contextMetadata: {
          dialogueContext: 'context',
          semanticHint: { hasSemanticContext: false, regionTypes: [], financialSubtypes: [], hasStatementFragment: false, hasDashboardGroup: false, readingRoles: [], relationshipRoles: [] }
        },
        semanticHint: {
          hasSemanticContext: true,
          regionTypes: ['kpi-candidate'],
          financialSubtypes: [],
          hasStatementFragment: false,
          hasDashboardGroup: false,
          readingRoles: [],
          relationshipRoles: []
        }
      })

      expect(request.data.options.contextMetadata.dialogueContext).toBe('context')
      expect(request.data.options.contextMetadata.semanticHint.regionTypes).toEqual(['kpi-candidate'])
    })

    it('preserves existing options when adding semanticHint', () => {
      const adapter = new PdfTranslationAdapter()

      const request = adapter.buildTranslationRequest([
        { blockId: 'block-a', text: 'Hello', sourceTextHash: 'hash-a' }
      ], {
        provider: 'google',
        sourceLanguage: 'en',
        targetLanguage: 'es',
        messageId: 'msg-1',
        sessionId: 'session-1',
        documentIdentity: 'pdf-123',
        pageNumbers: [1, 2],
        semanticHint: {
          hasSemanticContext: true,
          regionTypes: ['kpi-candidate'],
          financialSubtypes: [],
          hasStatementFragment: false,
          hasDashboardGroup: false,
          readingRoles: [],
          relationshipRoles: []
        }
      })

      expect(request.data.options.rawJsonPayload).toBe(true)
      expect(request.data.options.pdfTranslation).toBe(true)
      expect(request.data.options.sessionId).toBe('session-1')
      expect(request.data.options.documentIdentity).toBe('pdf-123')
      expect(request.data.options.pageNumbers).toEqual([1, 2])
      expect(request.data.options.contextMetadata.semanticHint).toBeDefined()
    })
  })

  describe('_extractTranslatedText null/undefined/blank contract', () => {
    function paragraphBlock(text, extra = {}) {
      return { id: `blk-${text}`, text, role: 'paragraph', sourceTextHash: `hash-${text}`, pageNumber: 1, columnIndex: 0, readingOrderIndex: 0, roleMetadata: {}, lines: [{ text, boundingBox: { x: 40, y: 100, width: 300, height: 14 }, fontSize: 10, direction: 'ltr', items: [], roleMetadata: {} }], ...extra }
    }

    function a() { return new PdfTranslationAdapter() }

    it('null translated slot keeps original source visible and marks status error', () => {
      const b = a().toProviderItems([paragraphBlock('Hello')])
      const mapped = a().mapBatchResponse(b, { success: true, translatedText: JSON.stringify([null]) })

      expect(mapped[0].translatedText).toBe('')
      expect(mapped[0].status).toBe('error')
      expect(mapped[0].error).toBe('Empty translation result')
      expect(mapped[0].translatedText).not.toBe('Hello')
    })

    it('undefined translated slot keeps original source visible and marks status error', () => {
      const b = a().toProviderItems([paragraphBlock('Hello')])
      const mapped = a().mapBatchResponse(b, { success: true, translatedText: JSON.stringify([]) })

      expect(mapped[0].translatedText).toBe('')
      expect(mapped[0].status).toBe('error')
      expect(mapped[0].error).toBe('Empty translation result')
      expect(mapped[0].translatedText).not.toBe('Hello')
    })

    it('blank/whitespace result marks status error', () => {
      const b = a().toProviderItems([paragraphBlock('Hello')])
      const mapped = a().mapBatchResponse(b, { success: true, translatedText: JSON.stringify(['   ']) })

      expect(mapped[0].translatedText).toBe('')
      expect(mapped[0].status).toBe('error')
    })

    it('valid translation is unchanged', () => {
      const b = a().toProviderItems([paragraphBlock('Hello')])
      const mapped = a().mapBatchResponse(b, { success: true, translatedText: JSON.stringify(['Hola']) })

      expect(mapped[0].translatedText).toBe('Hola')
      expect(mapped[0].status).toBe('translated')
    })

    it('explicit source-equal translation (URL -> URL) is accepted as translated', () => {
      const url = 'https://example.com/page'
      const b = a().toProviderItems([paragraphBlock(url)])
      const mapped = a().mapBatchResponse(b, { success: true, translatedText: JSON.stringify([url]) })

      expect(mapped[0].translatedText).toBe(url)
      expect(mapped[0].status).toBe('translated')
    })

    it('mixed block retains valid cells and missing cell stays original without positional shift', () => {
      const block = makeStructuredBlockWithCells('mixed', ['Key Value'], [
        [{ text: 'Key', x: 40, y: 100, width: 100, height: 14 }, { text: 'Value', x: 160, y: 100, width: 100, height: 14 }]
      ])
      block.roleMetadata = { isStructured: true, fontSize: 10 }
      const items = a().toProviderItems([block])

      const mapped = a().mapBatchResponse(items, { success: true, translatedText: JSON.stringify(['ترجمه', null]) })

      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells[0].cells).toEqual(['ترجمه', ''])
      expect(mapped[0].translatedCells[0].cells.length).toBe(2)
      expect(mapped[0].translatedText).toContain('ترجمه')
      expect(mapped[0].status).toBe('translated')
    })

    it('structured PDF numeric cellId 0 remains valid and is not dropped', () => {
      const block = makeStructuredBlockWithCells('cellid-zero', ['Revenue Amount'], [
        [
          { text: 'Revenue', x: 40, y: 100, width: 100, height: 14, cellId: 0, columnIndex: 0 },
          { text: 'Amount', x: 160, y: 100, width: 100, height: 14, cellId: 1, columnIndex: 1 }
        ]
      ])
      block.roleMetadata = { isStructured: true, fontSize: 10 }
      const items = a().toProviderItems([block])

      const mapped = a().mapBatchResponse(items, { success: true, translatedText: JSON.stringify(['X', 'Y']) })

      expect(mapped[0].translatedCells).toBeDefined()
      expect(mapped[0].translatedCells[0].cellIds).toEqual([0, 1])
    })
  })
})
