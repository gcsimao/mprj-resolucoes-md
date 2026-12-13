/**
 * Busca temática por artigo na Legislação Estruturante (referencia-base/) para o Assistente IA.
 * O índice `static/ai-ref-index.json` traz só as palavras distintas de cada artigo vigente
 * (gerado por scripts/4_build_ai_index.py); o texto do artigo vem depois da página HTML do diploma.
 * Funções puras (sem DOM), testáveis em Node. Também dá os termos e a pontuação usados para
 * escolher artigos dentro de uma página já baixada (rankArticles, em ai-chat-referencia.ts).
 */
import { expandQuery, normalizeText, PT_STOPWORDS, type PreparedIndex } from "./ai-chat-search"
import { isStemmable, stemPt } from "./pt-stemmer"
import { stripConversational } from "./query-conversational"

/** [índice do diploma em `slugs`, âncora exata (art-35, adct-art-2), índice da seção em `secs`, palavras] */
export type AiRefIndexRow = [number, string, number, string]

export interface AiRefIndex {
  version: number
  slugs: string[]
  secs: string[]
  a: AiRefIndexRow[]
}

export interface RefTerm {
  stem: string
  /** 1 = palavra da pergunta; < 1 = sinônimo vindo de synonyms.json */
  weight: number
  literal: boolean
  /** radical conservador em português (pt-stemmer), usado só como reforço quando o prefixo não casa */
  pt?: string
}

export interface RefHit {
  /** id do diploma (ex.: "ref-lc-rj-106-2003") */
  id: string
  anchor: string
  sec: string
  score: number
  /** Fração (0–1) do peso das palavras da pergunta encontradas no artigo */
  coverage: number
}

// Palavras de pedido/pergunta que não ajudam a achar o assunto do artigo
const REF_QUERY_STOP = new Set([
  "alguma", "algum", "algumas", "alguns", "existe", "existem", "tem", "temos", "norma", "normas", "regra", "regras",
  "qual", "quais", "artigo", "artigos", "dispositivo", "dispositivos", "preve", "previsto", "prevista", "trata",
  "segundo", "conforme", "sobre", "favor", "quero", "queria", "gostaria", "preciso", "saber", "explique", "explica",
  "fala", "falam", "fale", "falar", "diga", "dizer", "dizem", "resuma", "resumo", "faca", "fazer", "faz", "modelo", "minuta", "redija",
  "redigir", "elabore", "elaborar", "escreva", "escrever", "exemplo", "caso", "numa", "num", "dessa", "desse",
  "deste", "desta", "nesse", "nessa", "neste", "nesta", "isso", "aqui", "agora", "ainda", "tambem", "sempre",
  "acervo", "wiki", "lei", "leis", "federal", "estadual", "complementar", "constituicao", "texto", "meus", "minhas",
  "nossos", "nossas", "seus", "suas", "pode", "podem", "posso", "poderia", "devo", "deve", "devem", "esta", "estao",
  "tipo", "coisa", "coisas", "forma", "para", "pela", "pelo", "pelas", "pelos", "como", "quando", "onde",
  // "ofício" na pergunta é quase sempre o documento pedido ("modelo de ofício"), não o assunto do artigo
  "oficio", "oficios",
])

// Radicais equivalentes: "requisição" (requisic…) casa "requisitar"/"requisitando" (requisit…), sem tocar no synonyms.json
const STEM_FAMILIES: [RegExp, string][] = [
  [/^requisi(?:c|t(?!os?$))/, "requisi"],
  [/^notifica/, "notific"],
  [/^notifiq/, "notific"],
  [/^prerrogativ/, "prerrog"],
  [/^inspe[cç]/, "inspec"],
  [/^fiscaliz/, "fiscaliz"],
  [/^investiga/, "investig"],
  [/^investigu/, "investig"],
]

/** Radical leve para casar singular/plural e conjugações por prefixo ("documentos" → "documen"). */
export function refStem(tok: string): string {
  for (const [re, stem] of STEM_FAMILIES) if (re.test(tok)) return stem
  return tok.slice(0, Math.max(5, Math.min(7, tok.length - 2)))
}

/** Radicais de "poder" pedido na pergunta (requisitar, notificar, inspecionar…): valem o dobro. */
export const POWER_STEMS = new Set(["requisi", "notific", "inspec", "fiscaliz", "investig"])
const termWeight = (stem: string) => (POWER_STEMS.has(stem) ? 2 : 1)

