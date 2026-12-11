// Salto do Ctrl+K até o trecho encontrado (FEAT-026): parte pura, sem DOM.
// A prévia da busca grava { slug, query, matchIndex, snippet... }; a página de destino localiza o
// trecho no texto do artigo, de preferência pelo contexto (snippet), senão pela N-ésima ocorrência.

export const SEARCH_JUMP_KEY = "mprj:search-jump"
/** Um salto gravado e não consumido perde a validade (aba deixada aberta, navegação cancelada). */
export const SEARCH_JUMP_TTL_MS = 30_000
const CONTEXT_CHARS = 40

export interface SearchJump {
  slug: string
  query: string
  /** Posição do destaque escolhido entre todos os destaques da prévia (0 = primeiro). */
  matchIndex: number
  /** ~40 caracteres antes + trecho + ~40 depois, já normalizado ("" quando não houve prévia). */
  snippet: string
  /** Onde o trecho começa dentro do snippet e o tamanho dele (em caracteres normalizados). */
  matchOffset: number
  matchLength: number
  /** Texto do destaque, normalizado: plano B quando o snippet não é achado. */
  matchText: string
  at: number
}

export interface NormalizedText {
  norm: string
  /** Para cada caractere de `norm`, o índice do caractere de origem no texto bruto. */
  map: number[]
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9"

/**
 * Minúsculas, sem acento, espaços colapsados e sem ponto de milhar (mesma régua da busca),
 * guardando de onde veio cada caractere para devolver a posição no texto original.
 */
export function normalizeWithMap(raw: string): NormalizedText {
  // Pedaços numa lista + join, e o "último foi espaço" numa flag: ler norm[norm.length - 1] de
  // uma string montada com += obriga o V8 a copiá-la inteira a cada espaço (custo quadrático:
  // a CF/88, com 700 mil caracteres, travava a aba por 20–27 s no salto do Ctrl+K; BUG-010).
  const parts: string[] = []
  const map: number[] = []
  let lastWasSpace = true // nada antes: espaço inicial é descartado
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (/\s/.test(c)) {
      if (!lastWasSpace) {
        parts.push(" ")
        map.push(i)
        lastWasSpace = true
      }
      continue
    }
    // ponto de milhar: dígito . 3 dígitos (e não um 4º)
    if (c === "." && isDigit(raw[i - 1]) && isDigit(raw[i + 1]) && isDigit(raw[i + 2]) && isDigit(raw[i + 3]) && !isDigit(raw[i + 4])) {
      continue
    }
    const folded = c.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    for (const ch of folded) {
      parts.push(ch)
      map.push(i)
      lastWasSpace = false
    }
  }
  return { norm: parts.join(""), map }
}

export const normalizeJumpText = (raw: string): string => normalizeWithMap(raw).norm.trim()

/**
 * A busca foi só pelo próprio diploma ("CF", "constituicao", "lc 106", "2227") e a pessoa não
 * mexeu na prévia? Então a norma abre no topo, sem salto (BUG-010: "CF" saltava para o art. 85).
 * Basta um termo de assunto ("cf mandado de seguranca", "2227 arquivamento") para continuar
 * saltando: `matchDiploma` só devolve 2 quando TODAS as palavras significativas da consulta
 * pertencem ao nome do diploma, e `parseNormReference` recusa palavra fora do vocabulário de
 * número de norma (os dois testes ficam em search-jump.test.ts).
 */
/** Conectivos que, soltos, acendiam a norma inteira na prévia ("de": 13 mil vezes na CF/88). */
const PREVIEW_CONNECTORS = new Set([
  "a", "o", "as", "os", "e", "de", "da", "do", "das", "dos", "em", "no", "na", "nos", "nas",
  "ao", "aos", "por", "para", "com", "que", "se", "um", "uma",
])

/**
 * Termos a destacar na prévia do Ctrl+K: sem conectivos soltos quando há outro termo ("mandado
 * de seguranca" segue acendendo "mandado", "seguranca", "mandado de" e a frase inteira, mas não
 * cada "de" do texto). Consulta só de conectivos fica como está.
 */
export function previewHighlightTerms(terms: string[]): string[] {
  const isConnector = (t: string) => !/\s/.test(t.trim()) && PREVIEW_CONNECTORS.has(normalizeJumpText(t))
  const kept = terms.filter((t) => !isConnector(t))
  return kept.length > 0 ? kept : terms
}

export function opensAtTop(opts: {
  diplomaMatch: 0 | 1 | 2 | undefined
  normMatch: boolean
  previewTouched: boolean
}): boolean {
  if (opts.previewTouched) return false
  return opts.diplomaMatch === 2 || opts.normMatch
}

