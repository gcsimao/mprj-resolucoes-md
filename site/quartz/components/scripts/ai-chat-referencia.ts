// Legislação Estruturante (referencia-base/) no Chat IA — Etapa 2 (FEAT-008).
// O ai-index.json traz só metadados + sumário estrutural de cada diploma; o texto vem sob demanda do HTML
// da própria wiki, recortado por artigo (#art-X) ou pelo Título/Capítulo/Seção que casou com a pergunta.
// Funções puras (sem DOM) para poderem ser testadas em Node.
import { buildIdf, REF_STEM_FALLBACK_FACTOR, scoreArticle, stemCount, tokenCounts, type ArticleTokens, type RefTerm } from "./ai-chat-ref-search"
import { isStemmable, stemPt } from "./pt-stemmer"
import { stripConversational } from "./query-conversational"

/** [nível do heading (2–4), título, 1º artigo, último artigo] */
export type RefOutlineEntry = [number, string, string, string]

export interface AiRefDiploma {
  slug: string
  id: string
  titulo: string
  tipo_ato: string
  tipo_chave: string
  numero: string
  ano: number | null
  esfera: string
  apelido: string
  siglas: string[]
  aliases: string[]
  ementa: string
  estrutura: RefOutlineEntry[]
}

export interface RefRequest {
  ref: AiRefDiploma
  /** Âncoras pedidas explicitamente (ex.: "art-129", "adct-art-2"). */
  articles: string[]
  /** Título/Capítulo/Seção que casou com os termos da pergunta (quando não há artigo explícito). */
  heading: RefOutlineEntry | null
}

export interface RefCitation {
  id: string
  anchor: string
}

export interface RefBlock {
  /** Texto vigente (sem os trechos tachados = revogados) */
  text: string
  /** Texto com os trechos tachados (pedido explícito de um artigo mostra a redação completa da página) */
  raw: string
  anchors: string[]
  heading: boolean
  /** Nível do heading (2–6); 0 para parágrafos */
  level: number
}

function norm(str: string): string {
  return (str || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/(\d)\.(\d{3})(?!\d)/g, "$1$2") // "8.625" → "8625"
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Expressão (já normalizada) → regex com separadores flexíveis e bordas de palavra. */
function phraseRe(phrase: string): RegExp | null {
  const parts = norm(phrase).split(/[^a-z0-9]+/).filter(Boolean)
  if (parts.length === 0) return null
  return new RegExp(`(?<![a-z0-9])${parts.map(escapeRe).join("[^a-z0-9]+")}(?![a-z0-9])`, "g")
}

const NUM_PREFIX = "(?:\\s+(?:n|no|nr|numero))?[^a-z0-9]*"

function numberRe(ref: AiRefDiploma): RegExp | null {
  const num = (ref.numero || "").replace(/\D/g, "")
  if (!num) return null
  const tail = `${NUM_PREFIX}0*${num}(?![0-9])`
  switch (ref.tipo_chave) {
    case "lc":
      return new RegExp(`(?<![a-z0-9])(?:lc|lei complementar)(?:\\s+(?:estadual|federal))?${tail}`, "g")
    case "lei":
      return new RegExp(`(?<![a-z0-9])lei(?:\\s+(?:estadual|federal|ordinaria))?${tail}`, "g")
    case "dl":
      return new RegExp(`(?<![a-z0-9])(?:dl|decreto[^a-z0-9]+lei)(?:\\s+estadual)?${tail}`, "g")
    case "dec":
      return new RegExp(`(?<![a-z0-9])decreto(?:\\s+estadual)?${tail}`, "g")
    default:
      return null
  }
}

/** Posições em que o diploma é citado na pergunta (siglas curtas incluídas, antes de qualquer filtro de tamanho). */
function mentionPositions(ref: AiRefDiploma, q: string): number[] {
  const res: RegExp[] = []
  for (const s of [...ref.siglas, ...ref.aliases, ref.apelido]) {
    const re = s ? phraseRe(s) : null
    if (re) res.push(re)
  }
  const nre = numberRe(ref)
  if (nre) res.push(nre)
  // "Constituição" sozinha = CF/88 (a Constituição Estadual não está no acervo de referência)
  if (ref.tipo_chave === "cf") {
    res.push(/(?<![a-z0-9])(?:constituicao|carta constitucional)(?![a-z0-9])(?![^a-z0-9]+(?:estadual|do estado|dos estados|fluminense))/g)
  }
  const pos: number[] = []
  for (const re of res) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(q)) !== null) {
      pos.push(m.index)
      if (m[0].length === 0) re.lastIndex++
    }
  }
  return pos
}

