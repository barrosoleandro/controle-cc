import { describe, expect, it } from 'vitest'
import { categorize, merchantKey, patternMatches, storedMerchant } from '../src/domain/categorize'
import { DEFAULT_BANK_MAP, DEFAULT_CATEGORIES, DEFAULT_RULES } from '../src/domain/defaults'
import { detectSubscriptions } from '../src/domain/subscriptions'
import { grossToNet } from '../src/domain/tax'
import { applyRealBase, BRAZIL_LINE, realBaseChanges, runScenario, type RealBase, type Scenario } from '../src/domain/simulation'
import { FxTable } from '../src/domain/fx'

const cat = (description: string, amount: number, bankCategory?: string, bankSubcategory?: string) =>
  categorize({ description, amount, bankCategory, bankSubcategory }, DEFAULT_RULES, DEFAULT_BANK_MAP)

describe('category mapping', () => {
  it('every rule and bank-map target is a defined category', () => {
    const names = new Set(DEFAULT_CATEGORIES.map((c) => c.name))
    for (const r of DEFAULT_RULES) expect(names, r.pattern).toContain(r.category)
    for (const m of DEFAULT_BANK_MAP) expect(names, m.bank_subcategory).toContain(m.category)
  })
  it('merchant rules win over bank categories', () => {
    expect(cat('CB PICARD SA FACT 290826', -51.57, 'Alimentation', 'Hyper/supermarche')).toBe('Picard')
    expect(cat('CB ZALANDO PAYMENT', -40, 'Alimentation', 'Hyper/supermarche')).toBe('Compras online')
    expect(cat('CB AMAZON PRIME FR FACT 060826', -69.9, 'Shopping et services', 'Shopping et services - autre')).toBe('Streaming')
    expect(cat('CB AMAZON PAYMENTS', -20, 'Shopping et services', 'Shopping et services - autre')).toBe('Compras online')
  })
  it('falls back to bank category map, then default', () => {
    expect(cat('CB CARREFOURMARKET', -47, 'Alimentation', 'Hyper/supermarche')).toBe('Mercado')
    expect(cat('CB SOMEWHERE', -12, 'Transports', 'Taxis et VTC')).toBe('Transporte')
    expect(cat('CB HOTEL', -99, 'Loisirs et vacances', 'Hotel')).toBe('Viagem')
    expect(cat('PIX TRANSF UNKNOWN', -100)).toBe('Outros')
    expect(cat('PIX TRANSF UNKNOWN', 100)).toBe('Outras receitas')
  })
  it('income, transfers and Brazil', () => {
    expect(cat('VIR SEPA VALLOUREC TUBES', 11623.2)).toBe('Salario')
    expect(cat('VIR SEPA WHITE BIRD', -3550.75)).toBe('Aluguel')
    expect(cat('VIR SEPA M. BARROSO OLIVEIRA O', -5000)).toBe('Transfer')
    expect(cat('PIX TRANSF Wise Br09/09', 2515.58)).toBe('Transfer')
    expect(cat('PERS INFINIT 7609-0945', -25996.24)).toBe('Cartão Itaú')
    expect(cat('01- IOF CAMBIO', -159.93)).toBe('Conta')
    expect(cat('302OP REC EXT', 28779)).toBe('Transfer')
  })
  it('word-boundary matching avoids false positives', () => {
    expect(patternMatches('PAG TAXA MUNICIPAL', 'AXA')).toBe(false)
    expect(patternMatches('PRLV AXA FRANCE', 'AXA')).toBe(true)
  })
  it('merchant key strips noise', () => {
    expect(merchantKey('CB CARREFOURMARKET FACT 210926')).toBe('CARREFOURMARKET')
    expect(merchantKey('CB DL*UberRides FACT 070826 (EN BRL 28,98)')).toBe('DL UBERRIDES')
    expect(merchantKey('PIX TRANSF FRANCIS21/09')).toBe('FRANCIS')
    expect(merchantKey('VIR. VERS WHITE BIRD')).toBe(merchantKey('VIREMENT VERS WHITE BIRD'))
  })
  it('rows stored with the old transfer key get the current one; the rest stay', () => {
    expect(storedMerchant({ merchant: 'VIR VERS WHITE', description: 'VIR. VERS WHITE BIRD' })).toBe('WHITE BIRD')
    expect(storedMerchant({ merchant: 'VIR VERS LIVRET', description: 'VIR vers LIVRET A' })).toBe('VIR VERS LIVRET')
    expect(storedMerchant({ merchant: 'NETFLIX', description: 'CB NETFLIX' })).toBe('NETFLIX')
  })
})

