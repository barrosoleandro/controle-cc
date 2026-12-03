import type { Checkpoint, ParseResult, ParsedTransaction } from '../domain/types'
import { unaccent } from '../domain/util'
import { checkingRef, fold, isoDate, num, type Cell } from './itauCardXlsx'
import { round2 } from './util'

const text = (c: Cell) => (c == null ? '' : String(c).replace(/\s+/g, ' ').trim())
const isHeader = (r: Cell[]) => fold(r[0]) === 'data' && fold(r[1]) === 'lancamento' && r.some((c) => /^valor/.test(fold(c))) && r.some((c) => /^saldos?\b/.test(fold(c)))

export function looksLikeItauAccountXls(rows: Cell[][]): boolean {
  return rows.slice(0, 20).some(isHeader) && rows.slice(0, 20).some((r) => /^agencia:?$/.test(fold(r[0])))
}

/**
 * Itaú "Extrato Conta Corrente" in Excel (.xls, from the site), oldest first. Balance rows
 * ("SALDO ANTERIOR", "SALDO TOTAL DISPONÍVEL DIA") have no amount and become bank balances, signed.
 * "Lançamentos futuros" have not happened yet: reading stops there, and a later statement brings them.
 */
export function parseItauAccountXls(rows: Cell[][]): ParseResult {
  const field = (name: RegExp) => text(rows.find((r) => name.test(fold(r[0])))?.[1])
  const accountRef = checkingRef(field(/^agencia:?$/).padStart(4, '0'), field(/^conta:?$/))
  if (!accountRef) throw new Error('Extrato Itaú: agência/conta não encontradas.')
  const head = rows.findIndex(isHeader)
  const valueCol = rows[head].findIndex((c) => /^valor/.test(fold(c)))
  const balanceCol = rows[head].findIndex((c) => /^saldos?\b/.test(fold(c)))

  const transactions: ParsedTransaction[] = []
  const checkpoints: Checkpoint[] = []
  const warnings: string[] = []
  let running: number | null = null // last bank balance plus the rows after it
  for (const r of rows.slice(head + 1)) {
    if (/^(lancamentos futuros|saidas futuras|entradas futuras)/.test(fold(r[0]))) break
    const date = isoDate(r[0])
    if (!date) continue
    const description = text(r[1])
    const amount = num(r[valueCol]), balance = num(r[balanceCol])
    if (amount !== null) {
      transactions.push({ accountRef, bookingDate: date, description, amount, currency: 'BRL' })
      if (running !== null) running = round2(running + amount)
    } else if (balance !== null && /^SALDO (ANTERIOR|TOTAL|DO DIA)/.test(unaccent(description).toUpperCase())) {
      if (running !== null && Math.abs(running - balance) > 0.05) warnings.push(`Saldo de ${date} (${balance.toFixed(2)}) não fecha com os lançamentos (${running.toFixed(2)}).`)
      running = balance
      checkpoints.push({ accountRef, date, balance })
    } else warnings.push(`Linha de ${date} sem valor, não importada: ${description}`)
  }
  return { source: 'itau_xls', transactions, checkpoints, warnings }
}
