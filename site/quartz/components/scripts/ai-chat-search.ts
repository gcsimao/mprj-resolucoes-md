/**
 * Busca lexical do Assistente IA no ai-index.json (sem DOM): expansão por sinônimos,
 * pontuação por campo, recorte do Filtro Global (FEAT-014) e modo cronológico/de recorte.
 * Separado de ai-chat.inline.ts para ser testável no Node.
 */
import type { AiRefDiploma } from "./ai-chat-referencia"
import { normalizeSlug } from "./acervo-filter"
import { isStemmable, stemPt, stemSet } from "./pt-stemmer"
import { stripConversational } from "./query-conversational"

export interface AiIndexItem {
  slug: string
  id?: string
  colecao: string
  tipo_ato?: string
  numero: string
  ano: number | null
  data_publicacao?: string
  titulo: string
  status: string
  area: string
  tema: string
  assunto: string
  ementa: string
  altera: string[]
  alterada_por: string[]
  revoga: string[]
  revogada_por: string[]
  excerto: string
}

export interface AiSynonyms {
  acronyms: Record<string, string[]>
  phrases: Record<string, string[]>
}

export interface AiIndexPayload {
  version: number
  collections: Record<string, string>
  total: number
  synonyms?: AiSynonyms
  items: AiIndexItem[]
  /** Legislação Estruturante (referencia-base/): só metadados + sumário; o texto vem sob demanda. */
  referencias?: AiRefDiploma[]
}

export interface QueryExpansionInfo {
  trigger: string
  targets: string[]
}

export const PT_STOPWORDS = new Set([
  "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das",
  "em", "no", "na", "nos", "nas", "por", "pelo", "pela", "pelos", "pelas", "para",
  "com", "sem", "sob", "sobre", "entre", "ate", "apos", "ante", "contra", "desde",
  "que", "qual", "quais", "quem", "onde", "como", "quando", "porque", "se", "ou",
  "e", "mas", "nem", "tambem", "ja", "nao", "sim", "muito", "mais", "menos", "bem",
  "ser", "estar", "ter", "haver", "fazer", "pode", "podem", "deve", "devem", "ha",
  "foi", "sao", "era", "esta", "este", "isto", "esse", "essa", "isso",
  "aquele", "aquela", "aquilo", "meu", "minha", "seu", "sua", "nosso", "nossa",
  "art", "artigo", "resolucao", "resolucoes", "dispoe",
])

export function getActOriginLabel(item: AiIndexItem): string {
  if (item.tipo_ato && item.tipo_ato.trim()) return item.tipo_ato.trim()
  if (item.colecao === "conjuntas") return "Resolução Conjunta GPGJ/CGMP"
  if (item.colecao === "cnmp") return "Resolução CNMP"
  return "Resolução GPGJ"
}

export function resolveRelatedItem(
  ref: string,
  srcCol: string,
  byId: Map<string, AiIndexItem>,
  gpgjByNum: Map<string, AiIndexItem>,
): AiIndexItem | undefined {
  const direct = byId.get(ref)
  if (direct) return direct
  if (srcCol === "gpgj") {
    return gpgjByNum.get(ref)
  }
  return undefined
}

