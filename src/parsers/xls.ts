import type { Cell } from './itauCardXlsx'

/**
 * Minimal reader of the old binary Excel format (.xls, BIFF8 inside an OLE2 container): the cell
 * values of the first sheet, which is all a bank statement needs. No styles and no dates (Itaú
 * writes dates as text). Written here because the npm package that reads .xls is unmaintained
 * there and has known vulnerabilities.
 */
export function readXls(bytes: Uint8Array): Cell[][] {
  return readWorkbook(workbookStream(bytes))
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const FREE = 0xfffffffa // from here on, a sector number is a marker (end of chain, free…)

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** The "Workbook" stream of the OLE2 container. */
function workbookStream(bytes: Uint8Array): Uint8Array {
  const v = view(bytes)
  if (bytes.length < 512 || v.getUint32(0) !== 0xd0cf11e0) throw new Error('não é um Excel antigo (.xls) válido')
  const size = 1 << v.getUint16(30, true)
  const miniSize = 1 << v.getUint16(32, true)
  const sector = (n: number) => bytes.subarray((n + 1) * size, (n + 2) * size)
  const chain = (start: number, table: number[], get: (n: number) => Uint8Array) => {
    const parts: Uint8Array[] = []
    for (let n = start; n < FREE; n = table[n]) {
      if (n >= table.length || parts.length > table.length) throw new Error('arquivo .xls corrompido')
      parts.push(get(n))
    }
    return concat(parts)
  }
  const ints = (b: Uint8Array) => Array.from({ length: b.length >> 2 }, (_, i) => view(b).getUint32(i * 4, true))

  // The FAT: its first 109 sectors are listed in the header, the rest in the DIFAT chain.
  const fatSectors = ints(bytes.subarray(76, 512))
  for (let n = v.getUint32(68, true), left = v.getUint32(72, true); n < FREE && left > 0; left--) {
    const list = ints(sector(n))
    n = list.pop() ?? FREE
    fatSectors.push(...list)
  }
  const fat = fatSectors.filter((n) => n < FREE).flatMap((n) => ints(sector(n)))

  const dir = chain(v.getUint32(48, true), fat, sector)
  const entries = Array.from({ length: Math.floor(dir.length / 128) }, (_, i) => {
    const e = dir.subarray(i * 128, (i + 1) * 128), d = view(e)
    return { name: new TextDecoder('utf-16le').decode(e.subarray(0, Math.max(0, Math.min(64, d.getUint16(64, true)) - 2))), start: d.getUint32(116, true), size: d.getUint32(120, true) }
  })
  const book = entries.find((e) => /^workbook$/i.test(e.name))
  if (!book) throw new Error('planilha não encontrada no .xls (só Excel 97 ou mais novo)')
  // Small streams live in the mini stream, which belongs to the root entry.
  if (book.size >= v.getUint32(56, true)) return chain(book.start, fat, sector).subarray(0, book.size)
  const mini = chain(entries[0].start, fat, sector)
  const miniFat = ints(chain(v.getUint32(60, true), fat, sector))
  return chain(book.start, miniFat, (n) => mini.subarray(n * miniSize, (n + 1) * miniSize)).subarray(0, book.size)
}

/** Itaú stores UTF-8 bytes as if they were Latin-1 ("DISPONÃ\u008dVEL"): put back together when they form valid UTF-8. */
function fixText(s: string): string {
  if (!/[\u00c2-\u00f4][\u0080-\u00bf]/.test(s) || /[^\u0000-\u00ff]/.test(s)) return s // eslint-disable-line no-control-regex
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0))) } catch { return s }
}

const chars = (b: Uint8Array, wide: boolean) => {
  const v = view(b)
  let s = ''
  for (let i = 0; i + (wide ? 1 : 0) < b.length; i += wide ? 2 : 1) s += String.fromCharCode(wide ? v.getUint16(i, true) : b[i])
  return s
}

