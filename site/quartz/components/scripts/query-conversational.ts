/**
 * Limpeza de conversa na pergunta do Assistente IA (antes de virar palavras de busca).
 *
 * Perguntas em linguagem natural ("eu preciso notificar investigado em algum momento durante o curso
 * de um procedimento investigatório criminal") traziam palavras de conversa que viravam "assunto"
 * e puxavam normas sem relação. Aqui saem:
 *  - locuções de conversa inteiras ("em algum momento", "durante o curso de", "no curso do");
 *  - palavras soltas claramente de conversa ("eu", "preciso", "gostaria", "durante"…).
 *
 * "curso" NUNCA sai sozinho: há normas sobre curso de formação, aperfeiçoamento e afastamento
 * para curso. A locução só sai quando o que vem depois não é um tipo de curso.
 * Palavras de cronologia/situação ("qual", "última", "vigente", "revogada") não são tocadas.
 * O texto que sobra mantém maiúsculas, números e pontuação originais (siglas e "2.401" seguem valendo).
 */

/** Palavras soltas de conversa (forma normalizada: minúsculas, sem acento). */
export const CONVERSATIONAL_WORDS: ReadonlySet<string> = new Set([
  "eu",
  "preciso", "precisa", "precisamos",
  "quero", "queria", "queremos",
  "gostaria", "gostariamos",
  "posso", "poderia", "podemos",
  "devo",
  "saber",
  "algum", "alguma", "alguns", "algumas",
  "momento",
  "durante", "enquanto",
])

/** O que vem logo depois de "curso de…" quando o assunto É o curso (aí a locução fica). */
const COURSE_KINDS = /^(formac|aperfeicoa|capacita|especializ|mestrad|doutorad|pos|graduac|vitalicia|ingresso|treinament|extens|qualifica|atualiza|idioma|ceaf|ierbb|reciclag)/

const ARTICLES = new Set(["do", "da", "dos", "das"])
const INDEFINITE = new Set(["um", "uma"])

interface Word {
  start: number
  end: number
  norm: string
}

function normWord(w: string): string {
  return w.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
}

/**
 * Tamanho (em palavras) da locução "curso" que começa em `i` (já posicionado depois de
 * "durante o", "no" ou "ao longo do"), ou 0 se não for locução de conversa.
 * `needsLink`: "no curso" só é locução com "do/da/dos/das" ou "de um/uma" ("no curso de formação" fica).
 */
function cursoTail(words: Word[], i: number, needsLink: boolean): number {
  if (words[i]?.norm !== "curso") return 0
  let n = 1
  const next = words[i + 1]?.norm ?? ""
  if (ARTICLES.has(next)) {
    n++
  } else if (next === "de") {
    const after = words[i + 2]?.norm ?? ""
    if (INDEFINITE.has(after)) n += 2
    else if (needsLink) return 0
    else n++
  } else if (needsLink) {
    return 0
  }
  // O assunto é o próprio curso ("durante o curso de formação") → a locução fica
  if (COURSE_KINDS.test(words[i + n]?.norm ?? "")) return 0
  return n
}

/** Quantas palavras, a partir de `i`, formam uma locução de conversa (0 = nenhuma). */
function locutionLength(words: Word[], i: number): number {
  const w = (k: number) => words[i + k]?.norm ?? ""
  // "em algum momento" / "em alguma ocasião"
  if (w(0) === "em" && (w(1) === "algum" || w(1) === "alguma") && (w(2) === "momento" || w(2) === "ocasiao")) return 3
  // "durante o curso (de|do|da) (um|uma)"
  if (w(0) === "durante" && (w(1) === "o" || w(1) === "a")) {
    const t = cursoTail(words, i + 2, false)
    if (t > 0) return 2 + t
  }
  // "no curso do/da/dos/das" e "no curso de um/uma"
  if (w(0) === "no") {
    const t = cursoTail(words, i + 1, true)
    if (t > 0) return 1 + t
  }
  // "ao longo do curso (de|do|da)"
  if (w(0) === "ao" && w(1) === "longo" && (w(2) === "do" || w(2) === "de")) {
    const t = cursoTail(words, i + 3, false)
    if (t > 0) return 3 + t
  }
  return 0
}

/**
 * Tira locuções e palavras de conversa da pergunta. Se não sobrar nenhuma palavra,
 * devolve a pergunta original (melhor buscar com ruído do que não buscar).
 */
export function stripConversational(query: string): string {
  if (!query) return query
  const words: Word[] = [...query.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
    norm: normWord(m[0]),
  }))
  if (words.length === 0) return query
  const drop = new Array<boolean>(words.length).fill(false)
  for (let i = 0; i < words.length; i++) {
    const len = locutionLength(words, i)
    if (len > 0) {
      for (let k = 0; k < len; k++) drop[i + k] = true
      i += len - 1
      continue
    }
    if (CONVERSATIONAL_WORDS.has(words[i].norm)) drop[i] = true
  }
  if (!drop.some(Boolean)) return query
  if (drop.every(Boolean)) return query
  let out = ""
  let cursor = 0
  words.forEach((wd, i) => {
    if (!drop[i]) return
    out += query.slice(cursor, wd.start)
    cursor = wd.end
  })
  out += query.slice(cursor)
  return out.replace(/\s{2,}/g, " ").replace(/\s+([,.;:?!])/g, "$1").trim()
}
