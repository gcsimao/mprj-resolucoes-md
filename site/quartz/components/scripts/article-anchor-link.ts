// Menu de ações do artigo (⋮) e destaque temporário ao chegar em #art-X.
// - Cada âncora .mgp-ref-art-anchor (#art-X / #adct-art-X) vira o gatilho de um menu discreto na
//   margem esquerda: Copiar link do artigo, Citar artigo (bloco inteiro) e Perguntar à IA.
//   O "⋮" é desenhado por CSS (custom.scss); aqui entram os atributos de acessibilidade, UM
//   listener delegado de clique e outro de teclado no <article>, e o menu (no <body>, sob demanda).
// - Chegar com #art-X (abrir a página ou trocar o hash) marca o parágrafo por ~2,5 s
//   (.mgp-art-arrival-pulse) em vez do antigo destaque :target permanente.
// - O bloco do artigo (caput + §§ + incisos) é montado por article-block.ts (puro, testado).
// ATENÇÃO (GOTCHAS): com o iniciar.bat ligado, regrave o reading-toolbar.inline.ts (que importa
// este arquivo) para o servidor recompilar.
import { computePosition, flip, offset, shift } from "@floating-ui/dom"
import { ARTICLE_ANCHOR_QUERY, clampQuote, collectArticleBlock, type BlockInfo } from "./article-block"
import { articleLabelFromAnchorId, formatCitationHtml, formatCitationText } from "./reading-citation"
import { MAX_QUOTE, askAiAbout, centerTop, copyRich, currentNormTitle, showTip } from "./reading-actions"
import { button, el, headerHeight, icon, type IconName } from "./reading-dom"
import { READING_EXCLUDED_SELECTOR } from "./reading-scope"

const ANCHOR_SELECTOR = ".mgp-ref-art-anchor[id]"
const TRIGGER_LABEL = "Ações do artigo"
const MENU_ID = "mgp-art-menu"
const ARRIVAL_CLASS = "mgp-art-arrival-pulse"
const ARRIVAL_MS = 2500
const ARRIVAL_CALM_MS = 2000
/** Rolagem acima disto (px) com o menu aberto fecha o menu; abaixo, ele acompanha o artigo. */
const SCROLL_CLOSE_PX = 160
const HASH_RE = /^(?:adct-)?art-\d+(?:-[a-z])?$/
/** Blocos internos que viram "\n" no texto (parágrafos e itens de lista). */
const TEXT_BLOCKS = "p, li, dd, dt, blockquote, td, th, div, h5, h6"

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

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
const isHidden = (node: Element) => getComputedStyle(node).display === "none"

/** Parágrafo (ou item) que abre o artigo: onde fica a âncora. */
function articleStart(anchor: HTMLElement, article: HTMLElement): HTMLElement | null {
  const start = anchor.closest<HTMLElement>("p, li") ?? anchor.parentElement
  return start && article.contains(start) && start !== article ? start : null
}

/**
 * Texto visível de um elemento: pula o que está oculto (display: none, como o <del> escondido
 * pela Leitura Limpa), controles de interface e a própria âncora/gatilho; "\n" entre blocos.
 */
function visibleText(root: Element): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT
      const element = node as Element
      if (element.matches(`${READING_EXCLUDED_SELECTOR}, ${ANCHOR_SELECTOR}`) || isHidden(element)) {
        return NodeFilter.FILTER_REJECT
      }
      return element.tagName === "BR" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    },
  })
  let out = ""
  let lastBlock: Element | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      out += "\n" // <br>
      continue
    }
    const parent = node.parentElement
    const block = parent?.closest(TEXT_BLOCKS) ?? null
    const inside = block && root.contains(block) ? block : root
    if (lastBlock && inside !== lastBlock) out += "\n"
    lastBlock = inside
    out += node.textContent ?? ""
  }
  return out
}

function describeBlock(node: Element): BlockInfo {
  const tag = node.tagName.toLowerCase()
  const hasArticleAnchor = node.matches(ARTICLE_ANCHOR_QUERY) || !!node.querySelector(ARTICLE_ANCHOR_QUERY)
  const hidden = isHidden(node)
  // Parada ou oculto: o texto não é usado (não gasta leitura do DOM)
  const stop = hasArticleAnchor || ["h1", "h2", "h3", "h4", "hr", "details"].includes(tag)
  return { tag, hasArticleAnchor, hidden, text: stop || hidden ? "" : visibleText(node) }
}

