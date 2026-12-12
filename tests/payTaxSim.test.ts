import { describe, expect, it } from 'vitest'
import { isBusinessDay, monthBasis, payDateFor, simulateTax, type TaxPayslip } from '../src/domain/payTaxSim'
import { frenchIncomeTax } from '../src/domain/tax'

const slip = (month: string, transfer: string | null, taxable = 10000, extra: Partial<TaxPayslip> = {}): TaxPayslip => ({
  period: `${month}-01`, pay_date: null, transfer_date: transfer, net_taxable: taxable, net_before_tax: taxable + 2000,
  cumul_taxable: null, pas_rate: 10, pas_amount: taxable / 10, ...extra,
})

describe('data de pagamento', () => {
  it('conhece os feriados franceses', () => {
    // Easter 2026: 5 April
    for (const d of ['2026-04-06', '2026-05-14', '2026-05-25', '2026-12-25', '2026-12-12']) expect(isBusinessDay(d)).toBe(false)
    expect(isBusinessDay('2026-04-07')).toBe(true)
  })
  it('usa a do holerite, senão a distância usual do fim do mês', () => {
    const h = [slip('2026-05', '2026-05-27'), slip('2026-06', '2026-06-26')] // both 2 business days before the last one
    expect(payDateFor('2026-05', h)).toEqual({ date: '2026-05-27', source: 'holerite' })
    expect(payDateFor('2026-07', h)).toEqual({ date: '2026-07-29', source: 'historico' })
    expect(payDateFor('2026-10', [])).toEqual({ date: '2026-10-30', source: 'padrao' })
  })
  it('dezembro segue o dezembro anterior', () => {
    const h = [slip('2025-12', '2025-12-22'), slip('2026-11', '2026-11-26')] // 6 business days before the end
    expect(payDateFor('2026-12', h)).toEqual({ date: '2026-12-22', source: 'dezembro' })
  })
  it('aceita pagamento no mês seguinte', () => {
    expect(payDateFor('2026-07', [slip('2026-06', '2026-07-02')]).date).toBe('2026-08-04')
  })
})

describe('simulação do IR', () => {
  const h = { married: true, children: 2 }
  it('a base não repete o mês do bônus e leva a alíquota mais recente', () => {
    const b = monthBasis('2026-04', [slip('2026-01', null), slip('2026-02', null, 10100), slip('2026-03', null, 40000, { pas_rate: 12 })])
    expect(b).toEqual({ taxable: 10100, netBeforeTax: 12100, rate: 12, from: '2026-02', real: false })
    expect(monthBasis('2026-04', [])).toBeNull()
  })
  it('mês e ano: importados + mês simulado + projeção', () => {
    const list = [slip('2026-01', null), slip('2026-02', null)]
    const r = simulateTax('2026-03', { taxable: 15000, rate: 20 }, monthBasis('2026-03', list)!, list, h)
    expect(r.withheld).toBe(3000)
    expect(r.netPaid).toBe(14000)
    expect(r.year).toMatchObject({ taxable: 125000, withheld: 2000 + 3000 + 9 * 2000, imported: 2, projected: 10, gap: 0, parts: 3 })
    expect(r.year.due).toBeCloseTo(frenchIncomeTax(125000, h).tax, 2)
    expect(r.year.balance).toBeCloseTo(r.year.due - r.year.withheld, 2)
  })
  it('mês já importado sem mudança devolve o holerite; meses faltando vêm do acumulado', () => {
    const list = [slip('2026-12', null, 10000, { cumul_taxable: 120000 })]
    const r = simulateTax('2026-12', { taxable: 10000, rate: 10 }, monthBasis('2026-12', list)!, list, h)
    expect(r.netPaid).toBe(11000)
    expect(r.year).toMatchObject({ taxable: 120000, withheld: 12000, gap: 110000, projected: 0 })
  })
})
