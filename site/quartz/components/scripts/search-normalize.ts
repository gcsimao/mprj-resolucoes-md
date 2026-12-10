// Normalização pura da busca Ctrl+K (sem DOM): ponto de milhar, abreviações jurídicas,
// tokenização do índice e identificação de "número de norma". Importado por search.inline.ts
// e search-ranking.ts; testado em search-normalize.test.ts com dados sintéticos.

const stripAccentsLocal = (str: string): string => str.normalize("NFD").replace(/[̀-ͯ]/g, "")

/** 2.227 → 2227 ; 14.133 → 14133 ; 1.000.000 → 1000000 (pontuação normal de texto não muda). */
export function stripThousandsDots(text: string): string {
  return text.replace(/(\d)\.(?=\d{3}\b)/g, "$1")
}

/* ---------------------------------------------------------------------------
 * Tokenização do índice (FlexSearch usa a mesma função no índice e na consulta)
 * ------------------------------------------------------------------------- */

/** Pedaços internos de um token com pontuação no meio: "2227/2018" → ["2227", "2018"]. */
export function subTokens(token: string): string[] {
  if (!/[^\p{L}\p{N}]/u.test(token)) return []
  const parts = token.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (parts.length === 0) return []
  if (parts.length === 1 && parts[0] === token) return []
  return parts
}

/**
 * Codificador do FlexSearch: minúsculas, sem acento, sem ponto de milhar, separado por espaços
 * (CJK caractere a caractere). Tokens com pontuação no meio também entram em pedaços, para que
 * "2227", "2018" e "decreto lei" encontrem "2.227/2018" e "decreto-lei".
 */
export function encodeSearchText(str: string): string[] {
  const tokens: string[] = []
  const lower = stripThousandsDots(stripAccentsLocal(str).toLowerCase())
  let buffer = ""
  const flush = () => {
    if (!buffer) return
    tokens.push(buffer)
    for (const part of subTokens(buffer)) tokens.push(part)
    buffer = ""
  }
  for (const char of lower) {
    const code = char.codePointAt(0)!
    const isCJK =
      (code >= 0x3040 && code <= 0x309f) ||
      (code >= 0x30a0 && code <= 0x30ff) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x20000 && code <= 0x2a6df)
    const isWhitespace = code === 32 || code === 9 || code === 10 || code === 13 || code === 0xa0
    if (isCJK) {
      flush()
      tokens.push(char)
    } else if (isWhitespace) {
      flush()
    } else {
      buffer += char
    }
  }
  flush()
  return tokens
}

/* ---------------------------------------------------------------------------
 * Consulta do usuário: abreviações e partículas (só fora das aspas)
 * ------------------------------------------------------------------------- */

const ABBREVIATIONS: Record<string, string> = {
  res: "resolucao",
  conj: "conjunta",
  lc: "lei complementar",
  dl: "decreto lei",
  dec: "decreto",
  cf: "constituicao federal",
}
const CONNECTORS = new Set(["de", "do", "da", "n", "no", "nº", "n°", "nr"])
const isNumberToken = (t: string) => /^\d+$/.test(t)

/** Normaliza um trecho fora de aspas. */
function normalizeFreeText(text: string): string {
  let t = stripThousandsDots(text)
  // nº 2227 / n° 2227 / n. 2227 / nº2227 → 2227
  t = t.replace(/(^|[^\p{L}\p{N}])n(?:[º°]\.?|\.)\s*(?=\d)/giu, "$1")
  t = t.replace(/(^|\s)n[º°]\.?(?=\s|$)/giu, "$1")
  // abreviações coladas: res.gpgj → res gpgj ; res.conj → res conj ; 2227/2018 → 2227 2018
  t = t.replace(/(\p{L})\.(?=[\p{L}\p{N}])/gu, "$1 ")
  t = t.replace(/([\p{L}\p{N}])\/(?=[\p{L}\p{N}])/gu, "$1 ")

  const words = t.split(/\s+/).filter(Boolean)
  const out: string[] = []
  for (const word of words) {
    // "res." / "conj." / "dec." → sem o ponto final para comparar com a tabela
    const bare = stripAccentsLocal(word).toLowerCase().replace(/\.+$/, "")
    const expanded = ABBREVIATIONS[bare]
    out.push(expanded ?? word)
  }
  const flat = out.join(" ").split(/\s+/).filter(Boolean)
  // Com número de norma na consulta, partículas de ligação não existem no título padronizado
  if (flat.some(isNumberToken)) {
    const kept = flat.filter((w) => !CONNECTORS.has(w.toLowerCase()))
    if (kept.length > 0) return kept.join(" ")
  }
  return flat.join(" ")
}

/**
 * Consulta efetiva da busca: dentro de aspas só cai o ponto de milhar ("2.227/2018" ≡ "2227/2018");
 * fora delas, abreviações são expandidas e partículas de ligação saem quando há número de norma.
 * Buscas por etiqueta (#...) não passam por aqui.
 */