describe('subscription detection', () => {
  const monthly = (merchant: string, amount: number, n: number, start = '2026-01-05') =>
    Array.from({ length: n }, (_, i) => {
      const d = new Date(start); d.setUTCMonth(d.getUTCMonth() + i)
      return { booking_date: d.toISOString().slice(0, 10), amount: -amount, merchant, kind: 'expense' }
    })
  it('finds a monthly charge and flags a price increase', () => {
    const txs = [...monthly('NETFLIX', 13.49, 7), { booking_date: '2026-08-05', amount: -15.99, merchant: 'NETFLIX', kind: 'expense' }]
    const [s] = detectSubscriptions(txs, '2026-08-20')
    expect(s.merchant).toBe('NETFLIX'); expect(s.cadence).toBe('monthly')
    expect(s.priceChangePct).toBeGreaterThan(0.15)
    expect(s.nextDate).toBe('2026-09-05')
  })
  it('ignores irregular merchants', () => {
    const txs = [5, 9, 30, 31, 70].map((d) => ({ booking_date: `2026-0${1 + Math.floor(d / 30)}-${String((d % 28) + 1).padStart(2, '0')}`, amount: -(d * 3 + 10), merchant: 'SHOP', kind: 'expense' }))
    expect(detectSubscriptions(txs, '2026-06-01')).toHaveLength(0)
  })
  it('marks stopped subscriptions', () => {
    const [s] = detectSubscriptions(monthly('GYM', 44, 4), '2026-09-01')
    expect(s.status).toBe('possibly_cancelled')
  })
})

describe('tax model sanity (orders of magnitude)', () => {
  const h = { married: true, children: 2 }
  it('net is below gross and rates are plausible', () => {
    for (const c of ['FR', 'PT', 'LU'] as const) {
      const r = grossToNet(c, 150000, h)
      expect(r.netMonth).toBeGreaterThan(6500)
      expect(r.netMonth).toBeLessThan(10000)
      expect(r.effectiveRate).toBeGreaterThan(0.2)
      expect(r.effectiveRate).toBeLessThan(0.5)
    }
  })
  it('progressivity: effective rate grows with income', () => {
    for (const c of ['FR', 'PT', 'LU', 'BR'] as const)
      expect(grossToNet(c, 300000, h).effectiveRate).toBeGreaterThan(grossToNet(c, 60000, h).effectiveRate)
  })
  it('Brazil: exempt up to R$5k/month, INSS capped', () => {
    const low = grossToNet('BR', 5000 * (13 + 1 / 3), { married: false, children: 0 })
    expect(low.incomeTax).toBe(0)
    const hi = grossToNet('BR', 50000 * (13 + 1 / 3), { married: false, children: 0 })
    expect(hi.social / (13 + 1 / 3)).toBeCloseTo(988.09, 0)
  })
  it('PT IFICI flat 20% beats the progressive scale at high income', () => {
    expect(grossToNet('PT', 200000, { ...h, ptIfici: true }).netMonth).toBeGreaterThan(grossToNet('PT', 200000, h).netMonth)
  })
})