interface ArticleHit {
  anchor: string
  pos: number
}

function articleHits(q: string): ArticleHit[] {
  const hits: ArticleHit[] = []
  const adct = /(?<![a-z])adct(?![a-z])/.test(q)
  const re = /(?<![a-z])art(?:igo)?s?\.?\s*((?:\d+\s*(?:o|º|°)?(?:\s*-\s*[a-z](?![a-z]))?(?:\s*(?:,|e|\/)\s*(?=\d))?)+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(q)) !== null) {
    for (const part of m[1].matchAll(/(\d+)\s*(?:o|º|°)?(?:\s*-\s*([a-z])(?![a-z]))?/g)) {
      const n = parseInt(part[1], 10)
      if (!n || n > 2000) continue
      const anchor = `${adct ? "adct-" : ""}art-${n}${part[2] ? `-${part[2]}` : ""}`
      hits.push({ anchor, pos: m.index })
    }
  }
  return hits
}

// Palavras que não ajudam a achar o Título/Capítulo (pedidos genéricos e nomes de diplomas)
const OUTLINE_IGNORE = new Set([
  "a", "o", "as", "os", "um", "uma", "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas", "por",
  "para", "com", "sem", "sobre", "que", "qual", "quais", "quem", "onde", "como", "quando", "se", "ou", "e",
  "meu", "meus", "minha", "minhas", "seu", "seus", "sua", "suas", "nosso", "nossos", "nossa", "nossas",
  "segundo", "conforme", "diz", "dizem", "fala", "trata", "preve", "previsto", "prevista", "garante",
  "quero", "saber", "explique", "explica", "resuma", "resumo", "texto", "norma", "lei", "leis", "federal",
  "estadual", "constituicao", "constitucional", "complementar", "decreto", "art", "artigo", "artigos",
  "titulo", "capitulo", "secao", "cf", "crfb", "carta", "magna", "republica", "brasil", "ser", "estar",
  "ter", "tem", "sao", "esta", "este", "isso", "isto", "pode", "deve", "ha", "mais", "menos", "muito",
])

function stem(tok: string): string {
  if (tok.endsWith("oes")) return `${tok.slice(0, -3)}ao`
  if (tok.endsWith("aes")) return `${tok.slice(0, -3)}ao`
  if (tok.endsWith("is") && tok.length > 4) return `${tok.slice(0, -2)}l`
  if (tok.endsWith("es") && tok.length > 5 && /[rsz]es$/.test(tok)) return tok.slice(0, -2)
  if (tok.endsWith("s") && tok.length > 3) return tok.slice(0, -1)
  return tok
}

/** Força do casamento entre duas palavras: 1 = plural/prefixo; 0,65 = só pelo radical; 0 = não casa. */
function tokensMatch(a: string, b: string): number {
  const sa = stem(a)
  const sb = stem(b)
  if (sa === sb) return 1
  const short = sa.length <= sb.length ? sa : sb
  const long = sa.length <= sb.length ? sb : sa
  if (short.length >= 5 && long.startsWith(short)) return 1
  // Reforço por radical ("execução" ↔ "executar"), só para palavras de 5+ letras e com peso menor
  return isStemmable(a) && isStemmable(b) && stemPt(a) === stemPt(b) ? REF_STEM_FALLBACK_FACTOR : 0
}

function contentTokens(text: string, exclude: Set<string>): string[] {
  return norm(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !OUTLINE_IGNORE.has(t) && !exclude.has(t))
}

/** Melhor Título/Capítulo/Seção para os termos da pergunta (singular/plural e prefixo casam). */
export function pickOutlineHeading(ref: AiRefDiploma, query: string): RefOutlineEntry | null {
  const exclude = new Set<string>()
  for (const s of [...ref.siglas, ...ref.aliases, ref.apelido]) {
    for (const t of norm(s).split(/[^a-z0-9]+/)) if (t) exclude.add(t)
  }
  const qTokens = [...new Set(contentTokens(stripConversational(query), exclude))]
  if (qTokens.length === 0) return null
  let best: RefOutlineEntry | null = null
  let bestScore = 0
  for (const entry of ref.estrutura || []) {
    // Ignora o rótulo ("Título II —") e casa só o nome
    const name = entry[1].replace(/^[^—–-]*[—–-]\s*/, "")
    const hTokens = norm(name).split(/[^a-z0-9]+/).filter((t) => t.length >= 4)
    let score = 0
    for (const qt of qTokens) score += Math.max(0, ...hTokens.map((ht) => tokensMatch(qt, ht)))
    // Empate: fica o mais abrangente (Título antes de Capítulo) e o primeiro na ordem do texto
    if (score > bestScore || (score === bestScore && score > 0 && best && entry[0] < best[0])) {
      best = entry
      bestScore = score
    }
  }
  return bestScore > 0 ? best : null
}