export function normalizeSearchQuery(raw: string): string {
  const pieces: string[] = []
  const re = /"([^"]*)"/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    const before = normalizeFreeText(raw.slice(last, m.index))
    if (before) pieces.push(before)
    const phrase = stripThousandsDots(m[1]).trim()
    if (phrase) pieces.push(`"${phrase}"`)
    last = m.index + m[0].length
  }
  const tail = normalizeFreeText(raw.slice(last).replace(/"/g, " "))
  if (tail) pieces.push(tail)
  return pieces.join(" ").trim()
}

/* ---------------------------------------------------------------------------
 * Destaque tolerante a ponto: "2227" acende "2.227"; "14133" acende "14.133"
 * ------------------------------------------------------------------------- */

/** Padrão de regex para uma sequência de dígitos, aceitando ponto de milhar a partir de 4 dígitos. */
export function digitRunPattern(digits: string): string {
  if (digits.length < 4) return digits
  let out = ""
  for (let i = 0; i < digits.length; i++) {
    const remaining = digits.length - i
    if (i > 0 && remaining % 3 === 0) out += "\\.?"
    out += digits[i]
  }
  return out
}

/* ---------------------------------------------------------------------------
 * Número de norma: "2227", "res 2227", "resolução 2227 de 2018", "res conj 56"
 * ------------------------------------------------------------------------- */

export interface NormReference {
  number: string
  year?: string
  conjunta: boolean
  cnmp: boolean
  mprj: boolean
}

export interface NormIdentity {
  number: string
  year: string
  conjunta: boolean
  cnmp: boolean
}

const NORM_WORDS = new Set([
  "resolucao",
  "resolucoes",
  "conjunta",
  "conjuntas",
  "gpgj",
  "cgmp",
  "pgj",
  "mprj",
  "cnmp",
  "ato",
  "norma",
])
const isYearToken = (t: string) => /^(?:19|20)\d{2}$/.test(t)

/**
 * Lê a consulta JÁ normalizada. Só devolve referência quando a consulta inteira é uma referência a
 * norma (número, ano opcional e palavras como "resolução", "conjunta", "CNMP"); "prazo de 30 dias"
 * ou "lei 14133" não são, para não promover normas por coincidência de número.
 */
export function parseNormReference(normalizedQuery: string): NormReference | null {
  const flat = stripAccentsLocal(normalizedQuery.replace(/"/g, " ")).toLowerCase()
  const tokens = flat.split(/[^a-z0-9]+/).filter(Boolean)
  if (tokens.length === 0 || tokens.length > 8) return null
  const numbers = tokens.filter(isNumberToken)
  const words = tokens.filter((t) => !isNumberToken(t))
  if (numbers.length === 0 || numbers.length > 2) return null
  if (!words.every((w) => NORM_WORDS.has(w))) return null

  let number = numbers[0]
  let year: string | undefined
  if (numbers.length === 2) {
    if (!isYearToken(numbers[1])) return null
    year = numbers[1]
  }
  number = number.replace(/^0+(?=\d)/, "")
  return {
    number,
    year,
    conjunta: words.some((w) => w === "conjunta" || w === "conjuntas" || w === "cgmp"),
    cnmp: words.includes("cnmp"),
    mprj: words.some((w) => w === "gpgj" || w === "cgmp" || w === "pgj" || w === "mprj"),
  }
}

/** Identidade de uma norma a partir do endereço e do título ("Resolução GPGJ nº 2.227/2018"). */
export function buildNormIdentity(slug: string, title: string | undefined): NormIdentity | null {
  const s = slug.replace(/^\//, "")
  const m = s.match(/^(resolucoes|conjuntas|cnmp)\/(\d{4})\/([^/]+)$/)
  if (!m || m[3] === "index") return null
  const fromTitle = stripThousandsDots(title ?? "").match(/(\d+)\s*\/\s*(\d{4})\s*$/)
  const fromSlug = m[3].match(/-(\d+)(?:-\d{4})?$/)
  const number = (fromTitle?.[1] ?? fromSlug?.[1] ?? "").replace(/^0+(?=\d)/, "")
  if (!number) return null
  return {
    number,
    year: fromTitle?.[2] ?? m[2],
    conjunta: m[1] === "conjuntas" || /^cnmp-conj-/.test(m[3]),
    cnmp: m[1] === "cnmp",
  }
}

export function matchesNormReference(identity: NormIdentity, ref: NormReference): boolean {
  if (identity.number !== ref.number) return false
  if (ref.year && identity.year !== ref.year) return false
  if (ref.conjunta && !identity.conjunta) return false
  if (ref.cnmp && !identity.cnmp) return false
  if (ref.mprj && identity.cnmp) return false
  return true
}
