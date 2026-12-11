// Ranking e filtros puros da busca Ctrl+K (sem DOM), importados por search.inline.ts.
// Mantidos aqui para poderem ser testados isoladamente com dados sintéticos.

import { stripThousandsDots } from "./search-normalize"

export interface RankableItem {
  title?: string
  content?: string
  tags?: string[]
}

export interface ParsedQuery {
  phrases: string[]
  freeTerms: string[]
  cleanQuery: string
  hasQuotes: boolean
}

export const stripAccents = (str: string): string =>
  str.normalize("NFD").replace(/[̀-ͯ]/g, "")

export const normalizeForMatch = (str: string): string =>
  stripThousandsDots(stripAccents(str).toLowerCase()).replace(/\s+/g, " ")

export function parseSearchQuery(raw: string): ParsedQuery {
  const phrases: string[] = []
  const phraseRe = /"([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = phraseRe.exec(raw)) !== null) {
    const p = m[1].trim()
    if (p) phrases.push(p)
  }
  const remainder = raw.replace(/"[^"]*"/g, " ").replace(/"/g, " ").trim()
  const freeTerms = remainder ? remainder.split(/\s+/).filter(Boolean) : []
  const cleanQuery = [...phrases, ...freeTerms].join(" ").trim()
  return { phrases, freeTerms, cleanQuery, hasQuotes: phrases.length > 0 }
}

export function countCappedOccurrences(haystack: string, needle: string, cap = 20): number {
  if (!needle || !haystack) return 0
  let count = 0
  let pos = 0
  while (count < cap) {
    const found = haystack.indexOf(needle, pos)
    if (found === -1) break
    count++
    pos = found + needle.length
  }
  return count
}

export function getStatusBoost(tags?: string[]): number {
  if (!tags || tags.length === 0) return 0
  if (tags.includes("status/vigente")) return 6
  if (tags.includes("status/alterada")) return 4
  if (tags.includes("status/exaurida")) return -2
  if (tags.includes("status/revogada")) return -4
  if (tags.includes("status/inexistente")) return -6
  return 0
}

/* ---------------------------------------------------------------------------
 * Filtro de vigência: revogadas e exauridas ficam fora por padrão
 * (mesmo critério do filtro do Chat IA).
 * ------------------------------------------------------------------------- */
export type HistoricalStatus = "revogada" | "exaurida"

export function getHistoricalStatus(tags?: string[]): HistoricalStatus | null {
  if (!tags || tags.length === 0) return null
  if (tags.includes("status/revogada")) return "revogada"
  if (tags.includes("status/exaurida")) return "exaurida"
  return null
}

/** Busca por etiqueta que mira justamente o histórico (#status/revogada) não deve ser filtrada. */
export function queryTargetsHistorical(rawQuery: string): boolean {
  const n = normalizeForMatch(rawQuery)
  return /status\/(?:revogad|exaurid)/.test(n)
}

/* ---------------------------------------------------------------------------
 * Identidade de diplomas da Legislação Estruturante (referencia-base/)
 * Ex.: "lei complementar 106", "LC 106", "LC 106/2003", "Constituição Federal",
 *      "lei 8.625", "decreto-lei 220", "LOMPRJ", "Maria da Penha".
 * ------------------------------------------------------------------------- */
const LEGAL_FILLER = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "n", "no", "nº", "n°", "nr"])
const LEGAL_GENERIC = new Set(["lei", "leis", "decreto", "estadual", "federal", "rj", "brasil", "nova"])
const LEGAL_KIND = new Set(["complementar", "constituicao", "decreto-lei"])
const QUERY_ALIASES: Record<string, string[]> = {
  lc: ["lei", "complementar"],
  lce: ["lei", "complementar", "estadual"],
  dl: ["decreto-lei"],
  cf: ["constituicao", "federal"],
  crfb: ["constituicao", "federal"],
  cf88: ["constituicao", "federal", "88"],
}