describe('simulation', () => {
  const s: Scenario = { name: 't', country: 'CUSTOM', household: { married: true, children: 0, customEffectiveRate: 0.4 }, grossYear: 120000, partnerGrossYear: 0,
    otherIncomeMonth: 0, rentMonth: 2000, schoolYear: 12000, baselineVariableMonth: 2000, costOfLivingIndex: 1, extraLines: [{ name: 'x', monthly: 100 }],
    savingsReturnPct: 0, inflationPct: 0, years: 2, startingSavings: 1000, fxEurBrl: 6 }
  it('computes surplus and linear projection at 0% return', () => {
    const r = runScenario(s)
    expect(r.incomeMonth).toBe(6000)
    expect(r.expenses.tithe).toBe(600) // 10% of the 6000 net, whatever the history says
    expect(r.expenses.total).toBe(5700)
    expect(r.surplusMonth).toBe(300)
    expect(r.projection[1].savings).toBe(1000 + 300 * 24)
  })

  it('taxes the company car like salary but pays out no cash for it', () => {
    // 40% total rate: 500/month of car raises the deductions by 200 and the cash net by nothing.
    const r = runScenario({ ...s, carBenefitMonth: 500 })
    expect(r.net.grossYear).toBe(126000)
    expect(r.carBenefitMonth).toBe(500)
    expect(r.incomeMonth).toBeCloseTo(6000 - 200)
    expect(r.expenses.tithe).toBeCloseTo(580)
  })

  const measured: RealBase = { rent: 1900.4, school: 500, brazil: 320.6, variable: 2500, months: ['2026-04', '2026-09'] }

  it('takes housing and school from the statements only in France', () => {
    const fr = applyRealBase({ ...s, country: 'FR' }, measured)
    expect(fr.rentMonth).toBe(1900)
    expect(fr.schoolYear).toBe(6000)
    expect(fr.baselineVariableMonth).toBe(2500)
    const pt = applyRealBase({ ...s, country: 'PT' }, measured)
    expect(pt.rentMonth).toBe(s.rentMonth)
    expect(pt.schoolYear).toBe(s.schoolYear)
    expect(pt.baselineVariableMonth).toBe(2500)
  })

  it('keeps one Brazil line, other extras untouched, and none in a Brazil scenario', () => {
    const once = applyRealBase(applyRealBase({ ...s, country: 'FR' }, measured), measured)
    expect(once.extraLines).toEqual([{ name: 'x', monthly: 100 }, { name: BRAZIL_LINE, monthly: 321 }])
    expect(applyRealBase({ ...s, country: 'BR' }, measured).extraLines).toEqual([{ name: 'x', monthly: 100 }])
  })

  it('reports what moved, and nothing when the scenario already matches', () => {
    const before = { ...s, country: 'FR' as const }
    const after = applyRealBase(before, measured)
    expect(realBaseChanges(before, after).map((c) => c.label))
      .toEqual(['moradia/mês', 'escola/ano', 'outros gastos/mês', 'custos no Brasil/mês'])
    expect(realBaseChanges(after, applyRealBase(after, measured))).toEqual([])
  })
})

describe('fx', () => {
  it('uses the latest rate on or before the date', () => {
    const fx = new FxTable(new Map([['2026-01-02', 6], ['2026-01-05', 6.5]]))
    expect(fx.eurBrl('2026-01-04')).toBe(6)
    expect(fx.convert(65, 'BRL', 'EUR', '2026-01-06')).toBe(10)
    expect(fx.eurBrl('2025-12-01')).toBe(6)
  })
})