export function normalizeText(str: string): string {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

export function normalizePadded(str: string): string {
  const clean = normalizeText(str).replace(/[^a-z0-9]+/g, " ").trim()
  return clean ? ` ${clean} ` : " "
}

export function tokenize(str: string, protectedKeys?: Set<string>): string[] {
  return normalizeText(str)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2 && (!PT_STOPWORDS.has(t) || Boolean(protectedKeys?.has(t))))
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function matchTokenInPadded(paddedField: string, tok: string): boolean {
  if (!tok) return false
  if (tok.length <= 3) {
    return paddedField.includes(` ${tok} `)
  }
  return paddedField.includes(` ${tok}`)
}

export function matchPhraseInPadded(paddedField: string, phrase: string): boolean {
  if (!phrase) return false
  return paddedField.includes(` ${phrase} `)
}

export interface PreparedDoc {
  item: AiIndexItem
  fields: {
    assunto: string
    titulo: string
    tema: string
    ementa: string
    area: string
    excerto: string
  }
  allPadded: string
}

export interface PreparedPhraseTrigger {
  key: string
  regex: RegExp
  targets: string[]
  requiresUppercase: boolean
}

export interface PreparedIndex {
  docs: PreparedDoc[]
  byId: Map<string, AiIndexItem>
  gpgjByNum: Map<string, AiIndexItem>
  acronymKeys: Set<string>
  acronyms: Record<string, string[]>
  phraseTriggers: PreparedPhraseTrigger[]
}

export const preparedIndexCache = new WeakMap<AiIndexPayload, PreparedIndex>()

export function getPreparedIndex(index: AiIndexPayload): PreparedIndex {
  const cached = preparedIndexCache.get(index)
  if (cached) return cached

  const byId = new Map<string, AiIndexItem>()
  const gpgjByNum = new Map<string, AiIndexItem>()
  const docs: PreparedDoc[] = []

  for (const item of index.items) {
    const stem = item.id || item.slug.split("/").pop() || item.slug
    byId.set(stem, item)
    if (item.colecao === "gpgj" && item.numero && !gpgjByNum.has(item.numero)) {
      gpgjByNum.set(item.numero, item)
    }

    const originLabel = getActOriginLabel(item)
    const assunto = normalizePadded(item.assunto)
    const titulo = normalizePadded(`${originLabel} ${item.titulo}`)
    const tema = normalizePadded(item.tema)
    const ementa = normalizePadded(item.ementa)
    const area = normalizePadded(item.area)
    const excerto = normalizePadded(item.excerto)
    const allPadded = `${assunto}${titulo}${tema}${ementa}${area}${excerto}`

    docs.push({
      item,
      fields: { assunto, titulo, tema, ementa, area, excerto },
      allPadded,
    })
  }

  const acronyms = index.synonyms?.acronyms ?? {}
  const phrases = index.synonyms?.phrases ?? {}
  const acronymKeys = new Set(Object.keys(acronyms))

  // Ordena gatilhos de frases do mais longo para o mais curto para priorizar expressões específicas
  const phraseTriggers: PreparedPhraseTrigger[] = Object.entries(phrases)
    .sort((a, b) => b[0].length - a[0].length)
    .map(([key, targets]) => {
      const words = key.split(" ").filter(Boolean)
      const pattern = words
        .map((w) => (w.length >= 4 && !w.endsWith("s") ? `${escapeRegExp(w)}s?` : escapeRegExp(w)))
        .join(" ")
      const requiresUppercase = words.length === 1 && (PT_STOPWORDS.has(key) || key === "cai")
      return {
        key,
        regex: new RegExp(`(?<= )(${pattern})(?= )`, "g"),
        targets,
        requiresUppercase,
      }
    })

  const prepared: PreparedIndex = {
    docs,
    byId,
    gpgjByNum,
    acronymKeys,
    acronyms,
    phraseTriggers,
  }
  preparedIndexCache.set(index, prepared)
  return prepared
}

export interface ExpandedTarget {
  phrase: string
  tokens: string[]
  weightMultiplier: number
}

export interface QueryConcept {
  trigger: string
  literalPhrase: string
  originalTokens: string[]
  targets: ExpandedTarget[]
}

export interface ExpandedQuery {
  concepts: QueryConcept[]
  allOriginalTokens: string[]
  expansions: QueryExpansionInfo[]
}

export function buildExpandedTargets(rawTargets: string[], protectedKeys: Set<string>): ExpandedTarget[] {
  return rawTargets
    .map((phrase, idx) => {
      const cleanPhrase = normalizeText(phrase).replace(/[^a-z0-9]+/g, " ").trim()
      const tokens = tokenize(cleanPhrase, protectedKeys)
      const weightMultiplier = idx === 0 ? 1.0 : idx === 1 ? 0.85 : 0.65
      return { phrase: cleanPhrase, tokens, weightMultiplier }
    })
    .filter((t) => t.phrase.length > 0)
}

export function expandQuery(query: string, prepared: PreparedIndex): ExpandedQuery {
  const paddedQuery = normalizePadded(query)
  const allOriginalTokens = tokenize(query, prepared.acronymKeys)
  const concepts: QueryConcept[] = []
  const expansions: QueryExpansionInfo[] = []

  // 1. Detectar gatilhos de phrases (com suporte a plural simples s? em palavras >= 4 chars)
  const matchedSpans: { start: number; end: number }[] = []
  const absorbedTokenCounts = new Map<string, number>()

  for (const trig of prepared.phraseTriggers) {
    if (trig.requiresUppercase) {
      const upperRe = new RegExp(`\\b${escapeRegExp(trig.key.toUpperCase())}\\b`)
      if (!upperRe.test(query)) continue
    }

    trig.regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = trig.regex.exec(paddedQuery)) !== null) {
      const start = m.index
      const end = start + m[1].length
      const overlaps = matchedSpans.some((s) => !(end <= s.start || start >= s.end))
      if (overlaps) continue

      matchedSpans.push({ start, end })
      const matchedLiteral = m[1].trim()
      const litTokens = trig.requiresUppercase ? [] : tokenize(matchedLiteral, prepared.acronymKeys)
      for (const lt of litTokens) {
        absorbedTokenCounts.set(lt, (absorbedTokenCounts.get(lt) || 0) + 1)
      }

      const targets = buildExpandedTargets(trig.targets, prepared.acronymKeys)
      concepts.push({
        trigger: matchedLiteral,
        literalPhrase: matchedLiteral,
        originalTokens: litTokens,
        targets,
      })
      const displayTargets = trig.targets.filter((t) => t !== matchedLiteral)
      if (displayTargets.length > 0) {
        expansions.push({
          trigger: trig.requiresUppercase ? matchedLiteral.toUpperCase() : matchedLiteral,
          targets: displayTargets,
        })
      }
      break
    }
  }

  // 2. Processar tokens originais remanescentes (incluindo siglas em acronyms)
  const seenTokens = new Set<string>()
  for (const tok of allOriginalTokens) {
    const absorbed = absorbedTokenCounts.get(tok) || 0
    if (absorbed > 0) {
      absorbedTokenCounts.set(tok, absorbed - 1)
      continue
    }
    if (seenTokens.has(tok)) continue
    seenTokens.add(tok)

    const acroTargets = prepared.acronyms[tok]
    if (acroTargets && acroTargets.length > 0) {
      const targets = buildExpandedTargets(acroTargets, prepared.acronymKeys)
      concepts.push({
        trigger: tok.toUpperCase(),
        literalPhrase: tok,
        originalTokens: [tok],
        targets,
      })
      expansions.push({
        trigger: tok.toUpperCase(),
        targets: acroTargets,
      })
    } else {
      concepts.push({
        trigger: tok,
        literalPhrase: tok,
        originalTokens: [tok],
        targets: [],
      })
    }
  }

  return { concepts, allOriginalTokens, expansions }
}

