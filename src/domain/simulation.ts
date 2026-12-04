import { grossToNet, type Country, type Household, type NetResult } from './tax'

export interface ExpenseLine { name: string; monthly: number }

export type DestGroup = 'rent' | 'school' | 'variable'
/**
 * One line of spending in the destination (domain/destination): today's measured average
 * (`atual`, EUR/month) and what it costs there (`valor`, destination currency/month), with
 * who set it — the cost-of-living index, the local model, Claude, or the user.
 */
export interface DestLine { nome: string; grupo: DestGroup; atual: number; valor: number; fonte: 'indice' | 'ia' | 'claude' | 'manual'; nota?: string }

export interface Scenario {
  name: string
  country: Country
  household: Household
  grossYear: number // main salary, local currency (cash only: no in-kind benefits)
  /**
   * Company car as a benefit in kind (avantage en nature), local currency per month. It is
   * taxed and pays social charges like salary, but no money comes in: the payslip adds it
   * to the gross and takes it back out of the net. Absent in scenarios saved before it existed.
   */
  carBenefitMonth?: number
  partnerGrossYear: number
  otherIncomeMonth: number // net, e.g. rental income, local currency
  rentMonth: number
  schoolYear: number // total tuition for all children, per year
  /** Variable spending: baseline (your actual averages, EUR) × cost-of-living index. */
  baselineVariableMonth: number
  costOfLivingIndex: number
  extraLines: ExpenseLine[]
  /** City of the destination, for the estimates ("Lisboa", "Belo Horizonte"). */
  cidade?: string
  /**
   * Spending in the destination line by line. When present it replaces rent, school and
   * baseline × index; scenarios saved before it existed keep those.
   */
  destino?: DestLine[]
  savingsReturnPct: number // nominal annual return on savings
  inflationPct: number
  years: number
  startingSavings: number
  fxEurBrl: number
}

export interface ScenarioResult {
  currency: 'EUR' | 'BRL'
  net: NetResult
  partnerNet: NetResult | null
  incomeMonth: number
  /** The car benefit taken back out of the net: what the payslip deducts, not money spent. */
  carBenefitMonth: number
  expenses: { rent: number; school: number; variable: number; extras: number; tithe: number; total: number }
  surplusMonth: number
  savingsRate: number
  surplusMonthEur: number
  projection: { year: number; savings: number; savingsReal: number }[]
}

/**
 * Tithe is always 10% of the net received in the month — never the historical average, so a
 * scenario with another salary gives the tithe of that salary.
 */
export const TITHE_RATE = 0.1

export function runScenario(s: Scenario): ScenarioResult {
  const car = Math.max(0, s.carBenefitMonth ?? 0)
  // Charges and tax are computed on salary + car; the car is then removed, being no cash.
  const net = grossToNet(s.country, s.grossYear + car * 12, s.household)
  const partnerNet = s.partnerGrossYear > 0 ? grossToNet(s.country, s.partnerGrossYear, { ...s.household, married: false, children: 0 }) : null
  const currency = net.currency
  const toLocal = (eur: number) => (currency === 'BRL' ? eur * s.fxEurBrl : eur)
  const incomeMonth = net.netMonth - car + (partnerNet?.netMonth ?? 0) + s.otherIncomeMonth
  const lines = s.destino?.length ? s.destino : null
  const group = (g: DestGroup) => lines!.filter((l) => l.grupo === g).reduce((a, l) => a + l.valor, 0)
  const rent = lines ? group('rent') : s.rentMonth
  const variable = lines ? group('variable') : toLocal(s.baselineVariableMonth) * s.costOfLivingIndex
  const extras = s.extraLines.reduce((a, l) => a + l.monthly, 0)
  const school = lines ? group('school') : s.schoolYear / 12
  const tithe = Math.max(0, incomeMonth) * TITHE_RATE
  const total = rent + school + variable + extras + tithe
  const surplusMonth = incomeMonth - total
  const r = s.savingsReturnPct / 100 / 12
  const inf = s.inflationPct / 100
  const projection: ScenarioResult['projection'] = []
  let bal = currency === 'BRL' ? s.startingSavings * s.fxEurBrl : s.startingSavings
  for (let y = 1; y <= s.years; y++) {
    for (let m = 0; m < 12; m++) bal = bal * (1 + r) + surplusMonth
    projection.push({ year: y, savings: Math.round(bal), savingsReal: Math.round(bal / Math.pow(1 + inf, y)) })
  }
  return {
    currency, net, partnerNet, incomeMonth, carBenefitMonth: car,
    expenses: { rent, school, variable, extras, tithe, total },
    surplusMonth, savingsRate: incomeMonth > 0 ? surplusMonth / incomeMonth : 0,
    surplusMonthEur: currency === 'BRL' ? surplusMonth / s.fxEurBrl : surplusMonth,
    projection,
  }
}

