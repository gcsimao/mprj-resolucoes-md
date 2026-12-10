// Barra Flutuante de Leitura (FEAT-021): peças de DOM sem estado, usadas por
// reading-toolbar.inline.ts. Modelo de texto do article, criação/remoção dos <mark> e utilitários.
// ATENÇÃO (GOTCHAS): ao editar este arquivo com o iniciar.bat ligado, regrave também o
// reading-toolbar.inline.ts para o servidor recompilar.
import { type HighlightColor } from "./user-data-store"
import { squeeze, type Piece, type SqueezedText } from "./reading-anchor"
import { READING_EXCLUDED_SELECTOR } from "./reading-scope"

const BLOCK_SELECTOR = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, div, figcaption, summary"

export const ICONS = {
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  quote:
    '<path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>',
  ai: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 3.5"/><path d="M12 16h.01"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  // Painel "Meu Acervo" (FEAT-022)
  goto: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"/>',
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  // Menu do artigo (⋮): copiar link
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  // "Notinha": marca visual de anotação no Meu Acervo, no cartão do grifo e na prévia
  sticky:
    '<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/>',
} as const

export type IconName = keyof typeof ICONS

// ---------- Pequenos utilitários de DOM ----------

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * Bloco de anotação (mesmo visual no Meu Acervo, no cartão do grifo e na prévia): ícone de
 * notinha + texto. O texto é do usuário: entra sempre por textContent.
 */
export function noteBox(text: string, className: string): HTMLElement {
  const box = el("div", `mgp-note-box ${className}`)
  const mark = el("span", "mgp-note-box-icon")
  mark.appendChild(icon("sticky"))
  box.appendChild(mark)
  box.appendChild(el("span", "mgp-note-box-text", text))
  return box
}

/** Ícone a partir de traçados FIXOS deste arquivo (nunca recebe dado do usuário). */
export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  for (const [k, v] of Object.entries({
    width: "15",
    height: "15",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })) {
    svg.setAttribute(k, v)
  }
  svg.innerHTML = ICONS[name]
  return svg
}

export function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", className, label)
  b.type = "button"
  b.addEventListener("click", onClick)
  return b
}

export function headerHeight(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--ds-header-height")
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : 54
}

// ---------- Modelo de texto do article ----------

export interface Seg {
  node: Text
  start: number
  end: number
}

export interface TextModel {
  raw: string
  segs: Seg[]
  index: SqueezedText
}

export function isRendered(node: Text): boolean {
  const parent = node.parentElement
  return !!parent && parent.getClientRects().length > 0
}

/**
 * Texto corrido do article (fora das zonas excluídas) + de qual nó veio cada pedaço. Entre
 * blocos diferentes entra uma quebra de linha "virtual", para palavras não grudarem.
 */
export function buildModel(article: HTMLElement, visibleOnly = false): TextModel {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        return (node as Element).matches(READING_EXCLUDED_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const segs: Seg[] = []
  const parts: string[] = []
  let length = 0
  let lastBlock: Element | null = null
  let current = walker.nextNode()
  while (current) {
    const node = current as Text
    current = walker.nextNode()
    const value = node.nodeValue ?? ""
    if (!value) continue
    if (visibleOnly && !isRendered(node)) continue
    const block = node.parentElement?.closest(BLOCK_SELECTOR) ?? null
    if (segs.length > 0 && block !== lastBlock) {
      parts.push("\n")
      length += 1
    }
    lastBlock = block
    segs.push({ node, start: length, end: length + value.length })
    parts.push(value)
    length += value.length
  }
  const raw = parts.join("")
  return { raw, segs, index: squeeze(raw) }
}

// ---------- Grifos no DOM ----------

export function unwrapMarks(article: HTMLElement) {
  const marks = article.querySelectorAll("mark.mgp-hl")
  if (marks.length === 0) return
  const parents = new Set<Node>()
  marks.forEach((mark) => {
    const parent = mark.parentNode
    if (!parent) return
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
    parent.removeChild(mark)
    parents.add(parent)
  })
  parents.forEach((p) => p.normalize())
}

export interface MarkStyle {
  color: HighlightColor
  hasNote: boolean
}

/**
 * Envolve os pedaços em <mark>. Primeiro resolve TODOS os cortes (nó + posições) e só então
 * mexe no DOM, do fim do texto para o início: cortar de trás para frente não desloca as
 * posições que ainda faltam no mesmo nó. Devolve os ids efetivamente aplicados.
 */
export function wrapPieces(model: TextModel, pieces: Piece[], styles: Map<string, MarkStyle>): Set<string> {
  interface Slice {
    seg: Seg
    from: number
    to: number
    id: string
  }
  const slices: Slice[] = []
  let cursor = 0
  for (const piece of pieces) {
    while (cursor < model.segs.length && model.segs[cursor].end <= piece.start) cursor++
    for (let i = cursor; i < model.segs.length && model.segs[i].start < piece.end; i++) {
      const seg = model.segs[i]
      const from = Math.max(0, piece.start - seg.start)
      const to = Math.min(seg.end, piece.end) - seg.start
      if (to > from) slices.push({ seg, from, to, id: piece.id })
    }
  }

  const applied = new Set<string>()
  for (let i = slices.length - 1; i >= 0; i--) {
    const { seg, from, to, id } = slices[i]
    const style = styles.get(id)
    const node = seg.node
    const parent = node.parentNode
    const value = node.nodeValue ?? ""
    if (!style || !parent || to > value.length) continue
    if (!value.slice(from, to).trim()) continue // só espaço/quebra entre blocos: não marca
    if (node.parentElement?.closest("mark.mgp-hl")) continue // nunca <mark> dentro de <mark>
    if (to < value.length) node.splitText(to)
    const target = from > 0 ? node.splitText(from) : node
    const mark = document.createElement("mark")
    mark.className = `mgp-hl mgp-hl--${style.color}${style.hasNote ? " mgp-hl--note" : ""}`
    mark.dataset.hlId = id
    target.parentNode?.insertBefore(mark, target)
    mark.appendChild(target)
    applied.add(id)
  }
  return applied
}