/** Contexto ao redor do trecho [start, start+length) dentro do texto do bloco onde ele está. */
export function buildSnippet(
  blockText: string,
  start: number,
  length: number,
): Pick<SearchJump, "snippet" | "matchOffset" | "matchLength" | "matchText"> {
  const safeStart = Math.max(0, Math.min(start, blockText.length))
  const safeEnd = Math.max(safeStart, Math.min(safeStart + length, blockText.length))
  const from = Math.max(0, safeStart - CONTEXT_CHARS)
  const to = Math.min(blockText.length, safeEnd + CONTEXT_CHARS)
  const before = normalizeWithMap(blockText.slice(from, safeStart)).norm.replace(/^ /, "")
  const match = normalizeWithMap(blockText.slice(safeStart, safeEnd)).norm.trim()
  const after = normalizeWithMap(blockText.slice(safeEnd, to)).norm.replace(/ $/, "")
  // espaço que separava o trecho do contexto some na normalização em pedaços: recoloca
  const gapBefore = before && !before.endsWith(" ") && /\s$/.test(blockText.slice(from, safeStart)) ? " " : ""
  const gapAfter = after && !after.startsWith(" ") && /^\s/.test(blockText.slice(safeEnd, to)) ? " " : ""
  const head = before + gapBefore
  return {
    snippet: head + match + gapAfter + after,
    matchOffset: head.length,
    matchLength: match.length,
    matchText: match,
  }
}

function nthIndexOf(haystack: string, needle: string, n: number): number {
  if (!needle) return -1
  let pos = -1
  let first = -1
  for (let i = 0; i <= n; i++) {
    pos = haystack.indexOf(needle, pos + 1)
    if (pos === -1) return first
    if (first === -1) first = pos
  }
  return pos
}

/**
 * Devolve [start, end) no texto BRUTO da página, ou null. Ordem: (1) o contexto inteiro;
 * (2) a matchIndex-ésima ocorrência do trecho (ou a primeira, se houver menos); (3) a primeira
 * ocorrência de alguma palavra da consulta.
 */
export function locateJump(
  pageText: string,
  jump: Pick<SearchJump, "query" | "matchIndex" | "snippet" | "matchOffset" | "matchLength" | "matchText">,
): { start: number; end: number } | null {
  const { norm, map } = normalizeWithMap(pageText)
  if (!norm) return null
  const toRaw = (nStart: number, nLen: number) => {
    if (nLen <= 0 || nStart < 0 || nStart + nLen > norm.length) return null
    return { start: map[nStart], end: map[nStart + nLen - 1] + 1 }
  }

  if (jump.snippet && jump.matchLength > 0) {
    const at = norm.indexOf(jump.snippet)
    if (at !== -1) {
      const hit = toRaw(at + jump.matchOffset, jump.matchLength)
      if (hit) return hit
    }
  }
  if (jump.matchText) {
    const at = nthIndexOf(norm, jump.matchText, Math.max(0, jump.matchIndex))
    if (at !== -1) return toRaw(at, jump.matchText.length)
  }
  const words = normalizeJumpText(jump.query.replace(/"/g, " "))
    .split(" ")
    .filter((w) => w.length >= 2)
    .sort((a, b) => b.length - a.length)
  const phrase = normalizeJumpText(jump.query.replace(/"/g, " "))
  for (const term of [phrase, ...words]) {
    const at = term ? norm.indexOf(term) : -1
    if (at !== -1) return toRaw(at, term.length)
  }
  return null
}

export function parseStoredJump(raw: string | null, now: number): SearchJump | null {
  if (!raw) return null
  try {
    const j = JSON.parse(raw) as Partial<SearchJump>
    if (typeof j.slug !== "string" || typeof j.query !== "string" || typeof j.at !== "number") return null
    if (now - j.at > SEARCH_JUMP_TTL_MS || now < j.at - 1000) return null
    return {
      slug: j.slug,
      query: j.query,
      matchIndex: Number.isInteger(j.matchIndex) && (j.matchIndex as number) >= 0 ? (j.matchIndex as number) : 0,
      snippet: typeof j.snippet === "string" ? j.snippet : "",
      matchOffset: Number.isInteger(j.matchOffset) ? (j.matchOffset as number) : 0,
      matchLength: Number.isInteger(j.matchLength) ? (j.matchLength as number) : 0,
      matchText: typeof j.matchText === "string" ? j.matchText : "",
      at: j.at,
    }
  } catch {
    return null
  }
}