describe('spending in the destination, line by line', async () => {
  const { syncDestino, setLine, applyEstimates, buildCostRequest, costQuery, parseCostAnswer, RENT_LINE, SCHOOL_LINE } = await import('../src/domain/destination')
  const measured = [
    { name: 'Moradia', group: 'rent' as const, value: 3700 }, { name: 'Aluguel', group: 'rent' as const, value: 100 },
    { name: 'Educação', group: 'school' as const, value: 1000 },
    { name: 'Mercado', group: 'variable' as const, value: 1000 }, { name: 'Restaurantes', group: 'variable' as const, value: 400 },
    { name: 'Cartão Itaú', group: 'brazil' as const, value: 900 },
  ]
  const pt: Scenario = {
    name: 'PT', country: 'PT', household: { married: true, children: 2 }, grossYear: 100000, partnerGrossYear: 0, otherIncomeMonth: 0,
    rentMonth: 2500, schoolYear: 18000, baselineVariableMonth: 1400, costOfLivingIndex: 0.75, extraLines: [],
    savingsReturnPct: 3, inflationPct: 2, years: 1, startingSavings: 0, fxEurBrl: 6, cidade: 'Lisboa',
  }

  it('starts from the index, with housing and school as one line each and Brazil left out', () => {
    const s = syncDestino(pt, measured, 'EUR')
    expect(s.destino!.map((l) => [l.nome, l.atual, l.valor, l.fonte])).toEqual([
      [RENT_LINE, 3800, 2500, 'indice'], [SCHOOL_LINE, 1000, 1500, 'indice'], ['Mercado', 1000, 750, 'indice'], ['Restaurantes', 400, 300, 'indice'],
    ])
    // Same totals as the old model: rent, school/12 and baseline × index.
    expect(runScenario(s).expenses.total).toBeCloseTo(runScenario(pt).expenses.total, 6)
  })

  it('keeps estimates when the base moves, and follows the index otherwise; a new country resets', () => {
    let s = setLine(syncDestino(pt, measured, 'EUR'), 'Mercado', 'EUR', { valor: 900, fonte: 'manual' })
    s = syncDestino({ ...s, costOfLivingIndex: 0.5 }, measured, 'EUR')
    expect(s.destino!.find((l) => l.nome === 'Mercado')).toMatchObject({ valor: 900, fonte: 'manual' })
    expect(s.destino!.find((l) => l.nome === 'Restaurantes')).toMatchObject({ valor: 200, fonte: 'indice' })
    expect(syncDestino(s, measured, 'EUR', true).destino!.find((l) => l.nome === 'Mercado')).toMatchObject({ valor: 500, fonte: 'indice' })
    expect(setLine(s, 'Mercado', 'EUR', null).destino!.find((l) => l.nome === 'Mercado')).toMatchObject({ valor: 500, fonte: 'indice' })
  })

  it('housing and school estimates go to rent and school, and into the result', () => {
    const s = applyEstimates(syncDestino(pt, measured, 'EUR'), 'EUR', 'claude', [{ nome: RENT_LINE, valorMes: 3000, nota: 'T3 em Cascais' }, { nome: SCHOOL_LINE, valorMes: 2000 }])
    expect(s).toMatchObject({ rentMonth: 3000, schoolYear: 24000 })
    expect(s.destino![0]).toMatchObject({ fonte: 'claude', nota: 'T3 em Cascais' })
    expect(runScenario(s).expenses).toMatchObject({ rent: 3000, school: 2000, variable: 1050 })
  })

  it('in Brazil the lines are in reais', () => {
    const s = syncDestino({ ...pt, country: 'BR', costOfLivingIndex: 0.5, rentMonth: 9000, schoolYear: 60000 }, measured, 'BRL')
    expect(s.destino!.find((l) => l.nome === 'Mercado')).toMatchObject({ atual: 1000, valor: 3000 })
  })

  it('reads an answer: only lines asked, values not absurd', () => {
    const q = costQuery(syncDestino(pt, measured, 'EUR'), 'EUR', 'Portugal')
    expect(q.destino).toMatchObject({ cidade: 'Lisboa', moeda: 'EUR', adultos: 2, filhos: 2 })
    expect(buildCostRequest(q).linhas).toHaveLength(4)
    const a = parseCostAnswer(JSON.stringify({ resultados: [
      { nome: 'Mercado', valorMes: '820,50', nota: 'Continente/Pingo Doce', confianca: 0.7 },
      { nome: 'Restaurantes', valorMes: 99999 }, { nome: 'Inventada', valorMes: 10 },
    ], fontes: ['https://idealista.pt'] }), q)
    expect(a.estimativas).toEqual([{ nome: 'Mercado', valorMes: 821, nota: 'Continente/Pingo Doce', confianca: 0.7 }])
    expect(a.ignoradas).toEqual(['Restaurantes'])
    expect(a.fontes).toEqual(['https://idealista.pt'])
    expect(parseCostAnswer('Aqui está: {"resultados":[{"nome":"Mercado","valorMes":800}]} espero ajudar', q).estimativas).toHaveLength(1)
    expect(() => parseCostAnswer('{"resultados":[]}', q)).toThrow()
  })
})
