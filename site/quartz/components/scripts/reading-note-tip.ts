// Prévia da anotação ao passar o mouse num grifo com nota (FEAT-023, ajuste 5). Somente leitura:
// editar, trocar a cor, citar etc. continuam no cartão do grifo (clique ou Enter), que é dono do
// teclado. Só para mouse (toque e caneta não têm "hover"). Montada sob demanda no <body> e
// removida ao fechar. Texto do usuário sempre por textContent.
// ATENÇÃO (GOTCHAS): ao editar este arquivo com o iniciar.bat ligado, regrave também o
// reading-toolbar.inline.ts para o servidor recompilar.
import { computePosition, flip, offset, shift } from "@floating-ui/dom"
import { el, headerHeight, noteBox } from "./reading-dom"

const OPEN_DELAY_MS = 180
const CLOSE_GRACE_MS = 150
const NOTE_MARK = "mark.mgp-hl.mgp-hl--note"

export interface NoteTipHandle {
  hide(): void
  dispose(): void
}

export interface NoteTipOptions {
  article: HTMLElement
  /** Texto da anotação do grifo (vazio = sem prévia). */
  noteText(highlightId: string): string
  /** Cartão do grifo aberto, barra de seleção ativa etc.: a prévia não aparece. */
  blocked(): boolean
}

export function mountNoteTip(opts: NoteTipOptions): NoteTipHandle {
  const { article } = opts
  let tip: HTMLElement | null = null
  let tipId = ""
  let openTimer = 0
  let closeTimer = 0
  let disposed = false

  const selecting = () => {
    const selection = window.getSelection()
    return !!selection && !selection.isCollapsed
  }

  function hide() {
    window.clearTimeout(openTimer)
    window.clearTimeout(closeTimer)
    openTimer = 0
    closeTimer = 0
    tip?.remove()
    tip = null
    tipId = ""
  }

  function show(mark: HTMLElement, id: string) {
    if (disposed || !mark.isConnected || opts.blocked() || selecting()) return
    const text = opts.noteText(id).trim()
    if (!text) return
    hide()
    const node = el("div", "mgp-note-hover-tip")
    node.setAttribute("role", "tooltip")
    node.appendChild(noteBox(text, "mgp-note-hover-text"))
    node.appendChild(el("div", "mgp-note-hover-foot", "Clique no grifo para editar ou ver ações"))
    // O ponteiro pode ir do grifo para a prévia (ler nota longa, rolar) sem ela fechar
    node.addEventListener("pointerenter", () => window.clearTimeout(closeTimer))
    node.addEventListener("pointerleave", scheduleClose)
    document.body.appendChild(node)
    tip = node
    tipId = id
    const top = headerHeight() + 8
    void computePosition(mark, node, {
      strategy: "fixed",
      placement: "top-start",
      middleware: [offset(6), flip({ padding: { top, bottom: 8 } }), shift({ padding: { top, left: 8, right: 8, bottom: 8 } })],
    }).then(({ x, y }) => {
      if (tip !== node) return
      node.style.left = `${Math.round(x)}px`
      node.style.top = `${Math.round(y)}px`
      node.classList.add("is-ready")
    })
  }

  function scheduleClose() {
    window.clearTimeout(closeTimer)
    closeTimer = window.setTimeout(hide, CLOSE_GRACE_MS)
  }

  const markOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(NOTE_MARK) : null

  const onOver = (e: Event) => {
    const event = e as PointerEvent
    if (event.pointerType !== "mouse") return
    const mark = markOf(event.target)
    const id = mark?.dataset.hlId ?? ""
    if (!mark || !id) return
    window.clearTimeout(closeTimer)
    if (tip && tipId === id) return // outro pedaço do mesmo grifo: a prévia continua
    window.clearTimeout(openTimer)
    openTimer = window.setTimeout(() => show(mark, id), OPEN_DELAY_MS)
  }

  const onOut = (e: Event) => {
    const event = e as PointerEvent
    if (!markOf(event.target)) return
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null
    if (next && tip?.contains(next)) return
    const nextMark = markOf(next)
    if (nextMark && nextMark.dataset.hlId === (tipId || markOf(event.target)?.dataset.hlId)) return
    window.clearTimeout(openTimer)
    if (tip) scheduleClose()
  }

  const onScroll = (e: Event) => {
    if (tip && e.target instanceof Node && tip.contains(e.target)) return // rolagem da própria nota
    hide()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") hide() // sem preventDefault: o Esc segue para quem for dono dele
  }

  article.addEventListener("pointerover", onOver)
  article.addEventListener("pointerout", onOut)
  // Clique no grifo abre o cartão completo: a prévia sai da frente na hora
  article.addEventListener("pointerdown", hide)
  window.addEventListener("scroll", onScroll, { passive: true, capture: true })
  window.addEventListener("resize", hide)
  document.addEventListener("keydown", onKey, true)

  return {
    hide,
    dispose() {
      disposed = true
      hide()
      article.removeEventListener("pointerover", onOver)
      article.removeEventListener("pointerout", onOut)
      article.removeEventListener("pointerdown", hide)
      window.removeEventListener("scroll", onScroll, { capture: true })
      window.removeEventListener("resize", hide)
      document.removeEventListener("keydown", onKey, true)
    },
  }
}
