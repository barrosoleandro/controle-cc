/**
 * Spending in the destination of a simulation, line by line: each category of today's measured
 * average (EUR/month, French accounts) gets what it would cost in the destination, in the
 * destination's currency. Every line starts from the country's cost-of-living index and can be
 * replaced by the local model's estimate, by Claude's (through a file, see buildCostRequest), or
 * by hand. The arithmetic is always the app's: an estimate only ever sets the value of a line.
 */
import type { DestLine, DestGroup, Scenario } from './simulation'

/** A measured line of today's spending (EUR/month), as the simulation screen groups it. */
export interface MeasuredLine { name: string; group: DestGroup | 'brazil'; value: number }

/** Housing and school are one line each: the destination has one rent and one school bill. */
export const RENT_LINE = 'Moradia (aluguel e contas da casa)'
export const SCHOOL_LINE = 'Escola e filhos'

export const SOURCE_LABEL: Record<DestLine['fonte'], string> = { indice: 'índice', ia: 'IA local', claude: 'Claude', manual: 'você' }

const r0 = (v: number) => Math.round(v)

/**
 * What a line costs in the destination when nobody estimated it: in France, today's value; for
 * housing and school elsewhere, the scenario's own figures (typed for the destination, as
 * before this table existed); the rest, today's value × the cost-of-living index.
 */
export function defaultValue(s: Pick<Scenario, 'country' | 'costOfLivingIndex' | 'fxEurBrl' | 'rentMonth' | 'schoolYear'>, currency: 'EUR' | 'BRL', group: DestGroup, atualEur: number): number {
  const local = currency === 'BRL' ? atualEur * s.fxEurBrl : atualEur
  if (s.country === 'FR') return r0(local)
  if (group === 'rent') return r0(s.rentMonth)
  if (group === 'school') return r0(s.schoolYear / 12)
  return r0(local * s.costOfLivingIndex)
}

/**
 * The destination lines of a scenario for today's measured lines: housing and school summed into
 * one line each, the costs kept in Brazil left out (they stay a line of their own). A line that
 * was estimated (local model, Claude, by hand) keeps its value; one on the index follows it.
 * `reset`: every line back to the index (another country: the old estimates were for elsewhere).
 * Housing and school also go to rentMonth and schoolYear, so the scenario reads the same anywhere.
 */
export function syncDestino(s: Scenario, measured: MeasuredLine[], currency: 'EUR' | 'BRL', reset = false): Scenario {
  const sum = (g: DestGroup) => measured.filter((l) => l.group === g).reduce((t, l) => t + l.value, 0)
  const wanted: { nome: string; grupo: DestGroup; atual: number }[] = [
    { nome: RENT_LINE, grupo: 'rent', atual: sum('rent') },
    { nome: SCHOOL_LINE, grupo: 'school', atual: sum('school') },
    ...measured.filter((l) => l.group === 'variable').map((l) => ({ nome: l.name, grupo: 'variable' as const, atual: l.value })),
  ]
  const before = new Map((s.destino ?? []).map((l) => [l.nome, l]))
  const destino: DestLine[] = wanted
    .map(({ nome, grupo, atual }): DestLine => {
      const old = before.get(nome)
      if (old && !reset && old.fonte !== 'indice') return { ...old, grupo, atual: r0(atual) }
      return { nome, grupo, atual: r0(atual), valor: defaultValue(s, currency, grupo, atual), fonte: 'indice' }
    })
    // A category with nothing today and nothing estimated says nothing about the destination.
    .filter((l) => l.atual > 0 || l.valor > 0 || l.fonte !== 'indice')
  return withTotals({ ...s, destino })
}

/** rentMonth and schoolYear follow the housing and school lines. */
function withTotals(s: Scenario): Scenario {
  if (!s.destino?.length) return s
  const sum = (g: DestGroup) => s.destino!.filter((l) => l.grupo === g).reduce((t, l) => t + l.valor, 0)
  return { ...s, rentMonth: r0(sum('rent')), schoolYear: r0(sum('school') * 12) }
}

/** One line set by hand, by the local model or by Claude (null: back to the index). */
export function setLine(s: Scenario, nome: string, currency: 'EUR' | 'BRL', change: { valor: number; fonte: Exclude<DestLine['fonte'], 'indice'>; nota?: string } | null): Scenario {
  const destino = (s.destino ?? []).map((l) => {
    if (l.nome !== nome) return l
    if (!change) return { nome: l.nome, grupo: l.grupo, atual: l.atual, valor: defaultValue(s, currency, l.grupo, l.atual), fonte: 'indice' as const }
    return { ...l, valor: r0(Math.max(0, change.valor)), fonte: change.fonte, nota: change.nota }
  })
  return withTotals({ ...s, destino })
}

