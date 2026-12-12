import { frenchIncomeTax, type Household } from './tax'
import { lastDayOfMonth, round2 } from './util'

/** What the simulation needs from a French payslip (euros). `period` is yyyy-mm or yyyy-mm-01. */
export interface TaxPayslip {
  period: string
  pay_date: string | null
  transfer_date: string | null
  net_taxable: number | null
  net_before_tax: number | null
  cumul_taxable: number | null
  pas_rate: number | null
  pas_amount: number | null
}

const DAY = 86400000
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
const monthOf = (p: { period: string }) => p.period.slice(0, 7)

/** Easter Sunday (Gregorian calendar, Meeus/Jones/Butcher). */
function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`
}

/** Weekday that is not a public holiday in France. */
export function isBusinessDay(iso: string): boolean {
  const dow = new Date(`${iso}T00:00:00Z`).getUTCDay()
  if (dow === 0 || dow === 6) return false
  if (['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'].includes(iso.slice(5))) return false
  const e = easter(Number(iso.slice(0, 4)))
  return ![1, 39, 50].some((n) => addDays(e, n) === iso) // Easter Monday, Ascension, Whit Monday
}

/** Business days left in the month after `date`; negative when it falls in the following month. */
function daysBeforeEnd(month: string, date: string): number {
  const end = lastDayOfMonth(month)
  let n = 0
  for (let d = date; d < end;) { d = addDays(d, 1); if (isBusinessDay(d)) n++ }
  for (let d = date; d > end; d = addDays(d, -1)) if (isBusinessDay(d)) n--
  return n
}

export interface PayDate {
  date: string
  /** holerite: printed on the payslip; dezembro: as in the last December; historico: usual distance to the month end; padrao: no history. */
  source: 'holerite' | 'dezembro' | 'historico' | 'padrao'
}

/**
 * Day the salary of `month` is transferred. Without its payslip, the usual number of business days
 * before the month end (median of the last 6 transfers). December follows the last December, since
 * payroll often closes earlier before the holidays.
 */
export function payDateFor(month: string, payslips: TaxPayslip[]): PayDate {
  const own = payslips.find((p) => monthOf(p) === month)
  const printed = own?.transfer_date ?? own?.pay_date
  if (printed) return { date: printed, source: 'holerite' }
  const past = payslips.filter((p) => p.transfer_date && monthOf(p) < month).sort((a, b) => b.period.localeCompare(a.period))
  const dist = (p: TaxPayslip) => daysBeforeEnd(monthOf(p), p.transfer_date!)
  const december = month.endsWith('-12') ? past.find((p) => monthOf(p).endsWith('-12')) : undefined
  const recent = past.slice(0, 6).map(dist).sort((a, b) => a - b)
  let left = december ? dist(december) : recent.length ? recent[Math.floor((recent.length - 1) / 2)] : 0
  let d = lastDayOfMonth(month)
  while (!isBusinessDay(d)) d = addDays(d, -1)
  while (left !== 0) {
    const step = left > 0 ? -1 : 1
    d = addDays(d, step)
    if (isBusinessDay(d)) left += step
  }
  return { date: d, source: december ? 'dezembro' : recent.length ? 'historico' : 'padrao' }
}

export interface MonthBasis { taxable: number; netBeforeTax: number; rate: number; from: string; real: boolean }

/**
 * Starting numbers for `month`: its own payslip or, without it, the middle one (by taxable pay) of
 * the 3 before it, so that a bonus month is not repeated. The rate is the most recent one.
 */
export function monthBasis(month: string, payslips: TaxPayslip[]): MonthBasis | null {
  const ok = payslips.filter((p) => p.net_taxable !== null && p.net_before_tax !== null)
    .sort((a, b) => b.period.localeCompare(a.period))
  const own = ok.find((p) => monthOf(p) === month)
  const before = ok.filter((p) => monthOf(p) < month)
  const three = before.slice(0, 3).sort((a, b) => a.net_taxable! - b.net_taxable!)
  const ref = own ?? three[Math.floor((three.length - 1) / 2)]
  if (!ref) return null
  const rate = own?.pas_rate ?? before.find((p) => p.pas_rate !== null)?.pas_rate ?? 0
  return { taxable: ref.net_taxable!, netBeforeTax: ref.net_before_tax!, rate, from: monthOf(ref), real: !!own }
}

export interface TaxSim {
  /** Income tax withheld at source (PAS) in the month. */
  withheld: number
  netPaid: number
  year: {
    taxable: number
    withheld: number
    /** Tax of the year by the progressive scale. */
    due: number
    /** due − withheld: positive = to pay after the return, negative = refund. */
    balance: number
    /** Withholding rate that would leave no balance, in %. */
    idealRate: number
    parts: number
    imported: number
    projected: number
    /** Taxable pay of months before the last payslip that were not imported (from the printed total). */
    gap: number
  }
}

/**
 * The tax withheld in `month` and the estimated tax of its year. The year takes the imported
 * payslips as they are, the simulated month with the given amounts, and repeats `basis` in the
 * months still to come (the simulated rate applies from the simulated month on).
 */
export function simulateTax(
  month: string, input: { taxable: number; rate: number }, basis: MonthBasis,
  payslips: TaxPayslip[], household: Pick<Household, 'married' | 'children'>,
): TaxSim {
  const pas = (taxable: number, rate: number) => round2(taxable * rate / 100)
  const withheld = pas(input.taxable, input.rate)
  const year = month.slice(0, 4)
  const inYear = payslips.filter((p) => p.period.startsWith(year) && p.net_taxable !== null).sort((a, b) => a.period.localeCompare(b.period))
  const last = inYear.at(-1)
  const sum = inYear.reduce((s, p) => s + p.net_taxable!, 0)
  const gap = last?.cumul_taxable ? Math.max(0, round2(last.cumul_taxable - sum)) : 0
  let total = sum + gap
  let held = inYear.reduce((s, p) => s + (p.pas_amount ?? 0), 0) + pas(gap, last?.pas_rate ?? basis.rate)
  const own = inYear.find((p) => monthOf(p) === month)
  if (own) { total += input.taxable - own.net_taxable!; held += withheld - (own.pas_amount ?? 0) }
  let projected = 0
  for (let m = last ? Number(last.period.slice(5, 7)) + 1 : 1; m <= 12; m++) {
    const key = `${year}-${String(m).padStart(2, '0')}`
    const taxable = key === month ? input.taxable : basis.taxable
    total += taxable
    held += pas(taxable, key >= month ? input.rate : basis.rate)
    projected++
  }
  const { tax, parts } = frenchIncomeTax(total, household)
  return {
    withheld,
    // What is paid but not taxed (and the reverse, like the car) is the same as in the basis.
    netPaid: round2(basis.netBeforeTax + input.taxable - basis.taxable - withheld),
    year: {
      taxable: round2(total), withheld: round2(held), due: round2(tax), balance: round2(tax - held),
      idealRate: total > 0 ? (tax / total) * 100 : 0, parts, imported: inYear.length, projected, gap,
    },
  }
}