/**
 * Leve preferência pelos diplomas centrais da atuação do MP (Constituição e leis orgânicas): em empate de
 * assunto, o art. 129 da CF ou o art. 35 da LC 106 vêm antes de um artigo parecido de lei setorial.
 */
export const REF_PRIOR: Record<string, number> = {
  "ref-cf-1988": 1.2,
  "ref-lc-rj-106-2003": 1.15,
  "ref-lei-8625-1993": 1.15,
  "ref-lc-75-1993": 1.1,
  "ref-lei-7347-1985": 1.1,
}

function queryTokens(text: string): string[] {
  return normalizeText(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !PT_STOPWORDS.has(t) && !REF_QUERY_STOP.has(t))
}

/**
 * Termos da pergunta para pontuar artigos: palavras próprias (peso 1) + expansões de synonyms.json (peso < 1).
 * `exclude` tira palavras do nome do diploma citado ("ministerio", "publico" numa pergunta sobre a LC 106).
 */
export function buildRefTerms(
  query: string,
  opts: { prepared?: PreparedIndex | null; exclude?: Set<string> } = {},
): RefTerm[] {
  const exclude = opts.exclude ?? new Set<string>()
  const terms = new Map<string, RefTerm>()
  // Conversa ("eu preciso…", "durante o curso de") não é assunto do artigo
  query = stripConversational(query)
  for (const tok of queryTokens(query)) {
    if (exclude.has(tok)) continue
    const stem = refStem(tok)
    if (terms.has(stem)) continue
    const pt = isStemmable(tok) ? stemPt(tok) : undefined
    terms.set(stem, { stem, weight: termWeight(stem), literal: true, ...(pt ? { pt } : {}) })
  }
  if (opts.prepared) {
    let added = 0
    for (const concept of expandQuery(query, opts.prepared).concepts) {
      for (const target of concept.targets) {
        for (const tok of target.tokens) {
          if (tok.length < 4 || REF_QUERY_STOP.has(tok) || exclude.has(tok) || added >= 12) continue
          const stem = refStem(tok)
          if (terms.has(stem)) continue
          terms.set(stem, { stem, weight: 0.6 * target.weightMultiplier, literal: false })
          added++
        }
      }
    }
  }
  return [...terms.values()]
}

/** Palavras normalizadas de um texto, com contagem (para os artigos da página HTML). */
export function tokenCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const t of normalizeText(text).split(/[^a-z0-9]+/)) {
    if (t.length >= 4) counts.set(t, (counts.get(t) || 0) + 1)
  }
  return counts
}

// Palavras que começam igual ao radical mas têm outro sentido ("requisitos" ≠ "requisitar")
const STEM_FALSE_FRIENDS: Record<string, RegExp> = {
  requisi: /^requisitos?$/,
}

/** Ocorrências do radical (por prefixo) nas palavras do artigo. */
export function stemCount(counts: Map<string, number>, stem: string): number {
  const falseFriend = STEM_FALSE_FRIENDS[stem]
  let n = 0
  for (const [tok, c] of counts) if (tok.startsWith(stem) && !falseFriend?.test(tok)) n += c
  return n
}

/** Radical vale menos que o prefixo/termo exato: só reforça a palavra da pergunta que não casou no artigo. */
export const REF_STEM_FALLBACK_FACTOR = 0.65

// Radicais das palavras do artigo, calculados uma vez por mapa de contagem (mesmo padrão de cache por WeakMap)
const ptStemCache = new WeakMap<Map<string, number>, Set<string>>()

function ptStemsOf(counts: Map<string, number>): Set<string> {
  let set = ptStemCache.get(counts)
  if (!set) {
    set = new Set<string>()
    for (const tok of counts.keys()) if (isStemmable(tok)) set.add(stemPt(tok))
    ptStemCache.set(counts, set)
  }
  return set
}

export interface ArticleTokens {
  /** contagem de ocorrências por palavra (vale 1 quando só se conhece o conjunto) */
  counts: Map<string, number>
  /** palavras da seção (Título/Capítulo/Seção) */
  sec: Map<string, number>
}

/** Peso inverso da frequência: radical presente em quase todos os artigos vale pouco. */
export function buildIdf(docs: ArticleTokens[], terms: RefTerm[]): Map<string, number> {
  const idf = new Map<string, number>()
  const n = docs.length || 1
  for (const term of terms) {
    let df = 0
    for (const d of docs) if (stemCount(d.counts, term.stem) > 0) df++
    idf.set(term.stem, Math.log(1 + n / (1 + df)))
  }
  return idf
}

