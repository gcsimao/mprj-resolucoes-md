// Salto do Ctrl+K até o trecho encontrado (FEAT-026): parte de DOM, usada por search.inline.ts.
// Origem: grava o destaque escolhido na prévia. Destino: acha o trecho no <article>, abre blocos
// recolhidos, rola até ele e o destaca por ~2,5 s com <mark> temporários.
import {
  buildSnippet,
  locateJump,
  parseStoredJump,
  SEARCH_JUMP_KEY,
  SearchJump,
} from "./search-jump"

const MARK_CLASS = "mgp-search-jump"
const MARK_MS = 2500
const BLOCK_SELECTOR = "p, li, td, th, dd, dt, blockquote, h1, h2, h3, h4, h5, h6"

/* ---------------------------------------------------------------------------
 * Origem (modal da busca)
 * ------------------------------------------------------------------------- */

/** Destaque clicado; senão o primeiro visível na área rolável da prévia; senão o primeiro. */
function pickHighlight(preview: HTMLElement, clicked: Element | null, clickY?: number): HTMLElement | null {
  const all = Array.from(preview.querySelectorAll<HTMLElement>(".highlight"))
  if (all.length === 0) return null
  const direct = clicked?.closest<HTMLElement>(".highlight")
  if (direct && preview.contains(direct)) return direct
  const box = preview.getBoundingClientRect()
  const visible = all.filter((h) => {
    const r = h.getBoundingClientRect()
    return r.height > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1
  })
  if (visible.length === 0) {
    // Rolou até um ponto sem destaque à vista: o próximo destaque abaixo dele (senão o último),
    // em vez de voltar ao 1º da norma (BUG-010)
    const below = all.find((h) => h.getBoundingClientRect().top >= box.top)
    return below ?? all[all.length - 1]
  }
  if (clickY === undefined) {
    // Sem clique: o destaque visível mais longo (mesma regra da rolagem da prévia), para que
    // "mandado de segurança" vença um "de" na linha de cima (BUG-010). Empate: o primeiro.
    let longest = visible[0]
    for (const h of visible) {
      if ((h.textContent ?? "").length > (longest.textContent ?? "").length) longest = h
    }
    return longest
  }
  // Clique na prévia fora de um destaque: o destaque visível mais próximo da linha clicada
  let best = visible[0]
  let bestDist = Infinity
  for (const h of visible) {
    const r = h.getBoundingClientRect()
    const dist = Math.abs((r.top + r.bottom) / 2 - clickY)
    if (dist < bestDist) {
      best = h
      bestDist = dist
    }
  }
  return best
}

export interface SaveJumpOptions {
  slug: string
  query: string
  /** Contêiner rolável da prévia; ausente quando a prévia não é desta norma (ou não existe). */
  preview?: HTMLElement | null
  clicked?: Element | null
  clickY?: number
}

/** Grava o salto antes de navegar. Sem prévia utilizável, o destino usa a 1ª ocorrência da consulta. */
export function saveSearchJump(opts: SaveJumpOptions): void {
  const query = opts.query.trim()
  if (!query) return
  const jump: SearchJump = {
    slug: opts.slug,
    query,
    matchIndex: 0,
    snippet: "",
    matchOffset: 0,
    matchLength: 0,
    matchText: "",
    at: Date.now(),
  }
  const preview = opts.preview
  const chosen = preview ? pickHighlight(preview, opts.clicked ?? null, opts.clickY) : null
  if (preview && chosen) {
    const all = Array.from(preview.querySelectorAll<HTMLElement>(".highlight"))
    jump.matchIndex = Math.max(0, all.indexOf(chosen))
    const block = chosen.closest<HTMLElement>(BLOCK_SELECTOR) ?? chosen.parentElement
    if (block) {
      const range = document.createRange()
      range.setStart(block, 0)
      range.setEndBefore(chosen)
      const start = range.toString().length
      Object.assign(jump, buildSnippet(block.textContent ?? "", start, (chosen.textContent ?? "").length))
    }
  }
  try {
    sessionStorage.setItem(SEARCH_JUMP_KEY, JSON.stringify(jump))
  } catch {
    // sessionStorage indisponível: a navegação segue sem o salto
  }
}

