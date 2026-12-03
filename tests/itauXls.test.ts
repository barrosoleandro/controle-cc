import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseStatement } from '../src/parsers'
import { parseItauAccountXls } from '../src/parsers/itauAccountXls'
import { readSst, readXls } from '../src/parsers/xls'

// Made-up statement in the bank's layout, saved as a real binary .xls.
const bytes = new Uint8Array(readFileSync(new URL('./fixtures/itau-conta.xls', import.meta.url)))
const noPdf = (() => { throw new Error('not a PDF') }) as never

describe('Itaú "Extrato Conta Corrente" .xls', () => {
  it('reads the posted rows and leaves the future ones out', async () => {
    const r = await parseStatement('Extrato Conta Corrente-1.xls', bytes, noPdf)
    expect(r.source).toBe('itau_xls')
    expect(r.transactions.map((t) => [t.accountRef, t.bookingDate, t.description, t.amount])).toEqual([
      ['1234/005555-0', '2026-11-19', 'PIX TRANSF FULANA19/11', 560],
      ['1234/005555-0', '2026-11-27', 'PIX TRANSF Wise Br27/11', 1000],
      ['1234/005555-0', '2026-12-02', 'IOF', -2.01],
    ])
    expect(r.checkpoints.map((c) => [c.date, c.balance])).toEqual([['2026-11-18', -518.51], ['2026-11-19', 41.49], ['2026-11-27', 1041.49]])
    expect(r.warnings).toEqual([])
  })

  it('warns when a balance does not follow from the rows', () => {
    const rows = readXls(bytes).filter((r) => r[1] !== 'PIX TRANSF Wise Br27/11')
    expect(parseItauAccountXls(rows).warnings).toHaveLength(1)
  })

  it('refuses a file that is not a binary .xls', () => {
    expect(() => readXls(new Uint8Array(600))).toThrow('.xls')
  })
})

describe('readSst', () => {
  it('joins a string cut between two records, where the width may change', () => {
    const first = [2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0x4f, 0x4b, 4, 0, 0, 0x41, 0x42]
    expect(readSst([Uint8Array.from(first), Uint8Array.from([1, 0x43, 0, 0xac, 0x20])])).toEqual(['OK', 'ABC€'])
  })
})
