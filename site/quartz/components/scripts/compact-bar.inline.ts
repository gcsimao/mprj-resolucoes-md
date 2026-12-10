// Barra compacta do topo do conteúdo (FEAT-023): "Sumário do Acervo", "Pesquisar" e "Nesta seção".
// - A barra é HTML estático (CompactBar.tsx) e aparece por CSS conforme html.ai-compact-*.
// - Os dois popovers nascem no <body> ao abrir e são removidos ao fechar (nada sobrevive ao
//   micromorph como "fantasma"); todo listener sai por window.addCleanup a cada navegação.
// - "Sumário do Acervo" clona a árvore já montada do Explorer (página ativa, pastas abertas e o
//   esmaecimento do Filtro Global vêm junto). "Nesta seção" lê os links do sumário da página.
// - "Pesquisar" aciona o mesmo botão da busca global (Ctrl+K): um modal, um índice.
// - Texto sempre por textContent; a árvore é cópia do nosso próprio DOM.
// ATENÇÃO (GOTCHAS): ao editar ai-chat-resize.ts/compact-layout.ts/reading-dom.ts com o
// iniciar.bat ligado, regrave este arquivo para o servidor recompilar.
import { computePosition, offset, shift, size } from "@floating-ui/dom"
import { el, headerHeight } from "./reading-dom"

type Kind = "acervo" | "toc"

interface OpenPopover {
  kind: Kind
  node: HTMLElement
  trigger: HTMLButtonElement
  ready: boolean
  watcher: MutationObserver | null
}

// Camadas que ficam por cima dos popovers e tratam o próprio Esc
const UPPER_LAYERS =
  "#ai-settings-modal:not([hidden]), #mgp-filter-popover:not([hidden]), #mgp-auth-popover:not([hidden]), .search-container.active"
const LABELS: Record<Kind, string> = {
  acervo: "Sumário do Acervo Normativo",
  toc: "Sumário desta página",
}

const isVisible = (node: Element | null): boolean => !!node && node.getClientRects().length > 0

/** A cópia não pode disputar ids nem entrar nos mapas por data-for (sumário da página, filtro). */
function stripCopyMarks(root: Element) {
  for (const node of Array.from(root.querySelectorAll("[id], [data-for]"))) {
    node.removeAttribute("id")
    node.removeAttribute("data-for")
  }
}

/**
 * Pasta fechada chega sem os filhos (o Explorer monta sob demanda): ao abrir na cópia, a mesma
 * função construtora do Explorer cria os filhos aqui, sem gravar nada no localStorage. O Filtro
 * Global esmaece os itens novos no evento disparado pelo Explorer, antes de os data-for saírem.
 */
function materializeCopy(li: Element | null) {
  const api = (window as any).mprjExplorer as { materializeFolder?: (li: Element | null) => boolean } | undefined
  if (!li || !api?.materializeFolder?.(li)) return
  stripCopyMarks(li)
}

/** Árvore do Explorer já montada na barra lateral (existe no DOM mesmo com a barra recolhida). */
function buildTree(body: HTMLElement): boolean {
  body.replaceChildren()
  const source = document.querySelector<HTMLElement>(".sidebar.left .explorer-ul")
  const items = source ? Array.from(source.children).filter((li) => !li.classList.contains("overflow-end")) : []
  if (items.length === 0) {
    body.appendChild(
      el("p", "mgp-compact-empty", source ? "Carregando o sumário do acervo…" : "Sumário indisponível nesta página."),
    )
    return false
  }
  // Mesmas classes do Explorer: reaproveita o estilo da árvore (custom.scss §7) e o esmaecido do filtro
  const wrap = el("div", "explorer mgp-compact-tree")
  const content = el("div", "explorer-content")
  const ul = el("ul", "explorer-ul")
  for (const li of items) ul.appendChild(li.cloneNode(true))
  stripCopyMarks(ul)
  for (const end of Array.from(ul.querySelectorAll("li.overflow-end"))) end.remove()
  content.appendChild(ul)
  wrap.appendChild(content)
  body.appendChild(wrap)
  // O aviso do pé do menu some com a barra lateral recolhida: reaparece aqui
  const note = document.querySelector<HTMLElement>(".sidebar.left .mgp-sidebar-disclaimer")?.textContent?.trim()
  if (note) body.appendChild(el("p", "mgp-compact-note", note))
  return true
}

/** Seção atual: o último título que já passou do topo útil da janela (abaixo do cabeçalho fixo). */
function currentHeadingId(ids: string[]): string | null {
  const line = headerHeight() + 32
  let current: string | null = null
  for (const id of ids) {
    const heading = document.getElementById(id)
    if (!heading || heading.getClientRects().length === 0) continue
    if (heading.getBoundingClientRect().top <= line) current = id
    else break
  }
  return current ?? ids[0] ?? null
}