/** Diplomas da referencia-base/ citados na pergunta, com os artigos pedidos (ou o Título/Capítulo casado). */
export function detectReferenceDiplomas(query: string, refs: AiRefDiploma[], max = 3): RefRequest[] {
  const q = norm(query)
  const found: { ref: AiRefDiploma; pos: number[] }[] = []
  for (const ref of refs || []) {
    const pos = mentionPositions(ref, q)
    if (pos.length > 0) found.push({ ref, pos })
  }
  if (found.length === 0) return []
  found.sort((a, b) => Math.min(...a.pos) - Math.min(...b.pos))
  const chosen = found.slice(0, max)

  const articlesBy = new Map<string, string[]>()
  for (const hit of articleHits(q)) {
    // Artigo vai para o diploma citado mais perto (de preferência logo depois: "art. 38 da LC 106")
    let target = chosen[0]
    let bestDist = Infinity
    for (const c of chosen) {
      for (const p of c.pos) {
        const d = p >= hit.pos ? p - hit.pos : (hit.pos - p) * 1.5
        if (d < bestDist) {
          bestDist = d
          target = c
        }
      }
    }
    const list = articlesBy.get(target.ref.id) || []
    if (!list.includes(hit.anchor)) list.push(hit.anchor)
    articlesBy.set(target.ref.id, list)
  }

  return chosen.map(({ ref }) => {
    const articles = (articlesBy.get(ref.id) || []).slice(0, 4)
    return { ref, articles, heading: articles.length === 0 ? pickOutlineHeading(ref, query) : null }
  })
}

/** "art-130-a" → "art. 130-A"; "adct-art-2" → "art. 2º do ADCT". */
export function articleLabel(anchor: string): string {
  const m = anchor.match(/^(adct-)?art-(\d+)(?:-([a-z]))?$/)
  if (!m) return anchor
  const n = parseInt(m[2], 10)
  const num = `${n}${n < 10 ? "º" : ""}${m[3] ? `-${m[3].toUpperCase()}` : ""}`
  return m[1] ? `art. ${num} do ADCT` : `art. ${num}`
}

function rangeLabel(entry: RefOutlineEntry): string {
  const a = articleLabel(entry[2]).replace(/^art\. /, "")
  const b = articleLabel(entry[3]).replace(/^art\. /, "")
  return a === b ? `art. ${a}` : `arts. ${a} a ${b}`
}

/** Sumário compacto do diploma (Títulos/Capítulos/Seções e faixas de artigos). */
export function formatOutline(ref: AiRefDiploma, maxChars = 2500): string {
  const lines: string[] = []
  let total = 0
  for (const entry of ref.estrutura || []) {
    const line = `${"  ".repeat(Math.max(0, entry[0] - 2))}- ${entry[1]} (${rangeLabel(entry)})`
    if (total + line.length > maxChars) {
      lines.push("  … [sumário truncado]")
      break
    }
    lines.push(line)
    total += line.length + 1
  }
  return lines.join("\n")
}

export function describeHeading(entry: RefOutlineEntry): string {
  return `${entry[1]} (${rangeLabel(entry)})`
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : all
    }
    return ENTITIES[code.toLowerCase()] ?? all
  })
}