/** The shared strings: the SST record and its CONTINUE records (a string cut between two repeats its width flag). */
export function readSst(blocks: Uint8Array[]): string[] {
  let b = 0, at = 8
  const total = view(blocks[0]).getUint32(4, true)
  const next = () => { if (at >= blocks[b].length) { b++; at = 0; if (!blocks[b]) throw new Error('textos do .xls incompletos') } }
  const byte = () => { next(); return blocks[b][at++] }
  const u16 = () => byte() | (byte() << 8)
  const u32 = () => u16() + u16() * 65536
  const out: string[] = []
  for (let i = 0; i < total; i++) {
    let left = u16()
    const flags = byte()
    let wide = !!(flags & 1)
    const runs = flags & 8 ? u16() : 0
    const ext = flags & 4 ? u32() : 0
    let s = ''
    while (left > 0) {
      if (at >= blocks[b].length) { next(); wide = !!(blocks[b][at++] & 1) }
      const width = wide ? 2 : 1
      const n = Math.min(left, Math.floor((blocks[b].length - at) / width))
      if (!n) throw new Error('textos do .xls corrompidos')
      s += chars(blocks[b].subarray(at, at + n * width), wide)
      at += n * width
      left -= n
    }
    for (let skip = runs * 4 + ext; skip > 0; skip--) byte()
    out.push(fixText(s))
  }
  return out
}

/** RK: a number packed in 30 bits, either an integer or the top of a double, maybe times 100. */
function rk(n: number): number {
  let x: number
  if (n & 2) x = n >> 2
  else {
    const d = new DataView(new ArrayBuffer(8))
    d.setInt32(0, n & ~3)
    x = d.getFloat64(0)
  }
  return n & 1 ? x / 100 : x
}

function readWorkbook(s: Uint8Array): Cell[][] {
  const v = view(s)
  const record = (at: number) => {
    if (at + 4 > s.length) return null
    const len = v.getUint16(at + 2, true)
    return { id: v.getUint16(at, true), data: s.subarray(at + 4, at + 4 + len), next: at + 4 + len }
  }
  if (v.getUint16(0, true) !== 0x809 || v.getUint16(4, true) !== 0x600) throw new Error('versão de .xls não suportada (só Excel 97 ou mais novo)')

  let sheetAt = -1
  let sst: string[] = []
  for (let r = record(0); r && r.id !== 0x0a; r = record(r.next)) {
    if (r.id === 0x2f) throw new Error('planilha protegida por senha')
    if (r.id === 0x85 && sheetAt < 0 && r.data[5] === 0) sheetAt = view(r.data).getUint32(0, true)
    if (r.id === 0xfc) {
      const blocks = [r.data]
      for (let c = record(r.next); c?.id === 0x3c; c = record(c.next)) blocks.push(c.data)
      sst = readSst(blocks)
    }
  }
  if (sheetAt < 0) throw new Error('nenhuma aba encontrada no .xls')

  const rows: Cell[][] = []
  const put = (row: number, col: number, value: Cell) => {
    while (rows.length <= row) rows.push([])
    const line = rows[row]
    while (line.length <= col) line.push(null)
    line[col] = value
  }
  let depth = 0 // an embedded chart is a sheet inside the sheet
  for (let r = record(sheetAt); r; r = record(r.next)) {
    if (r.id === 0x809) { depth++; continue }
    if (r.id === 0x0a) { if (--depth <= 0) break; continue }
    if (depth !== 1 || r.data.length < 6) continue
    const d = view(r.data), row = d.getUint16(0, true), col = d.getUint16(2, true)
    if (r.id === 0xfd) put(row, col, sst[d.getUint32(6, true)] ?? null)
    else if (r.id === 0x204) {
      const wide = !!(r.data[8] & 1)
      put(row, col, fixText(chars(r.data.subarray(9, 9 + d.getUint16(6, true) * (wide ? 2 : 1)), wide)))
    } else if (r.id === 0x203) put(row, col, d.getFloat64(6, true))
    else if (r.id === 0x27e) put(row, col, rk(d.getInt32(6, true)))
    else if (r.id === 0xbd) for (let i = 0; 4 + i * 6 + 6 <= r.data.length - 2; i++) put(row, col + i, rk(d.getInt32(6 + i * 6, true)))
    else if (r.id === 0x06 && d.getUint16(12, true) !== 0xffff) put(row, col, d.getFloat64(6, true)) // formula with a numeric result
  }
  return rows
}
