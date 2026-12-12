import { useMemo, useState } from 'react'
import { money, monthLabel } from '../lib/format'
import { currentMonth } from '../lib/hooks'
import { monthWindow } from '../domain/period'
import { monthBasis, payDateFor, simulateTax, type PayDate, type TaxPayslip } from '../domain/payTaxSim'
import { Help } from './Page'

const eur = money('EUR', 2)
const pct = (n: number) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
const dateLong = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
const SOURCE: Record<PayDate['source'], string> = {
  holerite: 'data do holerite',
  dezembro: 'prevista, como em dezembro passado',
  historico: 'prevista pelos últimos pagamentos',
  padrao: 'prevista: último dia útil do mês',
}

const KEY = 'cc-holerite-ir'
interface Family { married: boolean; children: number }
function loadFamily(): Family {
  try { return { married: true, children: 2, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return { married: true, children: 2 } }
}

/** Income tax of a month (withheld at source) and of its year, with the day the salary is paid. */
export function PayTaxSim({ list }: { list: TaxPayslip[] }) {
  const [month, setMonth] = useState(currentMonth)
  // Amounts typed by the user, for the chosen month only; null = the starting number.
  const [taxable, setTaxable] = useState<number | null>(null)
  const [rate, setRate] = useState<number | null>(null)
  const [family, setFamily] = useState(loadFamily)
  const saveFamily = (f: Family) => {
    setFamily(f)
    try { localStorage.setItem(KEY, JSON.stringify(f)) } catch { /* private mode: kept only on screen */ }
  }

  const months = useMemo(() => {
    const now = currentMonth()
    const next = monthWindow(`${Number(now.slice(0, 4)) + 1}-12`, 24).filter((m) => m >= now)
    return [...new Set([...list.map((p) => p.period.slice(0, 7)), ...next])].sort().reverse()
  }, [list])
  const basis = useMemo(() => monthBasis(month, list), [month, list])
  const pay = useMemo(() => payDateFor(month, list), [month, list])

  const t = taxable ?? basis?.taxable ?? 0
  const a = rate ?? basis?.rate ?? 0
  const r = basis && simulateTax(month, { taxable: t, rate: a }, basis, list, family)
  const year = month.slice(0, 4)
  const edited = taxable !== null || rate !== null
  const reset = () => { setTaxable(null); setRate(null) }

  return (
    <div className="card">
      <h3>Simulação do imposto de renda e data de pagamento</h3>
      <div className="row">
        <label className="inline">Mês
          <select value={month} onChange={(e) => { setMonth(e.target.value); reset() }}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select></label>
        {basis && <>
          <label className="inline">Base tributável (€)
            <input type="number" min={0} step={100} style={{ width: 120 }} value={t} onChange={(e) => setTaxable(Math.max(0, Number(e.target.value)))} /></label>
          <label className="inline">Alíquota PAS (%)
            <input type="number" min={0} max={100} step={0.1} style={{ width: 80 }} value={a} onChange={(e) => setRate(Math.min(100, Math.max(0, Number(e.target.value))))} /></label>
        </>}
        <label className="inline"><input type="checkbox" checked={family.married} onChange={(e) => saveFamily({ ...family, married: e.target.checked })} />Casado / declaração conjunta</label>
        <label className="inline">Filhos
          <input type="number" min={0} step={1} style={{ width: 60 }} value={family.children} onChange={(e) => saveFamily({ ...family, children: Math.max(0, Math.floor(Number(e.target.value))) })} /></label>
        {edited && <button onClick={reset}>Voltar ao inicial</button>}
      </div>

      <div className="kpis">
        <div className="kpi"><div className="l">Data de pagamento</div><div className="v">{dateLong(pay.date)}</div><div className="l">{SOURCE[pay.source]}</div></div>
        {r && <>
          <div className="kpi"><div className="l">IR retido no mês (PAS)</div><div className="v">{eur(r.withheld)}</div><div className="l">{pct(a)} de {eur(t)}</div></div>
          <div className="kpi"><div className="l">Líquido a receber</div><div className="v">{eur(r.netPaid)}</div><div className="l">já descontado o IR</div></div>
        </>}
      </div>

      {r && basis ? <>
        <h4>Ano de {year} (estimativa)</h4>
        <div className="kpis">
          <div className="kpi"><div className="l">Base tributável</div><div className="v">{eur(r.year.taxable)}</div>
            <div className="l">{r.year.imported} holerite(s) + {r.year.projected} mês(es) projetado(s)</div></div>
          <div className="kpi"><div className="l">IR pela tabela progressiva</div><div className="v">{eur(r.year.due)}</div><div className="l">{r.year.parts.toLocaleString('pt-BR')} parte(s) fiscal(is)</div></div>
          <div className="kpi"><div className="l">IR retido no ano</div><div className="v">{eur(r.year.withheld)}</div><div className="l">alíquota que zera a diferença: {pct(r.year.idealRate)}</div></div>
          <div className="kpi"><div className="l">{r.year.balance > 0 ? 'A pagar na declaração' : 'A restituir na declaração'}</div>
            <div className={`v ${r.year.balance > 0 ? 'neg' : 'pos'}`}>{eur(Math.abs(r.year.balance))}</div><div className="l">acerto em {Number(year) + 1}</div></div>
        </div>
        {r.year.gap > 0 && <p className="warn" style={{ fontSize: 13 }}>Faltam holerites de {year}: {eur(r.year.gap)} de base vieram do acumulado impresso, com o IR retido estimado. Importe-os para o valor exato.</p>}
        <p className="muted" style={{ fontSize: 13 }}>
          {basis.real ? `Valores iniciais do holerite de ${monthLabel(month)}.` : `Ainda sem o holerite de ${monthLabel(month)}: valores iniciais do holerite de ${monthLabel(basis.from)}, com a alíquota mais recente.`}
        </p>
      </> : <p className="muted">Importe um holerite da França anterior a este mês para simular o imposto.</p>}

      <Help title="Como é calculado">
        <p>IR do mês = base tributável × alíquota PAS, retido no próprio pagamento do salário. Para simular um bônus, aumente a base tributável.</p>
        <p>Data prevista: a mesma distância, em dias úteis na França, entre o pagamento e o fim do mês nos últimos 6 holerites. É a data da transferência; o banco pode creditar depois.</p>
        <p>O ano usa a tabela francesa dos rendimentos de 2025, com a dedução de 10% e o limite do quociente familiar. Só entram os holerites em euros:
          renda do cônjuge, outras rendas, holerites em US$, créditos e reduções de imposto ficam de fora e mudam o acerto.</p>
      </Help>
    </div>
  )
}