function buildToc(body: HTMLElement): boolean {
  body.replaceChildren()
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(".sidebar.right .toc .toc-content li > a"))
  const entries = links
    .map((a) => ({
      href: a.getAttribute("href") ?? "",
      text: (a.textContent ?? "").trim(),
      depth: /\bdepth-(\d)\b/.exec(a.parentElement?.className ?? "")?.[1] ?? "0",
    }))
    .filter((entry) => entry.href.startsWith("#") && entry.text !== "")
  if (entries.length === 0) {
    body.appendChild(el("p", "mgp-compact-empty", "Esta página não tem seções."))
    return false
  }
  const idOf = (href: string) => {
    try {
      return decodeURIComponent(href.slice(1))
    } catch {
      return href.slice(1)
    }
  }
  const active = currentHeadingId(entries.map((entry) => idOf(entry.href)))
  const list = el("ul", "mgp-compact-toc-list")
  for (const entry of entries) {
    const li = el("li", `mgp-compact-toc-item mgp-compact-depth-${entry.depth}`)
    const a = el("a", "mgp-compact-toc-link", entry.text)
    a.setAttribute("href", entry.href)
    if (idOf(entry.href) === active) a.setAttribute("aria-current", "location")
    li.appendChild(a)
    list.appendChild(li)
  }
  body.appendChild(list)
  return true
}