export function extractQueryNumbers(query: string): Set<string> {
  const nums = new Set<string>()
  const matches = query.matchAll(/\b(\d{1,2}\.\d{3}|\d{1,4})(?:\s*\/\s*\d{2,4})?\b/g)
  for (const m of matches) {
    const cleaned = m[1].replace(/\./g, "").replace(/^0+/, "")
    if (cleaned) {
      const n = parseInt(cleaned, 10)
      if (n >= 1 && n <= 9999 && !(n >= 1975 && n <= 2035)) {
        nums.add(String(n))
      }
    }
  }
  return nums
}

export const FIELD_KEYS = ["assunto", "titulo", "tema", "ementa", "area", "excerto"] as const
export type SearchFieldKey = (typeof FIELD_KEYS)[number]

export const LITERAL_WEIGHTS: Record<SearchFieldKey, number> = {
  assunto: 6.5,
  titulo: 6,
  tema: 6,
  ementa: 4.5,
  area: 3,
  excerto: 2,
}

export const PHRASE_WEIGHTS: Record<SearchFieldKey, number> = {
  assunto: 9,
  titulo: 8.5,
  tema: 8.5,
  ementa: 8.5,
  area: 4,
  excerto: 5,
}

/** Radical vale menos que o termo exato: só reforça quando a palavra da pergunta não casou no campo. */
export const STEM_FALLBACK_FACTOR = 0.65

type DocStems = Record<SearchFieldKey, Set<string>>
const docStemsCache = new WeakMap<PreparedDoc, DocStems>()

/** Radicais de cada campo da norma, calculados uma vez e guardados (mesmo padrão do normalizePadded). */
export function getDocStems(doc: PreparedDoc): DocStems {
  const cached = docStemsCache.get(doc)
  if (cached) return cached
  const stems = {} as DocStems
  for (const key of FIELD_KEYS) stems[key] = stemSet(doc.fields[key])
  docStemsCache.set(doc, stems)
  return stems
}