/** Esquece um salto gravado (a norma vai abrir no topo, como pedido pela busca). */
export function clearSearchJump(): void {
  try {
    sessionStorage.removeItem(SEARCH_JUMP_KEY)
  } catch {
    // sessionStorage indisponível: nada a limpar
  }
}

/* ---------------------------------------------------------------------------
 * Destino (página aberta)
 * ------------------------------------------------------------------------- */

interface TextPiece {
  node: Text
  start: number
}

function collectText(article: HTMLElement): { text: string; pieces: TextPiece[] } {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("script, style, template, [data-global-filter-hidden]")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  })
  const pieces: TextPiece[] = []
  let text = ""
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const value = n.nodeValue ?? ""
    if (!value) continue
    pieces.push({ node: n as Text, start: text.length })
    text += value
  }
  return { text, pieces }
}

/** Envolve [start, end) do texto do artigo em <mark>, um por nó de texto atravessado. */
function wrapRange(pieces: TextPiece[], start: number, end: number): HTMLElement[] {
  const marks: HTMLElement[] = []
  for (const piece of pieces) {
    const len = piece.node.nodeValue?.length ?? 0
    const from = Math.max(start, piece.start)
    const to = Math.min(end, piece.start + len)
    if (from >= to) continue
    const range = document.createRange()
    range.setStart(piece.node, from - piece.start)
    range.setEnd(piece.node, to - piece.start)
    const mark = document.createElement("mark")
    mark.className = MARK_CLASS
    try {
      range.surroundContents(mark)
      marks.push(mark)
    } catch {
      // nó alterado no meio do caminho: segue com o que deu para marcar
    }
  }
  return marks
}

/** Abre <details> fechados e callouts recolhidos (ex.: "Detalhes do Ato Normativo") até o alvo. */
function revealAncestors(target: Element, article: HTMLElement) {
  for (let el: Element | null = target; el && el !== article; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement && !el.open) el.open = true
    if (el.classList.contains("callout") && el.classList.contains("is-collapsed")) {
      el.classList.remove("is-collapsed")
      const content = el.querySelector<HTMLElement>(":scope > .callout-content")
      if (content) content.style.gridTemplateRows = "1fr"
    }
  }
}

/**
 * Chamado no `nav`: consome o salto gravado (se for desta página e ainda valer), rola até o
 * trecho e o destaca. Os <mark> saem em ~2,5 s, no primeiro clique ou ao digitar "/" (busca na
 * página), e o texto é reunido com normalize() para o DOM voltar ao que era.
 */
export function applySearchJump(currentSlug: string): void {
  let jump: SearchJump | null = null
  try {
    jump = parseStoredJump(sessionStorage.getItem(SEARCH_JUMP_KEY), Date.now())
    if (!jump) {
      sessionStorage.removeItem(SEARCH_JUMP_KEY)
      return
    }
    if (jump.slug !== currentSlug) return
    sessionStorage.removeItem(SEARCH_JUMP_KEY)
  } catch {
    return
  }
  // Link com #âncora (ex.: #art-8) já tem destino próprio
  if (window.location.hash) return
  const article = document.querySelector<HTMLElement>(".page > #quartz-body > .center article")
  if (!article || article.dataset.globalFilterHidden === "true") return

  const { text, pieces } = collectText(article)
  const hit = locateJump(text, jump)
  if (!hit) return
  const marks = wrapRange(pieces, hit.start, hit.end)
  if (marks.length === 0) return
  revealAncestors(marks[0], article)

  let done = false
  let timer = 0
  const clear = () => {
    if (done) return
    done = true
    window.clearTimeout(timer)
    document.removeEventListener("pointerdown", clear, true)
    document.removeEventListener("keydown", onKey, true)
    const parents = new Set<Node>()
    for (const mark of marks) {
      const parent = mark.parentNode
      if (!parent) continue
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
      parent.removeChild(mark)
      parents.add(parent)
    }
    for (const parent of parents) parent.normalize()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "/") clear()
  }
  document.addEventListener("pointerdown", clear, true)
  document.addEventListener("keydown", onKey, true)
  window.addCleanup(clear)
  timer = window.setTimeout(clear, MARK_MS)

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  requestAnimationFrame(() => {
    if (!done) marks[0].scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" })
  })
}