const stripTags = (s: string) =>
  decodeEntities(s.replace(/<svg[\s\S]*?<\/svg>/gi, "").replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim()

// Trechos tachados da página (Modo Leitura Limpa: texto revogado vira <del>/<s>/line-through)
const STRUCK_RE = /<(del|s|strike)\b[^>]*>[\s\S]*?<\/\1>|<span\b[^>]*line-through[^>]*>[^<]*<\/span>/gi

/** Quebra o <article> da página do diploma em blocos (parágrafos e headings) com as âncoras de artigo. */
export function parseRefHtml(html: string): RefBlock[] {
  const start = html.indexOf("<article")
  const end = html.lastIndexOf("</article>")
  const body = start >= 0 && end > start ? html.slice(start, end) : html
  const blocks: RefBlock[] = []
  const re = /<(h[2-6]|p|li|blockquote|td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    const inner = m[2]
    const raw = stripTags(inner)
    const text = STRUCK_RE.test(inner) ? stripTags(inner.replace(STRUCK_RE, " ")) : raw
    STRUCK_RE.lastIndex = 0
    const anchors = [...inner.matchAll(/id="((?:adct-)?art-\d+(?:-[a-z])?)"/g)].map((a) => a[1])
    if (!raw && anchors.length === 0) continue
    const heading = /^h/i.test(m[1])
    blocks.push({ text, raw, anchors, heading, level: heading ? parseInt(m[1].slice(1), 10) : 0 })
  }
  return blocks
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars).trimEnd()}… [trecho truncado pelo limite de contexto]`
}

/** Texto de um artigo (caput, incisos e parágrafos) até o próximo artigo ou heading. */
export function extractArticle(
  blocks: RefBlock[],
  anchor: string,
  maxChars: number,
  opts: { vigenteOnly?: boolean } = {},
): string {
  const i = blocks.findIndex((b) => b.anchors.includes(anchor))
  if (i < 0) return ""
  const pick = (b: RefBlock) => (opts.vigenteOnly ? b.text : b.raw)
  const parts = [pick(blocks[i])]
  let len = parts[0].length
  for (let j = i + 1; j < blocks.length && len < maxChars; j++) {
    const b = blocks[j]
    if (b.heading || b.anchors.some((a) => a !== anchor)) break
    const t = pick(b)
    if (!t) continue
    parts.push(t)
    len += t.length + 1
  }
  return truncate(parts.filter(Boolean).join("\n"), maxChars)
}

/** Texto corrido a partir de um artigo (ex.: início do Título II), com os headings no caminho, até o orçamento. */
export function extractFrom(blocks: RefBlock[], anchor: string | null, maxChars: number): string {
  let i = anchor ? blocks.findIndex((b) => b.anchors.includes(anchor)) : blocks.findIndex((b) => b.anchors.length > 0)
  if (i < 0) i = 0
  // Inclui os headings logo acima (Título/Capítulo) para dar contexto
  let s = i
  while (s > 0 && blocks[s - 1].heading && i - s < 3) s--
  const parts: string[] = []
  let len = 0
  for (let j = s; j < blocks.length && len < maxChars; j++) {
    if (!blocks[j].text) continue // parágrafo inteiramente revogado (tachado)
    const t = blocks[j].heading ? `\n${blocks[j].text}` : blocks[j].text
    parts.push(t)
    len += t.length + 1
  }
  return truncate(parts.join("\n").trim(), maxChars)
}

export interface RefArticle {
  anchor: string
  /** Caminho de headings acima do artigo ("Título I — … > Capítulo IV — …") */
  sec: string
  /** Texto vigente do artigo (caput, incisos e parágrafos) */
  text: string
  /** Posição do artigo na página (ordem do texto) */
  pos: number
}

/** Fatia a página em artigos (âncoras `art-…`), com o heading pai e só o texto vigente. */
export function splitArticles(blocks: RefBlock[]): RefArticle[] {
  const heads: string[] = []
  const out: RefArticle[] = []
  let cur: RefArticle | null = null
  for (const b of blocks) {
    if (b.heading) {
      heads.length = Math.max(0, Math.min(heads.length, b.level - 2))
      heads[b.level - 2] = b.text
      cur = null // heading encerra o artigo anterior
      continue
    }
    const anchor = b.anchors[0]
    if (anchor && (!cur || anchor !== cur.anchor)) {
      cur = { anchor, sec: heads.filter(Boolean).join(" > "), text: b.text, pos: out.length }
      out.push(cur)
      continue
    }
    if (cur && b.text) cur.text = cur.text ? `${cur.text}\n${b.text}` : b.text
  }
  return out.filter((a) => a.text.trim().length > 15)
}

export interface RankedArticle extends RefArticle {
  score: number
  coverage: number
}

/**
 * Artigos da página mais pertinentes aos termos da pergunta (fim do corte cego a partir do Art. 1º).
 * Se a pergunta casou com um Título/Capítulo do sumário, os artigos dentro dele ganham bônus.
 */
export function rankArticles(
  blocks: RefBlock[],
  terms: RefTerm[],
  heading: RefOutlineEntry | null = null,
): RankedArticle[] {
  const arts = splitArticles(blocks)
  if (arts.length === 0 || !terms.some((t) => t.literal)) return []
  const docs: ArticleTokens[] = arts.map((a) => ({ counts: tokenCounts(a.text), sec: tokenCounts(a.sec) }))
  const idf = buildIdf(docs, terms)
  let inRange: (pos: number) => boolean = () => false
  if (heading) {
    const first = arts.findIndex((a) => a.anchor === heading[2])
    const last = arts.findIndex((a) => a.anchor === heading[3])
    if (first >= 0) inRange = (pos) => pos >= first && pos <= (last >= first ? last : first)
  }
  const ranked: RankedArticle[] = []
  arts.forEach((a, i) => {
    let { score, coverage } = scoreArticle(docs[i], terms, idf)
    if (score <= 0) return
    if (inRange(a.pos)) score *= 1.6
    ranked.push({ ...a, score, coverage })
  })
  ranked.sort((x, y) => y.score - x.score || x.pos - y.pos)
  const top = ranked[0]?.score ?? 0
  return ranked.filter((r) => r.score >= top * 0.25)
}

/**
 * Artigo longo (CF art. 5º, LC 106 art. 35): mantém o caput e os incisos/parágrafos que têm as palavras da
 * pergunta, marcando com "[…]" o que ficou de fora; só então corta pelo orçamento.
 */
export function focusText(text: string, terms: RefTerm[], maxChars: number): string {
  if (text.length <= maxChars) return text
  return truncate(keepMatchingParts(text, terms), maxChars)
}

function keepMatchingParts(text: string, terms: RefTerm[]): string {
  const parts = text.split("\n")
  const counts = parts.map((part) => tokenCounts(part))
  // Palavra presente em quase todo inciso ("Ministério Público" no art. 35) não serve para escolher trechos
  const useful = terms.filter((t) => {
    if (!t.literal) return false
    const hits = counts.filter((c) => stemCount(c, t.stem) > 0).length
    return hits > 0 && hits <= Math.max(2, parts.length * 0.6)
  })
  if (useful.length === 0) return text
  const keep = parts.map((_, i) => i === 0 || useful.some((t) => stemCount(counts[i], t.stem) > 0))
  const out: string[] = []
  let skipped = false
  keep.forEach((k, i) => {
    if (k) {
      if (skipped) out.push("[…]")
      out.push(parts[i])
      skipped = false
    } else skipped = true
  })
  if (skipped) out.push("[…]")
  return out.join("\n")
}

/** Escolhe os artigos mais bem pontuados que cabem no orçamento; devolve na ordem do texto. */
export function pickRankedArticles(
  ranked: RankedArticle[],
  maxChars: number,
  opts: { maxArticles?: number; perArticleMax?: number; terms?: RefTerm[] } = {},
): RankedArticle[] {
  const { maxArticles = 8, perArticleMax = maxChars, terms = [] } = opts
  const chosen: RankedArticle[] = []
  let used = 0
  for (const r of ranked) {
    if (chosen.length >= maxArticles) break
    const room = maxChars - used
    if (room < 400) break
    const cap = Math.min(perArticleMax, room)
    // O 1º sempre entra (truncado se preciso); os demais só se couberem em pelo menos 60%
    const focused = terms.length > 0 && r.text.length > cap ? keepMatchingParts(r.text, terms) : r.text
    if (chosen.length > 0 && focused.length > cap && cap < focused.length * 0.6) continue
    const text = truncate(focused, cap)
    chosen.push({ ...r, text })
    used += text.length + 80
  }
  return chosen.sort((a, b) => a.pos - b.pos)
}

/** Palavras do nome do diploma (siglas, apelido): não servem para escolher artigos dentro dele. */
export function refNameTokens(ref: AiRefDiploma): Set<string> {
  const out = new Set<string>()
  for (const s of [...ref.siglas, ...ref.aliases, ref.apelido, ref.titulo]) {
    for (const t of norm(s).split(/[^a-z0-9]+/)) if (t.length >= 4) out.add(t)
  }
  return out
}

/**
 * Confere o link que a IA escreveu para um diploma da referencia-base/: mantém o slug existente, corrige
 * o slug "quase certo" pelo número e ano (ref-lc-106-2003 → ref-lc-rj-106-2003) ou devolve null (sem link).
 */
export function resolveRefSlug(slug: string, refs: AiRefDiploma[]): string | null {
  const m = slug.match(/^referencia-base\/(.+)$/i)
  if (!m) return slug
  const id = m[1].toLowerCase()
  if (id === "index" || refs.some((r) => r.id === id)) return slug
  const nums: string[] = id.match(/\d+/g) ?? []
  const candidates = refs.filter((r) => {
    const n = (r.numero || "").replace(/\D/g, "").replace(/^0+/, "")
    const ano = r.ano ? String(r.ano) : ""
    return n !== "" && nums.some((x) => x.replace(/^0+/, "") === n) && (!ano || nums.includes(ano))
  })
  return candidates.length === 1 ? candidates[0].slug : null
}

/**
 * Aplica o conferidor no texto da resposta antes de gravá-la: a conversa reaberta depois (com o índice
 * ainda não carregado) já mostra o link corrigido, e o link inventado sem correspondência vira texto.
 */
export function fixRefLinksInMarkdown(md: string, refs: AiRefDiploma[]): string {
  if (!md || !refs?.length) return md
  return md.replace(
    /\[([^\]]+)\]\(((?:\.\.?\/)*referencia-base\/[^)\s#]+?)(?:\.html|\.md)?(#[a-z0-9-]+)?\)/gi,
    (all, label: string, path: string, hash: string | undefined) => {
      const slug = path.replace(/^(?:\.\.?\/)+/, "")
      const fixed = resolveRefSlug(slug, refs)
      if (!fixed) return label
      return fixed === slug ? all : `[${label}](${fixed}.html${hash ?? ""})`
    },
  )
}

/** Links das resoluções para dispositivos da referencia-base/ (gerados pelo ReferenciaLinker). */
export function extractRefCitations(html: string): RefCitation[] {
  const out: RefCitation[] = []
  const seen = new Set<string>()
  const re = /href="[^"]*referencia-base\/(ref-[a-z0-9-]+)(?:\.html)?#((?:adct-)?art-\d+(?:-[a-z])?)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const key = `${m[1]}#${m[2]}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id: m[1], anchor: m[2] })
  }
  return out
}