document.addEventListener("nav", () => {
  const bar = document.querySelector<HTMLElement>(".mgp-compact-bar")
  if (!bar) return
  const triggers: Record<Kind, HTMLButtonElement | null> = {
    acervo: bar.querySelector<HTMLButtonElement>(".mgp-compact-acervo"),
    toc: bar.querySelector<HTMLButtonElement>(".mgp-compact-toc"),
  }
  const searchTrigger = bar.querySelector<HTMLButtonElement>(".mgp-compact-search")

  let current: OpenPopover | null = null
  let frame = 0

  const listen = (
    source: Document | Window | Element | null,
    type: string,
    fn: (e: Event) => void,
    opts?: AddEventListenerOptions,
  ) => {
    if (!source) return
    const target = source as unknown as EventTarget
    target.addEventListener(type, fn, opts)
    window.addCleanup(() => target.removeEventListener(type, fn, opts))
  }

  /** Traz o item ativo para o meio da lista sem rolar a página (scrollIntoView rolaria). */
  function revealActive(node: HTMLElement) {
    const active = node.querySelector<HTMLElement>('a.active, .folder-container.active, a[aria-current="location"]')
    if (!active) return
    const delta = active.getBoundingClientRect().top - node.getBoundingClientRect().top
    node.scrollTop += delta - node.clientHeight / 2 + active.offsetHeight / 2
  }

  function position() {
    const state = current
    if (!state) return
    const top = headerHeight() + 8
    void computePosition(state.trigger, state.node, {
      strategy: "fixed",
      placement: state.kind === "acervo" ? "bottom-start" : "bottom-end",
      middleware: [
        offset(6),
        shift({ padding: { top, left: 8, right: 8, bottom: 8 } }),
        size({
          padding: { top, bottom: 12 },
          apply({ availableHeight }) {
            state.node.style.maxHeight = `${Math.max(140, Math.floor(availableHeight))}px`
          },
        }),
      ],
    }).then(({ x, y }) => {
      if (current !== state) return
      state.node.style.left = `${Math.round(x)}px`
      state.node.style.top = `${Math.round(y)}px`
      if (state.ready) return
      state.ready = true
      state.node.classList.add("is-ready")
      revealActive(state.node)
      // Só depois de visível o popover aceita foco (elemento com visibility: hidden não aceita)
      state.node.focus({ preventScroll: true })
    })
  }

  function close(returnFocus: boolean) {
    const state = current
    if (!state) return
    current = null
    state.watcher?.disconnect()
    state.node.remove()
    state.trigger.setAttribute("aria-expanded", "false")
    if (returnFocus && isVisible(state.trigger)) state.trigger.focus({ preventScroll: true })
  }

  function open(kind: Kind) {
    const trigger = triggers[kind]
    if (!trigger || !isVisible(trigger)) return
    close(false) // um aberto por vez
    const node = el("div", `mgp-compact-popover mgp-compact-popover--${kind}`)
    node.id = `mgp-compact-popover-${kind}`
    node.setAttribute("role", "dialog")
    node.setAttribute("aria-label", LABELS[kind])
    node.tabIndex = -1
    const state: OpenPopover = { kind, node, trigger, ready: false, watcher: null }

    if (kind === "toc") {
      buildToc(node)
    } else if (!buildTree(node)) {
      // Aberto antes de o Explorer terminar de montar a árvore: preenche assim que ela chegar
      const source = document.querySelector<HTMLElement>(".sidebar.left .explorer-ul")
      if (source) {
        state.watcher = new MutationObserver(() => {
          if (current !== state || !buildTree(node)) return
          state.watcher?.disconnect()
          state.watcher = null
          revealActive(node)
          position()
        })
        state.watcher.observe(source, { childList: true })
      }
    }

    node.addEventListener("click", (e) => {
      const target = e.target instanceof Element ? e.target : null
      if (!target) return
      // Link (norma, título de pasta ou seção) navega normalmente e fecha. O foco NÃO volta ao
      // gatilho: em "Nesta seção" isso rolaria a página de volta para a barra, lá no topo.
      if (target.closest("a[href]")) {
        close(false)
        return
      }
      // Setinha da pasta (ou pasta sem página própria): só abre/recolhe a subárvore, sem gravar
      const toggle = target.closest(".folder-icon, .folder-button")
      const outer = toggle?.closest("li")?.querySelector<HTMLElement>(":scope > .folder-outer")
      if (outer) {
        e.preventDefault()
        if (!outer.classList.contains("open")) materializeCopy(outer.closest("li"))
        outer.classList.toggle("open")
      }
    })
    // Teclado na árvore: → abre e ← recolhe a pasta do link em foco (a setinha não recebe foco)
    node.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return
      const link = e.target instanceof Element ? e.target.closest(".folder-container a, .folder-button") : null
      const outer = link?.closest("li")?.querySelector<HTMLElement>(":scope > .folder-outer")
      if (!outer) return
      e.preventDefault()
      if (e.key === "ArrowRight") materializeCopy(outer.closest("li"))
      outer.classList.toggle("open", e.key === "ArrowRight")
    })
    // Tab para fora do popover (não é modal): fecha sem puxar o foco de volta
    node.addEventListener("focusout", () => {
      window.setTimeout(() => {
        if (current !== state) return
        const active = document.activeElement
        if (!active || active === document.body || node.contains(active) || active === trigger) return
        close(false)
      }, 0)
    })

    document.body.appendChild(node)
    trigger.setAttribute("aria-expanded", "true")
    current = state
    position()
  }

  for (const kind of ["acervo", "toc"] as Kind[]) {
    listen(triggers[kind], "click", () => {
      if (current?.kind === kind) close(true)
      else open(kind)
    })
  }

  listen(searchTrigger, "click", () => {
    close(false)
    const original = document.querySelector<HTMLElement>(".sidebar.left .search .search-button")
    const container = document.querySelector<HTMLElement>(".sidebar.left .search .search-container")
    if (!original) return
    original.click()
    if (!container || !container.classList.contains("active")) return
    // O botão original está invisível neste modo: ao fechar a busca, o foco volta para este gatilho
    const watcher = new MutationObserver(() => {
      if (container.classList.contains("active")) return
      watcher.disconnect()
      // Neste instante o foco ainda pode estar no campo da busca que acabou de sumir
      const active = document.activeElement
      const lost = !active || active === document.body || active === original || container.contains(active)
      if (lost && isVisible(searchTrigger)) searchTrigger!.focus({ preventScroll: true })
    })
    watcher.observe(container, { attributes: true, attributeFilter: ["class"] })
    window.addCleanup(() => watcher.disconnect())
  })

  listen(
    document,
    "pointerdown",
    (e) => {
      const target = e.target as Node | null
      if (!current || !target) return
      if (current.node.contains(target) || current.trigger.contains(target)) return
      // Clique no outro gatilho: quem fecha este e abre o outro é o próprio clique
      close(false)
    },
    { capture: true },
  )

  listen(
    document,
    "keydown",
    (e) => {
      const event = e as KeyboardEvent
      if (event.key !== "Escape" || !current || event.defaultPrevented) return
      if (document.querySelector(UPPER_LAYERS)) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    },
    { capture: true },
  )

  /** Rolagem/redimensionamento: acompanha o gatilho; se ele sumiu (estágio mudou) ou passou para
   *  baixo do cabeçalho fixo, o popover fecha. */
  const relayout = (e?: Event) => {
    if (!current || frame) return
    if (e?.target instanceof Node && current.node.contains(e.target)) return // rolagem interna
    frame = requestAnimationFrame(() => {
      frame = 0
      if (!current) return
      if (!isVisible(current.trigger) || current.trigger.getBoundingClientRect().bottom < headerHeight()) {
        close(false)
        return
      }
      position()
    })
  }
  listen(window, "scroll", relayout, { passive: true, capture: true })
  listen(window, "resize", relayout)

  // Classes do <html> mudam o estágio da barra (colunas, norma oculta pelo filtro): confere o gatilho
  const stage = new MutationObserver(() => relayout())
  stage.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })

  window.addCleanup(() => {
    stage.disconnect()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    // Navegação SPA: fecha; o foco só volta ao gatilho se estava dentro do popover
    const inside = !!current && current.node.contains(document.activeElement)
    close(inside)
  })
})
