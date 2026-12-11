const PT_CONNECTORS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "a",
  "o",
  "as",
  "os",
  "em",
  "na",
  "no",
  "nas",
  "nos",
  "para",
  "por",
  "com",
  "ao",
  "aos",
])

const EXCLUDED_ANCESTOR_SELECTOR =
  "script, style, noscript, svg, button, input, textarea, select, .mgp-page-find, .clean-view-bar, .clean-para-eye-btn, .mgp-title-fn-popover, mark.mgp-find-mark"

const BLOCK_TAGS = new Set([
  "P",
  "LI",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "DD",
  "DT",
  "DIV",
  "PRE",
  "FIGCAPTION",
  "SUMMARY",
])

export interface TextSegment {
  node: Text
  rawStart: number
  rawEnd: number
}

export interface TextBlockModel {
  segments: TextSegment[]
  rawText: string
  normText: string
  normToRaw: number[]
}

export interface RawMatchSpan {
  blockIdx: number
  rawStart: number
  rawEnd: number
}

interface WordSpan {
  text: string
  start: number
  end: number
}

/** Caracteres invis\u00edveis que o Ctrl+F ignora (h\u00edfen suave, espa\u00e7os de largura zero, BOM). */
const INVISIBLE_RE = /[\u00ad\u200b-\u200d\u2060\ufeff]/
/** Qualquer espa\u00e7o Unicode (inclui \u00a0, \u2007, \u202f, \n, \t). */
const SPACE_RE = /\s/
/** Ordinais e grau digitados de formas diferentes ("1\u00ba", "1\u00b0", "1o") viram a mesma letra. */
const ORDINAL_FOLD: Record<string, string> = { "\u00ba": "o", "\u00b0": "o", "\u00aa": "a" }

/**
 * Dobra UM caractere bruto: "" (descartar), " " (espa\u00e7o) ou o texto min\u00fasculo sem diacr\u00edticos.
 * Usada igualmente no texto da p\u00e1gina e na pergunta digitada (normaliza\u00e7\u00e3o sim\u00e9trica).
 */
function foldChar(ch: string): string {
  if (SPACE_RE.test(ch)) return " "
  if (INVISIBLE_RE.test(ch)) return ""
  const ord = ORDINAL_FOLD[ch]
  if (ord) return ord
  return ch
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

/**
 * \u00cdndice normalizado de um texto bruto: espa\u00e7os consecutivos colapsados em um " " e,
 * para cada caractere normalizado, o offset do caractere bruto de origem (para o <mark>).
 */
export function buildNormIndex(rawText: string): { normText: string; normToRaw: number[] } {
  const normChars: string[] = []
  const normToRaw: number[] = []
  let lastWasSpace = false
  for (let i = 0; i < rawText.length; i++) {
    const folded = foldChar(rawText[i])
    if (folded === " ") {
      if (lastWasSpace) continue
      lastWasSpace = true
    } else if (folded.length > 0) {
      lastWasSpace = false
    }
    for (let j = 0; j < folded.length; j++) {
      normChars.push(folded[j])
      normToRaw.push(i)
    }
  }
  return { normText: normChars.join(""), normToRaw }
}

/** Normaliza\u00e7\u00e3o de texto (sem trim): NFD sem diacr\u00edticos, min\u00fasculas e espa\u00e7os colapsados. */
export function normalizeStr(raw: string): string {
  return buildNormIndex(raw).normText
}

/** Normaliza\u00e7\u00e3o da pergunta digitada: a mesma do texto da p\u00e1gina + trim. */
export function normalizeQuery(raw: string): string {
  return normalizeStr(raw).trim()
}

/**
 * "Este elemento (ou algum ancestral até o boundary) está oculto?" com memória por passada:
 * cada elemento consulta getComputedStyle uma única vez, em vez de repetir a cadeia inteira de
 * ancestrais para cada nó de texto (na CF/88 são ~7 mil nós; PERF-002).
 */
function makeHiddenChecker(boundary: HTMLElement): (el: HTMLElement | null) => boolean {
  const cache = new Map<HTMLElement, boolean>()
  const check = (el: HTMLElement | null): boolean => {
    if (!el || el === boundary) return false
    const known = cache.get(el)
    if (known !== undefined) return known
    let hidden = el.hidden
    if (!hidden) {
      const cs = window.getComputedStyle(el)
      hidden = cs.display === "none" || cs.visibility === "hidden"
    }
    const result = hidden || check(el.parentElement)
    cache.set(el, result)
    return result
  }
  return check
}

function findClosestBlock(el: HTMLElement | null, boundary: HTMLElement): HTMLElement {
  let cur: HTMLElement | null = el
  while (cur && cur !== boundary) {
    if (BLOCK_TAGS.has(cur.tagName)) return cur
    cur = cur.parentElement
  }
  return boundary
}

export function collectArticleBlocks(article: HTMLElement): TextBlockModel[] {
  const blockMap = new Map<HTMLElement, Text[]>()
  const blockOrder: HTMLElement[] = []
  const isHidden = makeHiddenChecker(article)
  const excludedCache = new Map<HTMLElement, boolean>()
  const isExcluded = (parent: HTMLElement): boolean => {
    let known = excludedCache.get(parent)
    if (known === undefined) {
      known = parent.closest(EXCLUDED_ANCESTOR_SELECTOR) !== null
      excludedCache.set(parent, known)
    }
    return known
  }

  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      if (!node.nodeValue || node.nodeValue.length === 0) return NodeFilter.FILTER_REJECT
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      if (isExcluded(parent)) return NodeFilter.FILTER_REJECT
      if (isHidden(parent)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })

  let current = walker.nextNode()
  while (current) {
    const textNode = current as Text
    const blockEl = findClosestBlock(textNode.parentElement, article)
    let arr = blockMap.get(blockEl)
    if (!arr) {
      arr = []
      blockMap.set(blockEl, arr)
      blockOrder.push(blockEl)
    }
    arr.push(textNode)
    current = walker.nextNode()
  }

  const models: TextBlockModel[] = []
  for (const blockEl of blockOrder) {
    const nodes = blockMap.get(blockEl)!
    const segments: TextSegment[] = []
    let rawText = ""
    for (const node of nodes) {
      const val = node.nodeValue || ""
      const rawStart = rawText.length
      rawText += val
      segments.push({ node, rawStart, rawEnd: rawText.length })
    }
    if (!rawText.trim()) continue

    models.push(buildBlockModel(segments, rawText))
  }

  return models
}