/** Radical de cada palavra da pergunta (null = curta, sigla ou com número: só vale o casamento exato). */
export function conceptTokenStems(concept: QueryConcept, protectedKeys?: ReadonlySet<string>): (string | null)[] {
  return concept.originalTokens.map((tok) => (isStemmable(tok) && !protectedKeys?.has(tok) ? stemPt(tok) : null))
}

/**
 * Reforço por radical ("arquivar" ↔ "arquivamento") para quando o conceito não casou nada na norma pelo
 * termo exato, frase ou sinônimo. Vale só o melhor campo, a 0,65× do peso exato, e não entra no bônus de
 * "casou vários conceitos"; assim nunca supera um casamento exato no mesmo campo.
 */
export function stemScoreOnDoc(
  concept: QueryConcept,
  doc: PreparedDoc,
  tokenStems: (string | null)[] = conceptTokenStems(concept),
): number {
  if (!tokenStems.some(Boolean)) return 0
  const stems = getDocStems(doc)
  let best = 0
  for (const fieldKey of FIELD_KEYS) {
    const fieldPadded = doc.fields[fieldKey]
    const fieldStems = stems[fieldKey]
    let usedStem = false
    const allMatch = concept.originalTokens.every((tok, i) => {
      if (matchTokenInPadded(fieldPadded, tok)) return true
      const st = tokenStems[i]
      if (st && fieldStems.has(st)) {
        usedStem = true
        return true
      }
      return false
    })
    if (!allMatch || !usedStem) continue
    const base = concept.originalTokens.length === 1 ? LITERAL_WEIGHTS[fieldKey] : PHRASE_WEIGHTS[fieldKey] * 0.85
    best = Math.max(best, base * STEM_FALLBACK_FACTOR)
  }
  return best
}

export function scoreConceptOnDoc(concept: QueryConcept, doc: PreparedDoc): number {
  let conceptScore = 0
  let matchedLiteral = false
  let matchedExpanded = false

  for (const fieldKey of FIELD_KEYS) {
    const fieldPadded = doc.fields[fieldKey]
    let bestFieldScore = 0

    // 1. Match literal do conceito (preserva tokens originais)
    if (concept.originalTokens.length === 1) {
      if (matchTokenInPadded(fieldPadded, concept.originalTokens[0])) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, LITERAL_WEIGHTS[fieldKey])
      }
    } else if (concept.originalTokens.length > 1) {
      if (matchPhraseInPadded(fieldPadded, concept.literalPhrase)) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, PHRASE_WEIGHTS[fieldKey])
      } else if (concept.originalTokens.every((litTok) => matchTokenInPadded(fieldPadded, litTok))) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, PHRASE_WEIGHTS[fieldKey] * 0.85)
      }
    }

    // 2. Match das frases expandidas (melhor match por campo, com decaimento de especificidade)
    for (const target of concept.targets) {
      const isDistinctExpansion = target.phrase !== concept.literalPhrase
      if (target.tokens.length === 1) {
        // Sinônimo de 1 palavra usa LITERAL_WEIGHTS (nunca supera o termo literal nem infla como frase multi-palavra)
        if (matchTokenInPadded(fieldPadded, target.tokens[0])) {
          if (isDistinctExpansion) matchedExpanded = true
          const sc = LITERAL_WEIGHTS[fieldKey] * 0.85 * target.weightMultiplier
          if (sc > bestFieldScore) bestFieldScore = sc
        }
      } else if (matchPhraseInPadded(fieldPadded, target.phrase)) {
        if (isDistinctExpansion) matchedExpanded = true
        const sc = PHRASE_WEIGHTS[fieldKey] * target.weightMultiplier
        if (sc > bestFieldScore) bestFieldScore = sc
      } else if (target.tokens.length >= 2) {
        // Fallback suave no mesmo campo (cobre plurais/preposições: "noticias de fato", "pecas de informacao")
        const allInField = target.tokens.every((pt) => matchTokenInPadded(fieldPadded, pt))
        if (allInField) {
          if (isDistinctExpansion) matchedExpanded = true
          const sc = PHRASE_WEIGHTS[fieldKey] * 0.65 * target.weightMultiplier
          if (sc > bestFieldScore) bestFieldScore = sc
        }
      }
    }

    conceptScore += bestFieldScore
  }

  // Bônus discreto de confirmação dupla quando a norma traz tanto a sigla/termo literal quanto a expansão
  if (matchedLiteral && matchedExpanded) {
    conceptScore += 2.0
  }

  // Fallback suave distribuído entre campos do mesmo documento quando nenhum campo isolado casou
  if (conceptScore === 0 && concept.targets.length > 0) {
    let bestCross = 0
    for (const target of concept.targets) {
      if (target.tokens.length >= 2 && target.tokens.every((pt) => matchTokenInPadded(doc.allPadded, pt))) {
        bestCross = Math.max(bestCross, 3.0 * target.weightMultiplier)
      }
    }
    conceptScore += bestCross
  }

  return conceptScore
}