/** Pontua um artigo: soma (peso × idf × frequência saturada) + bônus de seção, multiplicada pela cobertura. */
export function scoreArticle(
  doc: ArticleTokens,
  terms: RefTerm[],
  idf: Map<string, number>,
): { score: number; coverage: number } {
  let score = 0
  let literalTotal = 0
  let literalHit = 0
  for (const term of terms) {
    if (term.literal) literalTotal += term.weight
    const tf = stemCount(doc.counts, term.stem)
    const inSec = stemCount(doc.sec, term.stem) > 0
    if (tf === 0 && !inSec) {
      // Reforço por radical ("execução" ↔ "executar"), com peso menor e cobertura parcial
      if (term.literal && term.pt && ptStemsOf(doc.counts).has(term.pt)) {
        score += REF_STEM_FALLBACK_FACTOR * term.weight * (idf.get(term.stem) ?? 1)
        literalHit += REF_STEM_FALLBACK_FACTOR * term.weight
      }
      continue
    }
    const w = term.weight * (idf.get(term.stem) ?? 1)
    if (tf > 0) score += w * (1 + 0.3 * Math.log(tf))
    if (inSec) score += 0.6 * w
    if (term.literal) literalHit += term.weight
  }
  const coverage = literalTotal > 0 ? literalHit / literalTotal : 0
  return { score: score * (1 + coverage), coverage }
}

function setCounts(tokens: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const t of tokens.split(" ")) if (t) m.set(t, 1)
  return m
}

interface PreparedRefIndex {
  docs: ArticleTokens[]
}

const preparedCache = new WeakMap<AiRefIndex, PreparedRefIndex>()

function prepareRefIndex(index: AiRefIndex): PreparedRefIndex {
  const cached = preparedCache.get(index)
  if (cached) return cached
  const secTokens = index.secs.map((s) => tokenCounts(s))
  const docs = index.a.map((row) => ({ counts: setCounts(row[3]), sec: secTokens[row[2]] ?? new Map() }))
  const prepared = { docs }
  preparedCache.set(index, prepared)
  return prepared
}

export interface RefSearchOptions {
  /** ids dos diplomas permitidos pelo filtro do acervo (null = todos) */
  allowedIds?: Set<string> | null
  /** quantos artigos devolver */
  max?: number
  /** teto de artigos por diploma (diversidade: CF, LC 106 e Lei 8.625 não se excluem) */
  perDiploma?: number
  /** fração mínima das palavras da pergunta no artigo (padrão: 0,5 com 2+ palavras) */
  minCoverage?: number
}

function rankAll(
  index: AiRefIndex,
  prepared: PreparedRefIndex,
  terms: RefTerm[],
  allowedIds: Set<string> | null,
  minCoverage: number,
): RefHit[] {
  const idf = buildIdf(prepared.docs, terms)
  const scored: RefHit[] = []
  index.a.forEach((row, i) => {
    const id = index.slugs[row[0]]
    if (!id || (allowedIds && !allowedIds.has(id))) return
    const { score, coverage } = scoreArticle(prepared.docs[i], terms, idf)
    if (score <= 0 || coverage < minCoverage) return
    scored.push({ id, anchor: row[1], sec: index.secs[row[2]] ?? "", score: score * (REF_PRIOR[id] ?? 1), coverage })
  })
  scored.sort((a, b) => b.score - a.score)
  const top = scored[0]?.score ?? 0
  return scored.filter((h) => h.score >= top * 0.35)
}

/**
 * Artigos da referencia-base/ mais pertinentes aos termos da pergunta, com diversidade por diploma.
 * Quando a pergunta pede um ato de poder (requisitar, notificar, inspecionar…) no meio de um caso concreto
 * ("ofício de requisição de inspeção ambiental numa empresa…"), busca também só por esse poder e intercala
 * os dois resultados: o caso não abafa os artigos que dão o poder ao MP.
 */