function legalTokens(text: string): string[] {
  let t = stripAccents(text).toLowerCase()
  t = t.replace(/(\d)\.(?=\d{3}(?!\d))/g, "$1") // 8.625 → 8625 ; 10.741 → 10741
  t = t.replace(/\bn[º°o.]\s*(?=\d)/g, " ") // nº106 / n.106 → 106
  t = t.replace(/(\d)º/g, "$1") // 1º → 1
  const raw = t.split(/[^a-z0-9-]+/).filter(Boolean)
  const out: string[] = []
  for (const tok of raw) {
    const clean = tok.replace(/^-+|-+$/g, "")
    if (!clean) continue
    out.push(clean)
    if (clean.includes("-")) out.push(...clean.split("-").filter(Boolean))
  }
  return out
}

export interface DiplomaIdentity {
  tokens: Set<string>
  nickname: string // parte antes do travessão, normalizada (ex.: "lomprj", "lei maria da penha")
}

export function isReferenceSlug(slug: string): boolean {
  return /^referencia-base\/ref-/.test(slug)
}

export function buildDiplomaIdentity(slug: string, item: RankableItem): DiplomaIdentity {
  const title = item.title ?? ""
  const tokens = new Set(legalTokens(title))
  const tags = item.tags ?? []
  if (tags.includes("esfera/federal")) tokens.add("federal")
  if (tags.includes("esfera/estadual")) {
    tokens.add("estadual")
    tokens.add("rj")
  }
  const year = slug.match(/-(\d{4})$/)
  if (year) {
    tokens.add(year[1])
    tokens.add(year[1].slice(2))
  }
  const dash = title.split(/\s+[—–-]\s+/)
  const nickname = dash.length > 1 ? legalTokens(dash[0]).join(" ") : ""
  return { tokens, nickname }
}

/**
 * 0 = não casa; 1 = casamento fraco (uma palavra do apelido); 2 = casamento forte
 * (número do diploma, espécie normativa, sigla/apelido exato ou ≥ 2 palavras distintivas).
 */
export function matchDiploma(identity: DiplomaIdentity, rawQuery: string): 0 | 1 | 2 {
  const parsed = parseSearchQuery(rawQuery)
  const base = legalTokens(parsed.cleanQuery || rawQuery)
  const q: string[] = []
  for (const tok of base) {
    if (QUERY_ALIASES[tok]) q.push(...QUERY_ALIASES[tok])
    else q.push(tok)
  }
  const meaningful = q.filter((t) => !LEGAL_FILLER.has(t))
  if (meaningful.length === 0) return 0
  if (!meaningful.every((t) => identity.tokens.has(t))) return 0

  const distinctive = meaningful.filter((t) => !LEGAL_GENERIC.has(t))
  if (distinctive.length === 0) return 0

  const hasNumber = distinctive.some((t) => /^\d{2,}$/.test(t) && !/^(?:19|20)\d{2}$/.test(t))
  const hasKind = distinctive.some((t) => LEGAL_KIND.has(t))
  const queryPhrase = legalTokens(parsed.cleanQuery || rawQuery).join(" ")
  const nicknameExact = identity.nickname !== "" && queryPhrase === identity.nickname
  if (hasNumber || hasKind || nicknameExact || distinctive.length >= 2) return 2
  return 1
}

/**
 * A consulta sem as palavras que são o nome do próprio diploma: "cf mandado de seguranca" na
 * CF/88 vira "mandado de seguranca". É o assunto, que a prévia destaca e o salto do Ctrl+K
 * procura; sem isso, "Constituição Federal" acendia no art. 85 e o salto ia para lá (BUG-010).
 * Conectivos ficam ("mandado de seguranca" segue frase). Devolve "" quando não há o que tirar
 * ou quando não sobra assunto (busca só pelo diploma).
 */