export function searchIndex(
  index: AiIndexPayload,
  query: string,
  includeRevoked: boolean,
  topK = 8,
  allowedSlugs: Set<string> | null = null,
  opts: SearchOptions = {},
): SearchResult {
  const prepared = getPreparedIndex(index)
  // Conversa ("eu preciso…", "em algum momento", "durante o curso de") não é assunto da busca
  query = stripConversational(query)
  // FEAT-014: recorte do Filtro Global do Acervo (null = sem recorte)
  const inScope = (slug: string) => !allowedSlugs || allowedSlugs.has(normalizeSlug(slug))
  const sq = analyzeScopeQuery(query, prepared.acronymKeys)
  // Situação citada na pergunta ("última norma revogada") vale como critério; sem ela, vale o "Incluir revogadas"
  const statusAllowed = (item: AiIndexItem) =>
    sq.statuses.size > 0
      ? sq.statuses.has(item.status)
      : includeRevoked || (item.status !== "revogada" && item.status !== "exaurida")

  // Caso A: pergunta só de recorte/cronologia ("qual a última norma revogada") → ordena por data, sem match léxico
  if (sq.chrono && opts.allowChrono !== false) {
    const eligible = prepared.docs
      .map((d) => d.item)
      .filter(
        (item) =>
          inScope(item.slug) &&
          statusAllowed(item) &&
          colecaoAllowed(item, sq.colecoes) &&
          (sq.anos.size === 0 || (item.ano !== null && sq.anos.has(item.ano))),
      )
    const primary = sortChrono(eligible, sq.order).slice(0, topK)
    return {
      primary,
      related: collectRelated(primary, prepared, inScope),
      expansions: [],
      mode: "chrono",
      order: sq.order,
      eligibleTotal: eligible.length,
      criteria: describeCriteria(sq),
      topScore: STRONG_MATCH_SCORE,
    }
  }

  // Caso C: tema + palavra temporal ("última resolução sobre teletrabalho") → busca só pelo tema, com desempate por data
  const lexicalQuery = sq.temporal ? sq.thematicQuery || query : query
  const qNorm = normalizeText(lexicalQuery)
  const { concepts, allOriginalTokens, expansions } = expandQuery(lexicalQuery, prepared)
  const conceptStems = concepts.map((c) => conceptTokenStems(c, prepared.acronymKeys))
  const qNumbers = extractQueryNumbers(query)
  const asksCnmp = /\bcnmp\b/.test(qNorm)
  const asksConjunta = /\bconjunta|\bcgmp\b/.test(qNorm)
  const asksGpgj = /\bgpgj\b/.test(qNorm)

  const scored: { item: AiIndexItem; score: number }[] = []

  for (const doc of prepared.docs) {
    const item = doc.item
    // O recorte vem ANTES de qualquer exceção (inclusive número exato citado na pergunta)
    if (!inScope(item.slug)) continue
    const isExactNum = Boolean(item.numero && qNumbers.has(item.numero))
    if (!includeRevoked && (item.status === "revogada" || item.status === "exaurida") && !isExactNum) {
      continue
    }

    let score = 0
    if (isExactNum) {
      score += 40
      if (asksCnmp && item.colecao === "cnmp") score += 25
      else if (asksConjunta && (item.colecao === "conjuntas" || (item.tipo_ato || "").toLowerCase().includes("conjunt"))) score += 25
      else if (asksGpgj && item.colecao === "gpgj") score += 25
    }

    if (concepts.length > 0) {
      let matchedConcepts = 0
      let stemScore = 0
      concepts.forEach((concept, ci) => {
        const conceptScore = scoreConceptOnDoc(concept, doc)
        if (conceptScore > 0) {
          matchedConcepts++
          score += conceptScore
        } else {
          stemScore += stemScoreOnDoc(concept, doc, conceptStems[ci])
        }
      })
      if (matchedConcepts > 1) {
        score *= 1 + (matchedConcepts / concepts.length) * 0.75
      }
      score += stemScore
      // Bônus de fidelidade literal quando a consulta tem >= 2 termos originais e todos aparecem literalmente
      if (
        allOriginalTokens.length >= 2 &&
        allOriginalTokens.every((t) => matchTokenInPadded(doc.allPadded, t))
      ) {
        score += 6
      }
    }

    if (score > 0) {
      if (asksCnmp && item.colecao === "cnmp") score += 4
      if (asksConjunta && (item.colecao === "conjuntas" || (item.tipo_ato || "").toLowerCase().includes("conjunt"))) score += 4
      if (asksGpgj && item.colecao === "gpgj") score += 3
      if (item.status === "vigente" || item.status === "alterada") {
        score += 0.6
      }
      if (item.ano) {
        score += Math.max(0, (item.ano - 1975) / 500)
        if (sq.temporal) {
          // desempate leve no sentido pedido (mais recente ou mais antiga), sem superar a relevância do tema
          score += sq.order === "desc" ? Math.max(0, (item.ano - 1975) / 100) : Math.max(0, (2035 - item.ano) / 100)
        }
      }
      scored.push({ item, score })
    }
  }

  scored.sort((a, b) => b.score - a.score)

  // Caso B: recorte pequeno (até 10 normas) sem match nas ementas/excertos → manda o recorte inteiro para o modelo ler
  if (
    scored.length === 0 &&
    allowedSlugs &&
    allowedSlugs.size <= SMALL_SCOPE_MAX &&
    opts.allowScopeFallback !== false
  ) {
    const eligible = prepared.docs.map((d) => d.item).filter((item) => inScope(item.slug) && statusAllowed(item))
    if (eligible.length > 0) {
      const primary = sortChrono(eligible, "desc").slice(0, SMALL_SCOPE_MAX)
      return {
        primary,
        related: collectRelated(primary, prepared, inScope),
        expansions,
        mode: "scope",
        order: "desc",
        eligibleTotal: eligible.length,
        criteria: describeCriteria(sq),
        topScore: STRONG_MATCH_SCORE,
      }
    }
  }

  const primary = scored.slice(0, topK).map((s) => s.item)
  return {
    primary,
    related: collectRelated(primary, prepared, inScope),
    expansions,
    mode: "lexical",
    order: sq.order,
    eligibleTotal: null,
    criteria: [],
    topScore: scored[0]?.score ?? 0,
  }
}

