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

export function normalizeStr(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

function isHiddenByStyle(el: HTMLElement | null, boundary: HTMLElement): boolean {
  let cur: HTMLElement | null = el
  while (cur && cur !== boundary) {
    if (cur.hidden) return true
    const cs = window.getComputedStyle(cur)
    if (cs.display === "none" || cs.visibility === "hidden") return true
    cur = cur.parentElement
  }
  return false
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

  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      if (!node.nodeValue || node.nodeValue.length === 0) return NodeFilter.FILTER_REJECT
      const parent = node.parentElement
      if (!parent) return NodeFilter.FILTER_REJECT
      if (parent.closest(EXCLUDED_ANCESTOR_SELECTOR)) return NodeFilter.FILTER_REJECT
      if (isHiddenByStyle(parent, article)) return NodeFilter.FILTER_REJECT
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

    const normChars: string[] = []
    const normToRaw: number[] = []
    for (let i = 0; i < rawText.length; i++) {
      const folded = rawText[i]
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
      for (let j = 0; j < folded.length; j++) {
        normChars.push(folded[j])
        normToRaw.push(i)
      }
    }

    models.push({
      segments,
      rawText,
      normText: normChars.join(""),
      normToRaw,
    })
  }

  return models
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

export function applyMarks(
  article: HTMLElement,
  blocks: TextBlockModel[],
  matches: RawMatchSpan[],
): HTMLElement[][] {
  if (matches.length === 0) return []

  interface NodeSlice {
    localStart: number
    localEnd: number
    matchIdx: number
  }

  const slicesByNode = new Map<Text, NodeSlice[]>()

  matches.forEach((m, matchIdx) => {
    const block = blocks[m.blockIdx]
    for (const seg of block.segments) {
      if (seg.rawEnd <= m.rawStart || seg.rawStart >= m.rawEnd) continue
      const localStart = Math.max(0, m.rawStart - seg.rawStart)
      const localEnd = Math.min(seg.rawEnd - seg.rawStart, m.rawEnd - seg.rawStart)
      if (localEnd <= localStart) continue
      const arr = slicesByNode.get(seg.node)
      const slice: NodeSlice = { localStart, localEnd, matchIdx }
      if (arr) arr.push(slice)
      else slicesByNode.set(seg.node, [slice])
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
  const groups: HTMLElement[][] = Array.from({ length: matches.length }, () => [])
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