export function searchRefArticles(index: AiRefIndex, terms: RefTerm[], opts: RefSearchOptions = {}): RefHit[] {
  const literalTerms = terms.filter((t) => t.literal)
  if (!index?.a?.length || literalTerms.length === 0) return []
  const { allowedIds = null, max = 3, perDiploma = 2 } = opts
  const prepared = prepareRefIndex(index)
  // Com 2+ palavras na pergunta, o artigo precisa ter pelo menos metade delas (evita casar só "público")
  const minCoverage = opts.minCoverage ?? (literalTerms.length >= 2 ? 0.5 : 0)
  const main = rankAll(index, prepared, terms, allowedIds, minCoverage)
  const powerTerms = literalTerms.filter((t) => POWER_STEMS.has(t.stem))
  // Só quando o caso concreto dilui a busca (melhor artigo com menos de 3/4 das palavras da pergunta)
  const diluted = !main[0] || main[0].coverage < 0.75
  const power =
    diluted && powerTerms.length > 0 && powerTerms.length < literalTerms.length
      ? rankAll(index, prepared, powerTerms, allowedIds, 1)
      : []
  const merged: RefHit[] = []
  for (let i = 0; i < Math.max(main.length, power.length); i++) {
    if (main[i]) merged.push(main[i])
    if (power[i]) merged.push(power[i])
  }
  const seen = new Set<string>()
  const perId = new Map<string, number>()
  const out: RefHit[] = []
  for (const hit of merged) {
    if (out.length >= max) break
    const key = `${hit.id}#${hit.anchor}`
    const n = perId.get(hit.id) || 0
    if (seen.has(key) || n >= perDiploma) continue
    seen.add(key)
    perId.set(hit.id, n + 1)
    out.push(hit)
  }
  return out
}

/** Pergunta que pede lei, prerrogativa, Constituição ou base legal: a legislação vai à frente. */
export function asksForLaw(query: string): boolean {
  const q = ` ${normalizeText(query).replace(/[^a-z0-9]+/g, " ")} `
  return /\s(lei|leis|legal|legais|legislac\w*|prerrogativ\w*|constituic\w*|constitucional\w*|codigo|estatuto|poder requisitorio|base legal|fundamento legal|fundamentacao legal|amparo legal|previsao legal)\s/.test(
    q,
  )
}

/** Abaixo disso a melhor resolução casou pouco (ex.: uma palavra só no excerto). */
export const RESOLUTION_WEAK_SCORE = 5

export type RefRole = "none" | "support" | "lead"

/** Limites da busca temática conforme o papel: apoio = até 3; à frente = até 5, no máx. 2 por diploma. */
export const REF_ROLE_LIMITS: Record<Exclude<RefRole, "none">, { max: number; perDiploma: number }> = {
  support: { max: 3, perDiploma: 2 },
  lead: { max: 5, perDiploma: 2 },
}

/**
 * Papel dos artigos achados pela busca temática e quais deles entram no contexto.
 * - "lead": a pergunta pede lei/prerrogativa/Constituição, ou as resoluções pontuaram baixo/zero;
 * - "support": as resoluções responderam bem; os artigos entram só como apoio complementar.
 * Fora das perguntas sobre lei, só passam artigos com 3/4 ou mais das palavras da pergunta (e 2+ palavras):
 * "NF criminal" ou "home office" não arrastam artigos soltos da CF para o contexto.
 */
export function selectRefHits(
  hits: RefHit[],
  params: { lawQuestion: boolean; literalCount: number; resolutionCount: number; resolutionTopScore: number },
): { role: RefRole; hits: RefHit[] } {
  const good = params.lawQuestion
    ? hits
    : params.literalCount >= 2
      ? hits.filter((h) => h.coverage >= 0.75)
      : []
  if (good.length === 0) return { role: "none", hits: [] }
  const role: RefRole =
    params.lawQuestion || params.resolutionCount === 0 || params.resolutionTopScore < RESOLUTION_WEAK_SCORE
      ? "lead"
      : "support"
  return { role, hits: good.slice(0, REF_ROLE_LIMITS[role].max) }
}

let refIndexPromise: Promise<AiRefIndex> | null = null

/** Baixa o índice por artigo só quando o chat precisa (uma vez por sessão da página; falha = tenta de novo depois). */
export function loadRefIndex(url: string): Promise<AiRefIndex> {
  if (!refIndexPromise) {
    refIndexPromise = fetch(url)
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        const data = (await resp.json()) as AiRefIndex
        if (!Array.isArray(data?.a) || !Array.isArray(data?.slugs)) throw new Error("índice de artigos inválido")
        return data
      })
      .catch((err) => {
        refIndexPromise = null
        throw err
      })
  }
  return refIndexPromise
}