/** Modificadoras/revogadoras posteriores e normas-mãe vigentes das normas recuperadas (até 6, dentro do recorte). */
function collectRelated(
  primary: AiIndexItem[],
  prepared: PreparedIndex,
  inScope: (slug: string) => boolean,
): AiIndexItem[] {
  const seenSlugs = new Set(primary.map((i) => i.slug))
  const related: AiIndexItem[] = []
  // 1º laço: prioriza modificadoras e revogadoras posteriores (vigência) de todos os top resultados
  for (const item of primary) {
    for (const relRef of [...(item.alterada_por || []), ...(item.revogada_por || [])]) {
      const relItem = resolveRelatedItem(relRef, item.colecao, prepared.byId, prepared.gpgjByNum)
      if (relItem && inScope(relItem.slug) && !seenSlugs.has(relItem.slug)) {
        seenSlugs.add(relItem.slug)
        related.push(relItem)
      }
    }
  }
  // 2º laço: preenche vagas restantes com normas-mãe vigentes/alteradas referenciadas em `altera`
  for (const item of primary) {
    if (related.length >= 6) break
    for (const relRef of item.altera || []) {
      const relItem = resolveRelatedItem(relRef, item.colecao, prepared.byId, prepared.gpgjByNum)
      if (
        relItem &&
        inScope(relItem.slug) &&
        (relItem.status === "vigente" || relItem.status === "alterada") &&
        !seenSlugs.has(relItem.slug)
      ) {
        seenSlugs.add(relItem.slug)
        related.push(relItem)
        if (related.length >= 6) break
      }
    }
  }

  return related.slice(0, 6)
}