/** Monta o modelo de um bloco a partir dos n\u00f3s de texto j\u00e1 concatenados (puro, test\u00e1vel). */
export function buildBlockModel(segments: TextSegment[], rawText: string): TextBlockModel {
  const { normText, normToRaw } = buildNormIndex(rawText)
  return { segments, rawText, normText, normToRaw }
}

function extractWords(normText: string): WordSpan[] {
  const words: WordSpan[] = []
  const re = /[\p{L}\p{N}]+/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(normText)) !== null) {
    words.push({ text: m[0], start: m.index, end: m.index + m[0].length })
  }
  return words
}

function normSpanToRaw(
  block: TextBlockModel,
  normStart: number,
  normEnd: number,
): { rawStart: number; rawEnd: number } | null {
  if (normStart < 0 || normEnd <= normStart || normEnd > block.normToRaw.length) return null
  const rawStart = block.normToRaw[normStart]
  let rawEnd = block.normToRaw[normEnd - 1] + 1
  while (rawEnd < block.rawText.length && /[\u0300-\u036f]/.test(block.rawText[rawEnd])) {
    rawEnd++
  }
  if (rawEnd <= rawStart) return null
  return { rawStart, rawEnd }
}

export function findMatchesInBlocks(blocks: TextBlockModel[], tokens: string[]): RawMatchSpan[] {
  if (tokens.length === 0) return []

  const runSearch = (mode: "prefix" | "substring"): RawMatchSpan[] => {
    const matches: RawMatchSpan[] = []

    if (tokens.length === 1) {
      const tok = tokens[0]
      for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
        const block = blocks[bIdx]
        if (mode === "prefix") {
          const words = extractWords(block.normText)
          for (const w of words) {
            if (w.text.startsWith(tok)) {
              const rawSpan = normSpanToRaw(block, w.start, w.start + tok.length)
              if (rawSpan) matches.push({ blockIdx: bIdx, ...rawSpan })
            }
          }
        } else {
          let pos = 0
          while (pos <= block.normText.length - tok.length) {
            const idx = block.normText.indexOf(tok, pos)
            if (idx === -1) break
            const rawSpan = normSpanToRaw(block, idx, idx + tok.length)
            if (rawSpan) matches.push({ blockIdx: bIdx, ...rawSpan })
            pos = idx + tok.length
          }
        }
      }
      return matches
    }

    const wordMatchesTok = (word: string, tok: string) =>
      mode === "prefix" ? word.startsWith(tok) : word.includes(tok)

    for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
      const block = blocks[bIdx]
      const words = extractWords(block.normText)
      if (words.length < tokens.length) continue

      for (let i = 0; i < words.length; i++) {
        if (!wordMatchesTok(words[i].text, tokens[0])) continue

        let curWordIdx = i
        let ok = true
        for (let k = 1; k < tokens.length; k++) {
          let foundNext = -1
          let skippedConnectors = 0
          for (let j = curWordIdx + 1; j < words.length; j++) {
            if (wordMatchesTok(words[j].text, tokens[k])) {
              foundNext = j
              break
            }
            if (PT_CONNECTORS.has(words[j].text) && skippedConnectors < 2) {
              skippedConnectors++
              continue
            }
            break
          }
          if (foundNext === -1) {
            ok = false
            break
          }
          curWordIdx = foundNext
        }

        if (ok) {
          const rawSpan = normSpanToRaw(block, words[i].start, words[curWordIdx].end)
          if (rawSpan) matches.push({ blockIdx: bIdx, ...rawSpan })
          i = curWordIdx
        }
      }
    }

    return matches
  }

  const prefixMatches = runSearch("prefix")
  if (prefixMatches.length > 0) return prefixMatches
  return runSearch("substring")
}