/** Several estimates at once (an answer of the local model or of Claude); lines not named stay as they are. */
export function applyEstimates(s: Scenario, currency: 'EUR' | 'BRL', fonte: 'ia' | 'claude', estimates: CostEstimate[]): Scenario {
  return estimates.reduce((acc, e) => setLine(acc, e.nome, currency, { valor: e.valorMes, fonte, nota: e.nota }), s)
}

/** Where today's figures come from, for the estimates: the life being simulated is the one in France. */
export const ORIGIN = 'França, região de Paris (Île-de-France)'

export interface CostQuery {
  origem: string
  destino: { pais: string; cidade: string; moeda: 'EUR' | 'BRL'; adultos: number; filhos: number }
  cambioEurBrl: number
  linhas: { nome: string; grupo: 'moradia' | 'escola' | 'outros'; hojeEurMes: number; estimativaAtual: number }[]
}

const GROUP_PT: Record<DestGroup, CostQuery['linhas'][number]['grupo']> = { rent: 'moradia', school: 'escola', variable: 'outros' }

export function costQuery(s: Scenario, currency: 'EUR' | 'BRL', paisLabel: string): CostQuery {
  return {
    origem: ORIGIN,
    destino: { pais: paisLabel, cidade: s.cidade?.trim() || paisLabel, moeda: currency, adultos: s.household.married ? 2 : 1, filhos: s.household.children },
    cambioEurBrl: s.fxEurBrl,
    linhas: (s.destino ?? []).map((l) => ({ nome: l.nome, grupo: GROUP_PT[l.grupo], hojeEurMes: l.atual, estimativaAtual: l.valor })),
  }
}

export interface CostEstimate { nome: string; valorMes: number; nota?: string; confianca?: number }
export interface CostAnswer { estimativas: CostEstimate[]; ignoradas: string[]; fontes: string[] }

export const COST_FORMAT = 'controle-cc/custo-de-vida@1'

const TASK = [
  'Estime quanto cada linha custaria por mês no destino, para a MESMA família mantendo os MESMOS hábitos de hoje.',
  '- "hojeEurMes" é a média real gasta hoje na origem, em EUR por mês, medida nos extratos bancários.',
  '- Responda o valor por mês no destino, na moeda do destino ("destino.moeda"), já convertido. Câmbio de referência: 1 EUR = "cambioEurBrl" BRL.',
  '- Moradia: aluguel de um imóvel equivalente ao de hoje (mesmo tamanho e padrão de bairro) mais as contas da casa, no destino.',
  '- Escola: o mesmo tipo de escola de hoje para todos os filhos (se o gasto atual indica escola particular ou internacional, use esse tipo), mensalizada (anuidade ÷ 12).',
  '- Outras linhas: ajuste pelo nível de preços do destino naquele tipo de gasto (mercado, restaurantes, transporte, saúde etc.), não por um índice geral.',
  '- "estimativaAtual" é o que o aplicativo usa hoje (índice geral ou estimativa anterior): use só como referência, não como resposta.',
  '- Dízimo, impostos e custos que continuam no Brasil não estão na lista e não entram.',
  '- "nota": em até 140 caracteres, de onde vem o valor (fonte, faixa de preço, premissa). "confianca": de 0 a 1, honesta.',
  '- Se não souber estimar uma linha, deixe-a de fora da resposta: o aplicativo mantém o valor atual.',
]

/** File for Claude (Claude Code or claude.ai): the lines, what to estimate and how to answer. */
export function buildCostRequest(q: CostQuery) {
  return {
    formato: COST_FORMAT,
    instrucoes: [
      'Você ajuda uma pessoa física a comparar o custo de vida entre a cidade onde mora e uma cidade para onde pode se mudar.',
      ...TASK,
      '- Use preços atuais: pesquise na web quando puder (portais de aluguel, sites das escolas, comparadores de custo de vida) e cite em "fontes".',
      'Responda com um arquivo JSON no formato de "exemploDeResposta", com "nome" copiado exatamente da linha.',
    ].join('\n'),
    ...q,
    exemploDeResposta: {
      formato: COST_FORMAT,
      resultados: [{ nome: q.linhas[0]?.nome ?? 'Nome da linha', valorMes: 1234, nota: 'De onde vem o valor', confianca: 0.7 }],
      fontes: ['https://exemplo.com/pagina-consultada'],
    },
  }
}