// ---------------------------------------------------------------------------
// Perguntas cronológicas, panorâmicas e sobre o recorte filtrado
// ---------------------------------------------------------------------------

export interface SearchOptions {
  /** false: nunca usar o modo cronológico (ex.: diploma da referencia-base/ citado na pergunta). */
  allowChrono?: boolean
  /** false: não mandar o recorte pequeno inteiro quando a busca por palavras não acha nada. */
  allowScopeFallback?: boolean
}

export interface SearchResult {
  primary: AiIndexItem[]
  related: AiIndexItem[]
  expansions: QueryExpansionInfo[]
  /** lexical: busca por palavras; chrono: ordenação por data (Caso A); scope: recorte pequeno inteiro (Caso B). */
  mode: "lexical" | "chrono" | "scope"
  order: "desc" | "asc"
  /** Quantas normas atendem aos critérios (só nos modos chrono e scope). */
  eligibleTotal: number | null
  /** Critérios lidos da pergunta (situação, acervo, ano), em texto. */
  criteria: string[]
  /** Pontuação da 1ª norma na busca por palavras (modos chrono/scope: STRONG_MATCH_SCORE). */
  topScore: number
}

/** Teto do Caso B: recortes maiores que isso não vão inteiros ao modelo. */
export const SMALL_SCOPE_MAX = 10
/** topScore dos modos chrono/scope: não são buscas por palavras, então nunca contam como resultado fraco. */
export const STRONG_MATCH_SCORE = 1000

const CHRONO_DESC_WORDS = new Set([
  "ultima", "ultimas", "ultimo", "ultimos", "recente", "recentes", "nova", "novas", "novo", "novos",
  "novidade", "novidades",
])
const CHRONO_ASC_WORDS = new Set(["primeira", "primeiras", "primeiro", "primeiros", "antiga", "antigas", "antigo", "antigos"])
/** Pedem panorama/lista do recorte, sem dizer o tema. */
const PANORAMA_WORDS = new Set([
  "quais", "quantas", "quantos", "todas", "todos", "listar", "liste", "lista", "resumo", "resuma", "resumir",
  "mostre", "mostrar", "existem", "existe", "norma", "normas", "ato", "atos", "filtro", "recorte", "acervo",
  "publicada", "publicadas", "publicado", "publicados", "editada", "editadas", "desse", "deste", "nesse", "neste",
  "dele", "dela",
])
const STATUS_WORDS: Record<string, string> = {
  vigente: "vigente", vigentes: "vigente",
  alterada: "alterada", alteradas: "alterada",
  revogada: "revogada", revogadas: "revogada",
  exaurida: "exaurida", exauridas: "exaurida",
}
const COLECAO_WORDS: Record<string, string[]> = {
  gpgj: ["gpgj"],
  cnmp: ["cnmp"],
  conjunta: ["conjuntas"],
  conjuntas: ["conjuntas"],
  mprj: ["gpgj", "conjuntas"],
}
const YEAR_RE = /^(19[7-9]\d|20[0-3]\d)$/

export interface ScopeQuery {
  /** Caso A: nenhum termo de tema sobra depois de tirar cronologia, panorama e metadados. */
  chrono: boolean
  /** A pergunta tem palavra temporal (última, recente, primeira, antiga…). */
  temporal: boolean
  order: "desc" | "asc"
  statuses: Set<string>
  colecoes: Set<string>
  anos: Set<number>
  /** Pergunta sem as palavras temporais (Caso C), preservando maiúsculas das demais. */
  thematicQuery: string
  /** Termos de tema que sobraram (vazio no Caso A). */
  thematicTokens: string[]
}

/** "primeira instância", "primeiro grau"…: aqui a palavra não pede ordem cronológica. */
const NON_TEMPORAL_NEXT = new Set(["instancia", "instancias", "grau", "graus", "entrancia", "entrancias", "infancia"])