const WORD_CHAR_RE = /[\p{L}\p{N}]/u

/**
 * Procura a frase normalizada inteira (como o Ctrl+F), sem sobreposição.
 * `wordStart`: só aceita ocorrências que comecem no início de uma palavra.
 */
function findPhraseInBlocks(
  blocks: TextBlockModel[],
  phrase: string,
  wordStart: boolean,
): RawMatchSpan[] {
  const matches: RawMatchSpan[] = []
  const phraseStartsWithWordChar = WORD_CHAR_RE.test(phrase[0])
  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx]
    let pos = 0
    while (pos <= block.normText.length - phrase.length) {
      const idx = block.normText.indexOf(phrase, pos)
      if (idx === -1) break
      const prev = idx > 0 ? block.normText[idx - 1] : ""
      if (wordStart && phraseStartsWithWordChar && prev && WORD_CHAR_RE.test(prev)) {
        pos = idx + 1
        continue
      }
      const rawSpan = normSpanToRaw(block, idx, idx + phrase.length)
      if (rawSpan) matches.push({ blockIdx: bIdx, ...rawSpan })
      pos = idx + phrase.length
    }
  }
  return matches
}

/**
 * Busca da página (Modo B), em camadas — a primeira que achar algo vence:
 * 1. frase exata no início de palavra ("art. 28", "§ 1º" — igual ao Ctrl+F, sem pegar "parte");
 * 2. palavras na ordem, ignorando pontuação e até 2 conectivos ("art 28" acha "Art. 28");
 * 3. frase exata em qualquer posição (como o Ctrl+F).
 */
export function findPageMatches(blocks: TextBlockModel[], rawQuery: string): RawMatchSpan[] {
  const phrase = normalizeQuery(rawQuery)
  if (!phrase) return []

  const byPhraseAtWord = findPhraseInBlocks(blocks, phrase, true)
  if (byPhraseAtWord.length > 0) return byPhraseAtWord

  // Pontuação solta ("art.", "§") não vira palavra: tokens = só letras/números da pergunta
  const wordTokens = extractWords(phrase).map((w) => w.text)
  if (wordTokens.length > 0) {
    const byWords = findMatchesInBlocks(blocks, wordTokens)
    if (byWords.length > 0) return byWords
  }

  return findPhraseInBlocks(blocks, phrase, false)
}

export function clearMarks(article: HTMLElement): void {
  const marks = article.querySelectorAll("mark.mgp-find-mark")
  if (marks.length === 0) return
  const touchedParents = new Set<Node>()
  marks.forEach((mark) => {
    const parent = mark.parentNode
    if (!parent) return
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark)
    }
    parent.removeChild(mark)
    touchedParents.add(parent)
  })
  touchedParents.forEach((p) => p.normalize())
  article.normalize()
}

/** Pedaço de um resultado dentro de UM nó de texto (um resultado pode atravessar <a>/<strong>). */
export interface MatchSlice {
  node: Text
  localStart: number
  localEnd: number
}

/**
 * Teto de resultados marcados com <mark> no caminho antigo (navegador sem CSS Custom Highlight
 * API): acima disso a página travava (PERF-002: "a" na CF/88 = ~11 mil marcas). O contador
 * continua mostrando o total real.
 */
export const MAX_FALLBACK_MARKS = 1500

/**
 * Fatia cada resultado pelos nós de texto do bloco: um grupo por resultado, na ordem dos
 * resultados (puro, testável). `limit` corta a lista de resultados antes de fatiar.
 */