/** Escolhe até `max` dispositivos citados, priorizando os mais citados e os das resoluções mais bem colocadas. */
export function rankCitations(perDoc: RefCitation[][], max = 3): RefCitation[] {
  const score = new Map<string, { c: RefCitation; n: number; first: number }>()
  perDoc.forEach((list, rank) => {
    for (const c of list) {
      const key = `${c.id}#${c.anchor}`
      const cur = score.get(key)
      if (cur) cur.n++
      else score.set(key, { c, n: 1, first: rank })
    }
  })
  return [...score.values()]
    .sort((a, b) => b.n - a.n || a.first - b.first)
    .slice(0, max)
    .map((x) => x.c)
}

const blocksCache = new Map<string, Promise<RefBlock[]>>()

/** Baixa e quebra em blocos a página do diploma (cache por sessão da página). */
export function fetchRefBlocks(url: string, signal?: AbortSignal): Promise<RefBlock[]> {
  const cached = blocksCache.get(url)
  if (cached) return cached
  const p = fetch(url, { signal })
    .then(async (resp) => {
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      return parseRefHtml(await resp.text())
    })
    .catch((err) => {
      blocksCache.delete(url)
      throw err
    })
  blocksCache.set(url, p)
  return p
}

/** Rótulo curto do diploma para cabeçalhos ("CF/88 — Constituição da República…"). */
export function refDisplayName(ref: AiRefDiploma): string {
  return ref.apelido && !ref.titulo.includes(ref.apelido) ? `${ref.apelido} — ${ref.titulo}` : ref.titulo
}

/**
 * Tira da pergunta os números de artigo e de diploma ("art. 129", "LC 106/2003") antes da busca de resoluções,
 * para a busca não confundir esses números com o número de uma resolução (ex.: Res. GPGJ 129/1982).
 */
export function stripReferenceNumbers(query: string): string {
  return query
    .replace(/(?<![\p{L}])art(?:igo)?s?\.?\s*\d+[ºo°]?(?:-[a-z])?(?:\s*(?:,|e)\s*\d+[ºo°]?(?:-[a-z])?)*/giu, " ")
    .replace(
      /(?<![\p{L}])(?:lc|lei\s+complementar|lei|decreto(?:[\s-]+lei)?|dl)(?:\s+(?:estadual|federal))?\s*(?:n[º°o.]*\s*)?\d[\d.]*(?:\s*\/\s*\d{2,4})?/giu,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim()
}
