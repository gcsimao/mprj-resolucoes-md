// Atalho "#" dos artigos (FEAT-026): cada âncora .mgp-ref-art-anchor (#art-X) vira um botão discreto
// que copia o link direto do artigo. O "#" é desenhado por CSS (custom.scss); aqui só entram os
// atributos de acessibilidade e UM listener delegado de clique e outro de teclado no <article>.
import { articleLabelFromAnchorId } from "./reading-citation"
import { centerTop, showTip } from "./reading-actions"

const ANCHOR_SELECTOR = ".mgp-ref-art-anchor[id]"

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function articleAnchorUrl(id: string): string {
  return `${window.location.origin}${window.location.pathname}#${encodeURIComponent(id)}`
}

export function setupArticleAnchorLinks(article: HTMLElement): void {
  for (const anchor of article.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR)) {
    const label = articleLabelFromAnchorId(anchor.id)
    if (!label) continue
    const text = `Copiar link do ${label}`
    anchor.setAttribute("role", "button")
    anchor.tabIndex = 0
    anchor.title = text
    anchor.setAttribute("aria-label", text)
  }

  const activate = (anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect()
    void copyText(articleAnchorUrl(anchor.id)).then((ok) => {
      showTip(ok ? "Link do artigo copiado" : "Não foi possível copiar", centerTop(rect))
    })
  }
  const anchorOf = (target: EventTarget | null): HTMLElement | null => {
    const el = target instanceof Element ? target.closest<HTMLElement>(ANCHOR_SELECTOR) : null
    return el && article.contains(el) && el.getAttribute("role") === "button" ? el : null
  }
  const onClick = (e: MouseEvent) => {
    const anchor = anchorOf(e.target)
    if (!anchor) return
    e.preventDefault()
    activate(anchor)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return
    const anchor = anchorOf(e.target)
    if (!anchor) return
    e.preventDefault()
    activate(anchor)
  }
  article.addEventListener("click", onClick)
  article.addEventListener("keydown", onKey)
  window.addCleanup(() => {
    article.removeEventListener("click", onClick)
    article.removeEventListener("keydown", onKey)
  })
}