export function subjectQuery(identity: DiplomaIdentity, rawQuery: string): string {
  const parsed = parseSearchQuery(rawQuery)
  const words = (parsed.cleanQuery || rawQuery).split(/\s+/).filter(Boolean)
  let removed = false
  const kept: string[] = []
  for (const word of words) {
    const expanded = legalTokens(word).flatMap((t) => QUERY_ALIASES[t] ?? [t])
    if (expanded.length === 0) continue // pontuação solta
    const isName =
      expanded.every((t) => identity.tokens.has(t)) && expanded.some((t) => !LEGAL_FILLER.has(t))
    if (isName) {
      removed = true
      continue
    }
    kept.push(word)
  }
  // Tira conectivos das pontas ("cf de mandado" → "mandado"), mantém os do meio
  while (kept.length > 0 && legalTokens(kept[0]).every((t) => LEGAL_FILLER.has(t))) kept.shift()
  while (kept.length > 0 && legalTokens(kept[kept.length - 1]).every((t) => LEGAL_FILLER.has(t))) kept.pop()
  return removed && kept.length > 0 ? kept.join(" ") : ""
}

export const DIPLOMA_STRONG_BOOST = 1000
export const DIPLOMA_WEAK_BOOST = 40
// Norma cujo número (e coleção/ano, se informados) é o próprio alvo da consulta: acima de quem só
// cita o número no corpo, abaixo do diploma da referencia-base reconhecido com força.
export const NORM_NUMBER_BOOST = 500

export function scoreLegalRelevance(
  item: RankableItem,
  parsed: ParsedQuery,
  inTitleField: boolean,
): number {
  const normTitle = normalizeForMatch(item.title ?? "")
  const normContent = normalizeForMatch(item.content ?? "")
  const normIntro = normContent.slice(0, 600)

  let score = inTitleField ? 10 : 0

  const normFull = normalizeForMatch(parsed.cleanQuery)
  if (normFull && normTitle.includes(normFull)) {
    score += 25
  }

  for (const ph of parsed.phrases) {
    const nph = normalizeForMatch(ph)
    if (!nph) continue
    if (normTitle.includes(nph)) score += 40
    if (normIntro.includes(nph)) score += 16
    const freq = countCappedOccurrences(normContent, nph, 20)
    if (freq > 0) score += Math.log2(1 + freq) * 6
  }

  const terms =
    parsed.freeTerms.length > 0
      ? parsed.freeTerms
      : parsed.hasQuotes
        ? []
        : parsed.cleanQuery.split(/\s+/).filter((t) => t.length >= 2)

  for (const t of terms) {
    const nt = normalizeForMatch(t)
    if (!nt) continue
    if (normTitle.includes(nt)) score += 18
    if (normIntro.includes(nt)) score += 8
    const freq = countCappedOccurrences(normContent, nt, 20)
    if (freq > 0) score += Math.log2(1 + freq) * 3
  }

  score += getStatusBoost(item.tags)
  return score
}

export interface RankInput {
  id: number
  slug: string
  item: RankableItem
  inTitle: boolean
}

export interface RankOutput {
  ranked: { id: number; score: number }[]
  hiddenHistorical: number
}

/**
 * Ordena candidatos (prioridade para diplomas da referencia-base que casam com a consulta),
 * aplica o filtro de vigência e devolve a lista inteira já ordenada; o corte em N é do chamador.
 */
export function rankCandidates(
  candidates: RankInput[],
  rawQuery: string,
  includeHistorical: boolean,
  diplomaMatches: Map<number, 0 | 1 | 2>,
  normMatches?: Set<number>,
): RankOutput {
  const parsed = parseSearchQuery(rawQuery)
  const skipFilter = includeHistorical || queryTargetsHistorical(rawQuery)
  let hiddenHistorical = 0
  const ranked: { id: number; score: number }[] = []
  for (const c of candidates) {
    if (!skipFilter && getHistoricalStatus(c.item.tags)) {
      hiddenHistorical++
      continue
    }
    let score = scoreLegalRelevance(c.item, parsed, c.inTitle)
    const dm = diplomaMatches.get(c.id) ?? 0
    if (dm === 2) score += DIPLOMA_STRONG_BOOST
    else if (dm === 1) score += DIPLOMA_WEAK_BOOST
    if (normMatches?.has(c.id)) score += NORM_NUMBER_BOOST
    ranked.push({ id: c.id, score })
  }
  ranked.sort((a, b) => b.score - a.score || a.id - b.id)
  return { ranked, hiddenHistorical }
}
