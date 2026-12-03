import type { ParseResult } from '../domain/types'
import { looksLikeBcpCsv, parseBcpCsv } from './bcpCsv'
import { looksLikeBcpPdf, parseBcpPdf } from './bcpPdf'
import { looksLikeItauPdf, parseItauPdf } from './itauPdf'
import { looksLikeItauCardXlsx, parseItauCardXlsx, type Cell } from './itauCardXlsx'
import { looksLikeMillenniumPdf, looksLikeMillenniumReceipt, parseMillenniumPdf } from './millenniumPdf'
import { looksLikeItauCardPdf, parseItauCardPdf } from './itauCardPdf'
import { looksLikeItauMonthlyPdf, parseItauMonthlyPdf } from './itauMonthlyPdf'
import { looksLikeItauAccountPdf, parseItauAccountPdf } from './itauAccountPdf'
import { looksLikeItauAccountXls, parseItauAccountXls } from './itauAccountXls'
import { looksLikeItauCardBillPdf, parseItauCardBillPdf } from './itauCardBillPdf'
import { looksLikeCcfPdf, parseCcfPdf } from './ccfPdf'
import { pdfToRows, rowsToLines, type PdfLoader } from './pdfText'
import { looksLikePayslip, parsePayslipRows } from './payslipPdf'
import { looksLikeUsPayStatement, parseUsStatements, usPayslipsByMonth } from './usPayStatementPdf'
import { looksLikeFgtsExtract, parseFgtsExtract } from '../domain/fgts'

/** Reads the first sheet of an .xlsx; injected so tests and the browser can supply their own. */
export type XlsxLoader = (bytes: Uint8Array) => Promise<Cell[][]>

const defaultXlsx: XlsxLoader = async (bytes) => {
  const { readSheet } = await import('read-excel-file/universal') // loaded only for .xlsx
  return (await readSheet(bytes.slice().buffer)) as Cell[][]
}

const ignored = (warning: string): ParseResult => ({ source: 'ignored', transactions: [], checkpoints: [], warnings: [warning] })

/** Detects the file format and parses it. Throws on unsupported files. */
export async function parseStatement(fileName: string, bytes: Uint8Array, loadPdf: PdfLoader, loadXlsx: XlsxLoader = defaultXlsx): Promise<ParseResult> {
  if (/\.pdf$/i.test(fileName)) {
    const pages = await pdfToRows(bytes, loadPdf)
    const lines = rowsToLines(pages)
    if (looksLikeItauPdf(lines)) return parseItauPdf(lines)
    if (looksLikeBcpPdf(lines)) return parseBcpPdf(lines)
    if (looksLikeMillenniumPdf(lines)) return parseMillenniumPdf(lines)
    if (looksLikeMillenniumReceipt(lines)) return ignored('Comprovante Millennium: a operação já vem no extrato combinado — ignorado.')
    if (looksLikeItauCardPdf(lines)) return parseItauCardPdf(pages, lines)
    if (looksLikeItauCardBillPdf(lines)) return parseItauCardBillPdf(pages, lines, fileName.split(/[\\/]/).pop())
    if (looksLikeItauAccountPdf(lines)) return parseItauAccountPdf(pages, lines)
    if (looksLikeItauMonthlyPdf(lines)) return parseItauMonthlyPdf(pages, lines)
    if (looksLikeCcfPdf(lines)) return parseCcfPdf(pages, lines)
    if (looksLikeFgtsExtract(lines)) return { ...ignored('Extrato do FGTS: depósitos salvos em Rescisão → Conferir o FGTS.'), fgts: parseFgtsExtract(lines) }
    if (looksLikePayslip(pages)) return { ...ignored('Holerite: salvo na página Holerites.'), payslips: [parsePayslipRows(pages)] }
    if (looksLikeUsPayStatement(pages)) return { ...ignored('Holerites dos EUA: salvos na página Holerites.'), payslips: usPayslipsByMonth(parseUsStatements(pages)) }
    throw new Error(`${fileName}: PDF não reconhecido (esperado extrato ou fatura Itaú, relevé BCP ou CCF, extrato combinado Millennium, holerite da França ou dos EUA, ou extrato do FGTS)`)
  }
  if (/\.xlsx$/i.test(fileName)) {
    const rows = await loadXlsx(bytes)
    if (looksLikeItauCardXlsx(rows)) return parseItauCardXlsx(rows)
    throw new Error(`${fileName}: planilha não reconhecida (esperada fatura do cartão Itaú)`)
  }
  if (/\.xls$/i.test(fileName)) {
    const { readXls } = await import('./xls') // loaded only for .xls
    const rows = readXls(bytes)
    if (looksLikeItauAccountXls(rows)) return parseItauAccountXls(rows)
    throw new Error(`${fileName}: planilha não reconhecida (esperado extrato da conta corrente Itaú)`)
  }
  if (/\.csv$/i.test(fileName)) {
    // BCP exports are ISO-8859-1; try UTF-8 first and fall back.
    let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    if (text.includes('�')) text = new TextDecoder('iso-8859-1').decode(bytes)
    if (looksLikeBcpCsv(text)) return parseBcpCsv(text, fileName.split(/[\\/]/).pop() ?? fileName)
    throw new Error(`${fileName}: layout de CSV não reconhecido`)
  }
  throw new Error(`${fileName}: só .pdf, .csv, .xls e .xlsx são aceitos`)
}