export interface SavingsProposal { title: string; detail: string }

/** Concrete, sized proposals for a scenario (not financial advice — orders of magnitude). */
export function savingsProposals(s: Scenario, r: ScenarioResult, fmt: (n: number) => string): SavingsProposal[] {
  const out: SavingsProposal[] = []
  const inc = r.incomeMonth
  const emergency = r.expenses.total * 6
  if (r.surplusMonth <= 0) {
    out.push({ title: 'This scenario burns cash', detail: `Deficit of ${fmt(-r.surplusMonth)}/month. Rent + school = ${fmt(r.expenses.rent + r.expenses.school)} (${Math.round(((r.expenses.rent + r.expenses.school) / inc) * 100)}% of net income). Renegotiate package (housing/school allowance) or lower rent.` })
  }
  for (const target of [0.2, 0.3]) {
    const need = inc * target - r.surplusMonth
    out.push({ title: `Reach a ${target * 100}% savings rate`, detail: need > 0 ? `Cut ${fmt(need)}/month (≈ ${Math.round((need / Math.max(1, r.expenses.variable)) * 100)}% of variable spending).` : `Already there — ${fmt(-need)}/month above target.` })
  }
  if ((r.expenses.rent / inc) > 0.3) out.push({ title: 'Housing above 30% of net income', detail: `Each 250 of rent saved = ${fmt(250 * 12 * s.years)} over ${s.years} years before returns.` })
  out.push({ title: 'Emergency fund first', detail: `Target 6 months of expenses: ${fmt(emergency)}. Keep it in instant-access regulated savings; invest only the surplus beyond it.` })
  if (r.surplusMonth > 0) out.push({ title: 'Automate the surplus', detail: `Standing order of ${fmt(Math.floor(r.surplusMonth * 0.8 / 50) * 50)} on salary day into savings; spend what is left, not the other way round.` })
  return out
}

/** Monthly averages measured from the real statements, in EUR. */
export interface RealBase { rent: number; school: number; brazil: number; variable: number; months: string[] }

/** Name of the extra line that carries the costs still paid in Brazil. */
export const BRAZIL_LINE = 'Custos Brasil (imóvel, cartão)'

/**
 * Rebuilds the scenario's cost lines from measured averages. Pure on purpose: the refresh
 * that runs when the screen opens and the one behind the button produce the same scenario.
 *
 * Housing and school are only taken from the statements for France, where the measurement
 * comes from; in another country they are an estimate of the destination, which no statement
 * of today can know. Everything else (variable spending, costs kept in Brazil) travels along.
 */
export function applyRealBase(s: Scenario, base: RealBase): Scenario {
  const others = s.extraLines.filter((l) => l.name !== BRAZIL_LINE)
  const here = s.country === 'FR'
  return {
    ...s,
    rentMonth: here ? Math.round(base.rent) : s.rentMonth,
    schoolYear: here ? Math.round(base.school * 12) : s.schoolYear,
    baselineVariableMonth: Math.round(base.variable),
    extraLines: s.country !== 'BR' && Math.round(base.brazil) > 0 ? [...others, { name: BRAZIL_LINE, monthly: Math.round(base.brazil) }] : others,
  }
}

export interface BaseChange { label: string; from: number; to: number }

/** What applyRealBase changed, so the screen can say it instead of moving numbers silently. */
export function realBaseChanges(before: Scenario, after: Scenario): BaseChange[] {
  const line = (s: Scenario) => s.extraLines.find((l) => l.name === BRAZIL_LINE)?.monthly ?? 0
  return ([
    { label: 'moradia/mês', from: before.rentMonth, to: after.rentMonth },
    { label: 'escola/ano', from: before.schoolYear, to: after.schoolYear },
    { label: 'outros gastos/mês', from: before.baselineVariableMonth, to: after.baselineVariableMonth },
    { label: 'custos no Brasil/mês', from: line(before), to: line(after) },
  ] satisfies BaseChange[]).filter((c) => c.from !== c.to)
}