function* followingBlocks(start: Element): Generator<BlockInfo> {
  for (let node = start.nextElementSibling; node; node = node.nextElementSibling) yield describeBlock(node)
}

/** Caput + §§ + incisos/alíneas do artigo da âncora, até o próximo artigo ou título. */
export function articleBlockText(anchor: HTMLElement, article: HTMLElement): string {
  const start = articleStart(anchor, article)
  if (!start) return ""
  const head: BlockInfo = { tag: start.tagName.toLowerCase(), hasArticleAnchor: false, hidden: false, text: visibleText(start) }
  return collectArticleBlock(head, followingBlocks(start))
}

export function setupArticleAnchorLinks(article: HTMLElement, slug: string): void {
  for (const anchor of article.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR)) {
    if (!articleLabelFromAnchorId(anchor.id)) continue
    anchor.setAttribute("role", "button")
    anchor.tabIndex = 0
    anchor.title = TRIGGER_LABEL
    anchor.setAttribute("aria-label", TRIGGER_LABEL)
    anchor.setAttribute("aria-haspopup", "menu")
    anchor.setAttribute("aria-expanded", "false")
  }

  // ----- Menu -----

  let menu: HTMLElement | null = null
  let owner: HTMLElement | null = null
  let openScrollY = 0

  const items = (): HTMLButtonElement[] =>
    menu ? Array.from(menu.querySelectorAll<HTMLButtonElement>(".mgp-art-menu-item")) : []

  function place() {
    const node = menu
    const anchor = owner
    if (!node || !anchor) return
    // A âncora é um <span> vazio no começo da linha; o "⋮" fica ~1,15rem à esquerda dele
    const reference = {
      getBoundingClientRect: () => {
        const r = anchor.getBoundingClientRect()
        return new DOMRect(r.left - 19, r.top, 18, r.height || 20)
      },
    }
    const top = headerHeight() + 8
    void computePosition(reference, node, {
      strategy: "fixed",
      placement: "bottom-start",
      middleware: [offset(4), flip({ padding: { top, bottom: 8 } }), shift({ padding: { top, left: 8, right: 8, bottom: 8 } })],
    }).then(({ x, y }) => {
      if (menu !== node) return
      node.style.left = `${Math.round(x)}px`
      node.style.top = `${Math.round(y)}px`
      node.classList.add("is-ready")
    })
  }

  function closeMenu(returnFocus: boolean) {
    if (!menu) return
    const anchor = owner
    menu.remove()
    menu = null
    owner = null
    if (anchor) {
      anchor.setAttribute("aria-expanded", "false")
      anchor.removeAttribute("aria-controls")
      if (returnFocus) anchor.focus({ preventScroll: true })
    }
  }

  function menuItem(name: IconName, label: string, run: (at: { x: number; y: number }) => void): HTMLButtonElement {
    const item = button("mgp-art-menu-item", "", () => {
      const at = centerTop(item.getBoundingClientRect())
      run(at)
    })
    item.setAttribute("role", "menuitem")
    item.tabIndex = -1
    item.appendChild(icon(name))
    item.appendChild(el("span", "mgp-art-menu-label", label))
    return item
  }

  function openMenu(anchor: HTMLElement) {
    closeMenu(false)
    const id = anchor.id
    const articleLabel = articleLabelFromAnchorId(id) ?? undefined
    const node = el("div", "mgp-art-menu")
    node.id = MENU_ID
    node.setAttribute("role", "menu")
    node.setAttribute("aria-label", articleLabel ? `Ações do ${articleLabel}` : TRIGGER_LABEL)

    node.appendChild(
      menuItem("link", "Copiar link do artigo", (at) => {
        closeMenu(true)
        void copyText(articleAnchorUrl(id)).then((ok) => showTip(ok ? "Link do artigo copiado" : "Não foi possível copiar", at))
      }),
    )
    node.appendChild(
      menuItem("quote", "Citar artigo", (at) => {
        const quote = articleBlockText(anchor, article)
        closeMenu(true)
        if (!quote) return showTip("Não foi possível ler o artigo", at)
        const input = {
          quote,
          reference: currentNormTitle(slug),
          articleLabel,
          articleAnchor: id,
          url: `${window.location.origin}${window.location.pathname}`,
        }
        void copyRich(formatCitationHtml(input), formatCitationText(input)).then((ok) =>
          showTip(ok ? "Citação copiada" : "Não foi possível copiar", at),
        )
      }),
    )
    node.appendChild(
      menuItem("ai", "Perguntar à IA", (at) => {
        const quote = articleBlockText(anchor, article)
        closeMenu(false) // o foco vai para o campo do Assistente IA
        if (!quote) return showTip("Não foi possível ler o artigo", at)
        askAiAbout({
          quote: clampQuote(quote, MAX_QUOTE),
          normTitle: currentNormTitle(slug),
          slug,
          articleLabel,
          articleId: id,
        })
      }),
    )

    document.body.appendChild(node)
    menu = node
    owner = anchor
    openScrollY = window.scrollY
    anchor.setAttribute("aria-expanded", "true")
    anchor.setAttribute("aria-controls", MENU_ID)
    place()
    items()[0]?.focus({ preventScroll: true })
  }

  const anchorOf = (target: EventTarget | null): HTMLElement | null => {
    const found = target instanceof Element ? target.closest<HTMLElement>(ANCHOR_SELECTOR) : null
    return found && article.contains(found) && found.getAttribute("role") === "button" ? found : null
  }

  const toggle = (anchor: HTMLElement) => {
    if (owner === anchor) closeMenu(true)
    else openMenu(anchor)
  }

  const onClick = (e: MouseEvent) => {
    const anchor = anchorOf(e.target)
    if (!anchor) return
    e.preventDefault()
    toggle(anchor)
  }
  const onKey = (e: KeyboardEvent) => {
    const anchor = anchorOf(e.target)
    if (!anchor) return
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault()
      if (owner !== anchor) openMenu(anchor)
      else items()[0]?.focus({ preventScroll: true })
    }
  }

  // Teclado dentro do menu (Esc, setas, Home/End, Tab) e fechamento por clique fora/rolagem longa
  const onDocKey = (e: KeyboardEvent) => {
    if (!menu) return
    const list = items()
    const index = list.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation() // o Esc é do menu: não fecha painel nem chat por trás
      closeMenu(true)
    } else if (e.key === "Tab") {
      closeMenu(false)
    } else if (index >= 0 && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End")) {
      e.preventDefault()
      const next =
        e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length
      list[next]?.focus({ preventScroll: true })
    }
  }
  const onPointerDown = (e: PointerEvent) => {
    if (!menu) return
    const target = e.target instanceof Node ? e.target : null
    if (target && (menu.contains(target) || owner?.contains(target))) return
    closeMenu(false)
  }
  const onScroll = () => {
    if (!menu) return
    if (Math.abs(window.scrollY - openScrollY) > SCROLL_CLOSE_PX) closeMenu(false)
    else place()
  }
  const onResize = () => closeMenu(false)

  // ----- Destaque temporário ao chegar em #art-X -----

  let pulsed: HTMLElement | null = null
  let pulseTimer = 0
  const endPulse = () => {
    window.clearTimeout(pulseTimer)
    pulseTimer = 0
    pulsed?.classList.remove(ARRIVAL_CLASS)
    pulsed = null
  }
  const pulseArrival = () => {
    let id = ""
    try {
      id = decodeURIComponent(window.location.hash.slice(1))
    } catch {
      return
    }
    if (!HASH_RE.test(id)) return
    const anchor = document.getElementById(id)
    if (!anchor || !article.contains(anchor)) return
    const block = articleStart(anchor, article)
    if (!block) return
    endPulse()
    void block.offsetWidth // reinicia a animação se for o mesmo parágrafo
    block.classList.add(ARRIVAL_CLASS)
    pulsed = block
    pulseTimer = window.setTimeout(endPulse, reducedMotion() ? ARRIVAL_CALM_MS : ARRIVAL_MS)
  }

  article.addEventListener("click", onClick)
  article.addEventListener("keydown", onKey)
  document.addEventListener("keydown", onDocKey, true)
  document.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("scroll", onScroll, { passive: true })
  window.addEventListener("resize", onResize)
  window.addEventListener("hashchange", pulseArrival)
  pulseArrival()
  window.addCleanup(() => {
    article.removeEventListener("click", onClick)
    article.removeEventListener("keydown", onKey)
    document.removeEventListener("keydown", onDocKey, true)
    document.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("scroll", onScroll)
    window.removeEventListener("resize", onResize)
    window.removeEventListener("hashchange", pulseArrival)
    closeMenu(false)
    endPulse()
  })
}