export function analyzeScopeQuery(query: string, protectedKeys?: Set<string>): ScopeQuery {
  const raw = [...query.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    text: m[0],
    start: m.index ?? 0,
    norm: normalizeText(m[0]).replace(/[^a-z0-9]+/g, ""),
  }))
  const statuses = new Set<string>()
  const colecoes = new Set<string>()
  const anos = new Set<number>()
  let hasDesc = false
  let hasAsc = false
  let signal = false
  const thematicTokens: string[] = []
  const temporalIdx = new Set<number>()
  raw.forEach((wd, i) => {
    const w = wd.norm
    if (!w) return
    const isTemporalWord = CHRONO_DESC_WORDS.has(w) || CHRONO_ASC_WORDS.has(w)
    // Nome próprio no meio da frase ("Nova Iguaçu") ou "primeira instância" não são pedido de data
    const properNoun = i > 0 && w.startsWith("nov") && /^\p{Lu}/u.test(wd.text)
    const nonTemporalPair = NON_TEMPORAL_NEXT.has(raw[i + 1]?.norm ?? "")
    if (isTemporalWord && !properNoun && !nonTemporalPair) {
      temporalIdx.add(i)
      signal = true
      if (CHRONO_DESC_WORDS.has(w)) hasDesc = true
      else hasAsc = true
    } else if (STATUS_WORDS[w]) {
      statuses.add(STATUS_WORDS[w])
      signal = true
    } else if (COLECAO_WORDS[w]) {
      for (const c of COLECAO_WORDS[w]) colecoes.add(c)
      signal = true
    } else if (YEAR_RE.test(w)) {
      anos.add(parseInt(w, 10))
      signal = true
    } else if (PANORAMA_WORDS.has(w)) {
      signal = true
    } else if (w.length >= 2 && (!PT_STOPWORDS.has(w) || Boolean(protectedKeys?.has(w)))) {
      thematicTokens.push(w)
    }
  })
  const temporal = hasDesc || hasAsc
  const order: "desc" | "asc" = hasAsc && !hasDesc ? "asc" : "desc"
  const chrono = signal && thematicTokens.length === 0 && extractQueryNumbers(query).size === 0
  let thematicQuery = query
  if (temporal) {
    let out = ""
    let cursor = 0
    raw.forEach((wd, i) => {
      if (!temporalIdx.has(i)) return
      out += query.slice(cursor, wd.start)
      cursor = wd.start + wd.text.length
    })
    thematicQuery = (out + query.slice(cursor)).replace(/\s{2,}/g, " ").trim()
  }
  return { chrono, temporal, order, statuses, colecoes, anos, thematicQuery, thematicTokens }
}

function colecaoAllowed(item: AiIndexItem, colecoes: Set<string>): boolean {
  if (colecoes.size === 0 || colecoes.has(item.colecao)) return true
  return colecoes.has("conjuntas") && (item.tipo_ato || "").toLowerCase().includes("conjunt")
}

function chronoDate(item: AiIndexItem): string {
  const iso = /^\d{4}-\d{2}-\d{2}/.exec(item.data_publicacao || "")
  if (iso) return iso[0]
  return item.ano ? `${item.ano}-00-00` : "0000-00-00"
}

/** Cronologia real: data de publicação (ISO), depois ano e número. */
export function compareChrono(a: AiIndexItem, b: AiIndexItem): number {
  const da = chronoDate(a)
  const db = chronoDate(b)
  if (da !== db) return da < db ? -1 : 1
  const ya = a.ano ?? 0
  const yb = b.ano ?? 0
  if (ya !== yb) return ya - yb
  return (parseInt(a.numero, 10) || 0) - (parseInt(b.numero, 10) || 0)
}

export function sortChrono(items: AiIndexItem[], order: "desc" | "asc"): AiIndexItem[] {
  const sorted = [...items].sort(compareChrono)
  return order === "desc" ? sorted.reverse() : sorted
}

const STATUS_LABEL: Record<string, string> = {
  vigente: "vigentes",
  alterada: "alteradas",
  revogada: "revogadas",
  exaurida: "de eficácia exaurida",
}
const COLECAO_LABEL: Record<string, string> = {
  gpgj: "GPGJ",
  conjuntas: "Conjuntas GPGJ/CGMP",
  cnmp: "CNMP",
}

function describeCriteria(sq: ScopeQuery): string[] {
  const out: string[] = []
  if (sq.statuses.size) out.push(`situação citada na pergunta: ${[...sq.statuses].map((x) => STATUS_LABEL[x] || x).join(", ")}`)
  if (sq.colecoes.size) out.push(`acervo citado na pergunta: ${[...sq.colecoes].map((x) => COLECAO_LABEL[x] || x).join(", ")}`)
  if (sq.anos.size) out.push(`ano citado na pergunta: ${[...sq.anos].sort().join(", ")}`)
  return out
}