/** Prompt for the local model: the same task, answered as JSON. It has no current prices, so the screen says so. */
export function costPrompt(q: CostQuery): { system: string; prompt: string } {
  const linhas = q.linhas.map((l) => `- ${l.nome} (${l.grupo}): hoje ${l.hojeEurMes} EUR/mês; o aplicativo usa ${l.estimativaAtual} ${q.destino.moeda}/mês`)
  return {
    system: 'Você estima custo de vida entre cidades para uma pessoa física. Responda só com JSON válido, em português do Brasil.',
    prompt: [
      `Origem: ${q.origem}. Destino: ${q.destino.cidade} (${q.destino.pais}), moeda ${q.destino.moeda}. Família: ${q.destino.adultos} adulto(s) e ${q.destino.filhos} filho(s). Câmbio: 1 EUR = ${q.cambioEurBrl} BRL.`,
      '',
      ...TASK.map((t) => t.replace(/"hojeEurMes"/, '"hoje"').replace(/"estimativaAtual"/, '"o aplicativo usa"').replace(/\("destino\.moeda"\)/, `(${q.destino.moeda})`).replace(/"cambioEurBrl"/, String(q.cambioEurBrl))),
      '',
      'Linhas:',
      ...linhas,
      '',
      `Responda exatamente assim: {"resultados":[{"nome":"${q.linhas[0]?.nome ?? 'nome'}","valorMes":0,"nota":"...","confianca":0.5}]}`,
    ].join('\n'),
  }
}

/**
 * Reads an answer (Claude's file or the local model's text): only lines that were asked, values
 * that are finite, ≥ 0 and not absurd — more than 6× the larger of today's value (converted)
 * and the app's figure, or, for a line with neither, above a fixed ceiling. Anything else is
 * listed as ignored and that line keeps its value.
 */
export function parseCostAnswer(text: string, q: CostQuery): CostAnswer {
  const body = text.replace(/^﻿/, '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch {
    const m = /\{[\s\S]*\}/.exec(body) // a local model sometimes writes around the JSON
    try { parsed = m ? JSON.parse(m[0]) : null } catch { parsed = null }
  }
  if (!parsed) throw new Error('A resposta não é um JSON válido.')
  const list = Array.isArray(parsed) ? parsed : (parsed as { resultados?: unknown }).resultados
  if (!Array.isArray(list)) throw new Error('Resposta sem a lista "resultados".')
  const asked = new Map(q.linhas.map((l) => [l.nome, l]))
  const k = q.destino.moeda === 'BRL' ? q.cambioEurBrl : 1
  const ceiling = 20000 * k
  const estimativas: CostEstimate[] = [], ignoradas: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const nome = typeof r.nome === 'string' ? r.nome.trim() : ''
    const linha = asked.get(nome)
    if (!linha || seen.has(nome)) continue
    seen.add(nome)
    const v = typeof r.valorMes === 'number' ? r.valorMes : typeof r.valorMes === 'string' ? Number(r.valorMes.replace(/\./g, '').replace(',', '.')) : NaN
    const ref = Math.max(linha.hojeEurMes * k, linha.estimativaAtual)
    if (!Number.isFinite(v) || v < 0 || v > (ref > 0 ? 6 * ref : ceiling)) { ignoradas.push(nome); continue }
    const conf = Number(r.confianca)
    estimativas.push({
      nome, valorMes: Math.round(v),
      ...(typeof r.nota === 'string' && r.nota.trim() ? { nota: r.nota.trim().slice(0, 200) } : {}),
      ...(Number.isFinite(conf) ? { confianca: Math.min(1, Math.max(0, conf)) } : {}),
    })
  }
  if (!estimativas.length) throw new Error(ignoradas.length ? `Nenhum valor utilizável: fora do razoável em ${ignoradas.join(', ')}.` : 'Nenhuma linha da resposta corresponde às linhas exportadas.')
  const fontes = Array.isArray((parsed as { fontes?: unknown }).fontes) ? ((parsed as { fontes: unknown[] }).fontes).filter((f): f is string => typeof f === 'string').slice(0, 20) : []
  return { estimativas, ignoradas, fontes }
}
