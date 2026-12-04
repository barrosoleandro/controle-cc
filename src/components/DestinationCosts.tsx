import { useState } from 'react'
import type { Scenario } from '../domain/simulation'
import { applyEstimates, buildCostRequest, costPrompt, costQuery, parseCostAnswer, setLine, SOURCE_LABEL, type CostAnswer } from '../domain/destination'
import { ask, loadOllama, ollamaReady } from '../lib/ollama'
import { money } from '../lib/format'

/**
 * Spending in the destination of the scenario, line by line: today's average next to what it
 * would cost there. Each value can come from the cost-of-living index (the start), the local
 * model, Claude (by file: download, ask Claude, import the answer) or be typed. Nothing is saved
 * until the scenario is saved.
 */
export function DestinationCosts({ s, currency, pais, onChange }: {
  s: Scenario
  currency: 'EUR' | 'BRL'
  pais: string // the country's label, for the estimates
  onChange: (next: Scenario) => void
}) {
  const eur = money('EUR'), loc = money(currency)
  const lines = s.destino ?? []
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [fontes, setFontes] = useState<string[]>([])
  const cfg = loadOllama()
  const localReady = ollamaReady(cfg)
  const cidade = s.cidade?.trim() || pais
  const total = lines.reduce((t, l) => t + l.valor, 0)
  const hoje = lines.reduce((t, l) => t + l.atual, 0)

  /** Applies an answer and says what changed; the values only stay if the scenario is saved. */
  function aplicar(a: CostAnswer, fonte: 'ia' | 'claude', quem: string) {
    onChange(applyEstimates(s, currency, fonte, a.estimativas))
    setFontes(a.fontes)
    setMsg(`${quem}: ${a.estimativas.length} de ${lines.length} linhas estimadas para ${cidade}.`
      + (a.ignoradas.length ? ` Valores fora do razoável descartados em: ${a.ignoradas.join(', ')} (ficam como estavam).` : '')
      + ' Confira na tabela e clique em Salvar para guardar no cenário.')
  }

  async function estimarLocal() {
    const c = loadOllama()
    if (!ollamaReady(c)) { setErro('Ative e configure o endereço e o modelo em Ajustes → IA local.'); return }
    setBusy(`${c.model} estimando ${lines.length} linhas…`); setErro(null); setMsg(null)
    try {
      const q = costQuery(s, currency, pais)
      const { system, prompt } = costPrompt(q)
      aplicar(parseCostAnswer(await ask(c, prompt, { system, json: true, temperature: 0 }), q), 'ia', c.model)
    } catch (e) { setErro((e as Error).message) } finally { setBusy(null) }
  }

  function baixarParaClaude() {
    setErro(null)
    const q = costQuery(s, currency, pais)
    const url = URL.createObjectURL(new Blob([JSON.stringify(buildCostRequest(q), null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    const slug = cidade.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    a.href = url; a.download = `custo-de-vida-para-claude-${slug}-${new Date().toISOString().slice(0, 10)}.json`; a.click()
    URL.revokeObjectURL(url)
    setMsg(`Arquivo com ${lines.length} linhas baixado. Peça ao Claude para estimar o custo de vida em ${cidade} a partir dele e importe a resposta aqui.`)
  }

  async function importarResposta(file: File) {
    setErro(null); setMsg(null)
    try { aplicar(parseCostAnswer(await file.text(), costQuery(s, currency, pais)), 'claude', 'Resposta do Claude') }
    catch (e) { setErro((e as Error).message) }
  }

  const doIndice = () => lines.filter((l) => l.fonte !== 'indice').reduce((acc, l) => setLine(acc, l.nome, currency, null), s)

  return (
    <div className="card" style={{ gridColumn: '1/-1' }}>
      <h3>Gastos no destino — {cidade}</h3>
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Cada linha da sua média real de hoje, com quanto custaria no destino ({currency}/mês). Começa pelo índice de custo de vida
        do país; estime com a IA local ou com o Claude, ou digite o valor. Os custos que ficam no Brasil e o dízimo seguem à parte.
      </p>
      <div className="row">
        <label>Cidade<input value={s.cidade ?? ''} placeholder={pais} onChange={(e) => onChange({ ...s, cidade: e.target.value })} style={{ width: 200 }} /></label>
        <button className="primary" onClick={estimarLocal} disabled={!!busy || !lines.length || !localReady}
          title={localReady ? `Roda em ${cfg.model}, neste computador` : 'Configure em Ajustes → IA local'}>Estimar com a IA local</button>
        <button onClick={() => { onChange(doIndice()); setMsg('Todas as linhas voltaram ao índice de custo de vida.'); setFontes([]) }}
          disabled={!!busy || !lines.some((l) => l.fonte !== 'indice')}>Voltar tudo ao índice</button>
      </div>
      {!localReady && <p className="muted" style={{ fontSize: 12 }}>IA local desligada (Ajustes → IA local). Sem ela, use o Claude abaixo ou digite os valores.</p>}
      {localReady && <p className="muted" style={{ fontSize: 12 }}>O modelo local não tem preços atualizados: serve como ponto de partida. Para preços de hoje (aluguel, escola), use o Claude.</p>}

      <details style={{ marginTop: 4 }}>
        <summary className="muted">Estimar com o Claude, por arquivo (preços atuais pesquisados na web)</summary>
        <p className="muted" style={{ fontSize: 13 }}>
          1. Baixe o arquivo com as linhas, a cidade e a família. 2. Peça ao Claude (Claude Code ou claude.ai) para estimar o custo de
          vida a partir dele. 3. Importe o arquivo de resposta aqui. Vão só as médias por categoria — nenhum lançamento, conta ou saldo.
        </p>
        <div className="row">
          <button onClick={baixarParaClaude} disabled={!!busy || !lines.length}>Baixar arquivo para o Claude</button>
          <label className="inline"><span className="muted">Importar resposta do Claude</span>
            <input type="file" accept=".json,application/json" disabled={!!busy}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importarResposta(f) }} /></label>
        </div>
      </details>

      {busy && <p className="muted">{busy} (um modelo local pode levar alguns minutos)</p>}
      {erro && <p className="err" style={{ whiteSpace: 'pre-wrap' }}>{erro}</p>}
      {msg && <p className="alert" style={{ display: 'block', fontSize: 13 }}>{msg}</p>}

      <div className="scroll"><table>
        <thead><tr><th>Linha</th><th className="num">Hoje (EUR/mês)</th><th className="num">No destino ({currency}/mês)</th><th>Fonte</th></tr></thead>
        <tbody>{lines.map((l) => (
          <tr key={l.nome}>
            <td>{l.nome}{l.nota && <div className="muted" style={{ fontSize: 12 }}>{l.nota}</div>}</td>
            <td className="num">{eur(l.atual)}</td>
            <td className="num"><input type="number" min={0} step={10} style={{ width: 110 }} aria-label={`${l.nome} no destino por mês`}
              value={l.valor} onChange={(e) => onChange(setLine(s, l.nome, currency, { valor: Number(e.target.value), fonte: 'manual' }))} /></td>
            <td className="muted" style={{ whiteSpace: 'nowrap' }}>{SOURCE_LABEL[l.fonte]}
              {l.fonte !== 'indice' && <button className="link" style={{ fontSize: 12, marginLeft: 4 }} title="Voltar ao índice de custo de vida"
                aria-label={`Voltar ${l.nome} ao índice`} onClick={() => onChange(setLine(s, l.nome, currency, null))}>↺</button>}</td>
          </tr>))}</tbody>
        <tfoot><tr><td><strong>Total</strong></td><td className="num"><strong>{eur(hoje)}</strong></td><td className="num"><strong>{loc(total)}</strong></td><td /></tr></tfoot>
      </table></div>
      {fontes.length > 0 && <details><summary className="muted" style={{ fontSize: 12 }}>Fontes citadas na resposta</summary>
        <ul style={{ fontSize: 12 }}>{fontes.map((f) => <li key={f}>{/^https?:\/\//.test(f) ? <a href={f} target="_blank" rel="noreferrer noopener">{f}</a> : f}</li>)}</ul></details>}
    </div>
  )
}