export function sliceMatches(
  blocks: TextBlockModel[],
  matches: RawMatchSpan[],
  limit = Infinity,
): MatchSlice[][] {
  const groups: MatchSlice[][] = []
  const count = Math.min(matches.length, limit)
  for (let i = 0; i < count; i++) {
    const m = matches[i]
    const block = blocks[m.blockIdx]
    const group: MatchSlice[] = []
    if (block) {
      for (const seg of block.segments) {
        if (seg.rawEnd <= m.rawStart || seg.rawStart >= m.rawEnd) continue
        const localStart = Math.max(0, m.rawStart - seg.rawStart)
        const localEnd = Math.min(seg.rawEnd - seg.rawStart, m.rawEnd - seg.rawStart)
        if (localEnd > localStart) group.push({ node: seg.node, localStart, localEnd })
      }
    }
    groups.push(group)
  }
  return groups
}

/**
 * Resultados como Ranges (CSS Custom Highlight API): pinta sem tocar no DOM. Um grupo por
 * resultado lógico; grupos vazios (nó sumiu) são descartados.
 */
export function buildMatchRanges(blocks: TextBlockModel[], matches: RawMatchSpan[]): Range[][] {
  const out: Range[][] = []
  for (const group of sliceMatches(blocks, matches)) {
    const ranges: Range[] = []
    for (const s of group) {
      const len = s.node.nodeValue?.length ?? 0
      if (!s.node.isConnected || s.localEnd > len) continue
      const range = document.createRange()
      range.setStart(s.node, s.localStart)
      range.setEnd(s.node, s.localEnd)
      ranges.push(range)
    }
    if (ranges.length > 0) out.push(ranges)
  }
  return out
}

export function applyMarks(
  article: HTMLElement,
  blocks: TextBlockModel[],
  matches: RawMatchSpan[],
  limit = MAX_FALLBACK_MARKS,
): HTMLElement[][] {
  if (matches.length === 0) return []

  interface NodeSlice {
    localStart: number
    localEnd: number
    matchIdx: number
  }

  const slicesByNode = new Map<Text, NodeSlice[]>()

  sliceMatches(blocks, matches, limit).forEach((group, matchIdx) => {
    for (const { node, localStart, localEnd } of group) {
      const arr = slicesByNode.get(node)
      const slice: NodeSlice = { localStart, localEnd, matchIdx }
      if (arr) arr.push(slice)
      else slicesByNode.set(node, [slice])
    }
  })

  // Fatiamento em ordem reversa dentro de cada nó Text: preserva 100% dos links <a> e tags inline
  slicesByNode.forEach((slices, textNode) => {
    if (!textNode.parentNode) return
    slices.sort((a, b) => b.localStart - a.localStart)
    for (const s of slices) {
      const len = textNode.nodeValue?.length ?? 0
      if (s.localStart < 0 || s.localEnd > len || s.localEnd <= s.localStart) continue
      if (s.localEnd < len) {
        textNode.splitText(s.localEnd)
      }
      const targetNode = s.localStart > 0 ? textNode.splitText(s.localStart) : textNode
      const mark = document.createElement("mark")
      mark.className = "mgp-find-mark"
      mark.dataset.findIdx = String(s.matchIdx)
      targetNode.parentNode?.insertBefore(mark, targetNode)
      mark.appendChild(targetNode)
    }
  })

  // Agrupa todos os fragmentos <mark> pelo mesmo data-find-idx como 1 único resultado lógico
  const groups: HTMLElement[][] = Array.from({ length: Math.min(matches.length, limit) }, () => [])
  article.querySelectorAll<HTMLElement>("mark.mgp-find-mark").forEach((mark) => {
    const idx = Number(mark.dataset.findIdx)
    if (Number.isInteger(idx) && idx >= 0 && idx < groups.length) {
      groups[idx].push(mark)
    }
  })

  return groups.filter((g) => g.length > 0)
}

export function openAncestorCollapsibles(el: HTMLElement): void {
  let cur: HTMLElement | null = el.parentElement
  while (cur) {
    if (cur.tagName === "DETAILS") {
      ;(cur as HTMLDetailsElement).open = true
    } else if (
      cur.classList.contains("callout") &&
      cur.classList.contains("is-collapsible") &&
      cur.classList.contains("is-collapsed")
    ) {
      cur.classList.remove("is-collapsed")
      const content = cur.getElementsByClassName("callout-content")[0] as HTMLElement | undefined
      if (content) content.style.gridTemplateRows = "1fr"
    }
    cur = cur.parentElement
  }
}
