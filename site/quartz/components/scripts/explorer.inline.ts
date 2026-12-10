import { FileTrieNode } from "../../util/fileTrie"
import { FullSlug, resolveRelative, simplifySlug } from "../../util/path"
import { ContentDetails } from "../../plugins/emitters/contentIndex"
import { explorerLabel } from "./explorer-label"

type MaybeHTMLElement = HTMLElement | undefined

interface ParsedOptions {
  folderClickBehavior: "collapse" | "link"
  folderDefaultState: "collapsed" | "open"
  useSavedState: boolean
  sortFn: (a: FileTrieNode, b: FileTrieNode) => number
  filterFn: (node: FileTrieNode) => boolean
  mapFn: (node: FileTrieNode) => void
  order: "sort" | "filter" | "map"[]
}

type FolderState = {
  path: string
  collapsed: boolean
}

let currentExplorerState: Array<FolderState>
function toggleExplorer(this: HTMLElement) {
  const nearestExplorer = this.closest(".explorer") as HTMLElement
  if (!nearestExplorer) return
  const explorerCollapsed = nearestExplorer.classList.toggle("collapsed")
  nearestExplorer.setAttribute(
    "aria-expanded",
    nearestExplorer.getAttribute("aria-expanded") === "true" ? "false" : "true",
  )

  if (!explorerCollapsed) {
    // Stop <html> from being scrollable when mobile explorer is open
    document.documentElement.classList.add("mobile-no-scroll")
  } else {
    document.documentElement.classList.remove("mobile-no-scroll")
  }
}

/* ---------------------------------------------------------------------------
 * Montagem sob demanda: pasta fechada nasce sem os filhos no DOM (ul[data-lazy]); eles são
 * criados quando a pasta abre. O acervo tem ~3.300 itens e a árvore é refeita a cada navegação.
 * ------------------------------------------------------------------------- */
const MATERIALIZED_EVENT = "mprj:explorer-materialized"
const lazyFolders = new Map<string, FileTrieNode>()
let lazyContext: { currentSlug: FullSlug; opts: ParsedOptions } | null = null

function fillFolder(ul: HTMLElement, node: FileTrieNode, currentSlug: FullSlug, opts: ParsedOptions) {
  const fragment = document.createDocumentFragment()
  for (const child of node.children) {
    fragment.appendChild(
      child.isFolder ? createFolderNode(currentSlug, child, opts) : createFileNode(currentSlug, child),
    )
  }
  ul.appendChild(fragment)
}

/**
 * Cria os filhos de uma pasta ainda não montada. Aceita o <li> da pasta na árvore do menu ou numa
 * cópia dela (popover "Sumário do Acervo"): a pasta é achada pelo data-folderpath. Devolve true
 * quando montou algo. Avisa o Filtro Global para esmaecer os itens recém-criados.
 */
function materializeFolder(li: Element | null): boolean {
  if (!li || !lazyContext) return false
  const container = li.querySelector<HTMLElement>(":scope > .folder-container")
  const ul = li.querySelector<HTMLElement>(":scope > .folder-outer > ul")
  const path = container?.dataset.folderpath
  if (!ul || !path || ul.dataset.lazy !== "true") return false
  const node = lazyFolders.get(path)
  if (!node) return false
  delete ul.dataset.lazy
  fillFolder(ul, node, lazyContext.currentSlug, lazyContext.opts)
  document.dispatchEvent(new CustomEvent(MATERIALIZED_EVENT, { detail: { root: ul } }))
  return true
}
;(window as any).mprjExplorer = { materializeFolder }

function toggleFolder(evt: MouseEvent) {
  evt.stopPropagation()
  const target = evt.target instanceof Element ? evt.target : null
  // setinha (svg.folder-icon) ou botão da pasta → div.folder-container
  const folderContainer = target?.closest(".folder-container") as MaybeHTMLElement
  if (!folderContainer) return
  const childFolderContainer = folderContainer.nextElementSibling as MaybeHTMLElement
  if (!childFolderContainer) return

  // Abrindo pela primeira vez: cria os filhos antes de exibir
  if (!childFolderContainer.classList.contains("open")) materializeFolder(folderContainer.parentElement)

  childFolderContainer.classList.toggle("open")

  // Collapse folder container
  const isCollapsed = !childFolderContainer.classList.contains("open")
  setFolderState(childFolderContainer, isCollapsed)

  const currentFolderState = currentExplorerState.find(
    (item) => item.path === folderContainer.dataset.folderpath,
  )
  if (currentFolderState) {
    currentFolderState.collapsed = isCollapsed
  } else {
    currentExplorerState.push({
      path: folderContainer.dataset.folderpath as FullSlug,
      collapsed: isCollapsed,
    })
  }

  const stringifiedFileTree = JSON.stringify(currentExplorerState)
  localStorage.setItem("fileTree", stringifiedFileTree)
}

function createFileNode(currentSlug: FullSlug, node: FileTrieNode): HTMLLIElement {
  const template = document.getElementById("template-file") as HTMLTemplateElement
  const clone = template.content.cloneNode(true) as DocumentFragment
  const li = clone.querySelector("li") as HTMLLIElement
  const a = li.querySelector("a") as HTMLAnchorElement
  a.href = resolveRelative(currentSlug, node.slug)
  a.dataset.for = node.slug
  // Normas aparecem abreviadas ("Res. 2.814/2026"); o título completo fica no tooltip
  const { label, tooltip } = explorerLabel(node.slug, node.displayName)
  a.textContent = label
  if (tooltip) a.title = tooltip

  if (currentSlug === node.slug) {
    a.classList.add("active")
  }

  return li
}

function createFolderNode(
  currentSlug: FullSlug,
  node: FileTrieNode,
  opts: ParsedOptions,
): HTMLLIElement {
  const template = document.getElementById("template-folder") as HTMLTemplateElement
  const clone = template.content.cloneNode(true) as DocumentFragment
  const li = clone.querySelector("li") as HTMLLIElement
  const folderContainer = li.querySelector(".folder-container") as HTMLElement
  const titleContainer = folderContainer.querySelector("div") as HTMLElement
  const folderOuter = li.querySelector(".folder-outer") as HTMLElement
  const ul = folderOuter.querySelector("ul") as HTMLUListElement

  const folderPath = node.slug
  folderContainer.dataset.folderpath = folderPath

  if (currentSlug === folderPath) {
    folderContainer.classList.add("active")
  }

  if (opts.folderClickBehavior === "link") {
    // Replace button with link for link behavior
    const button = titleContainer.querySelector(".folder-button") as HTMLElement
    const a = document.createElement("a")
    a.href = resolveRelative(currentSlug, folderPath)
    a.dataset.for = folderPath
    a.className = "folder-title"
    a.textContent = node.displayName
    button.replaceWith(a)
  } else {
    const span = titleContainer.querySelector(".folder-title") as HTMLElement
    span.textContent = node.displayName
  }

  // if the saved state is collapsed or the default state is collapsed
  const isCollapsed =
    currentExplorerState.find((item) => item.path === folderPath)?.collapsed ??
    opts.folderDefaultState === "collapsed"

  // if this folder is a prefix of the current path we
  // want to open it anyways
  const simpleFolderPath = simplifySlug(folderPath)
  const folderIsPrefixOfCurrentSlug =
    simpleFolderPath === currentSlug.slice(0, simpleFolderPath.length)

  if (!isCollapsed || folderIsPrefixOfCurrentSlug) {
    folderOuter.classList.add("open")
    fillFolder(ul, node, currentSlug, opts)
  } else if (node.children.length > 0) {
    // Pasta fechada: os filhos só entram no DOM quando ela for aberta (materializeFolder)
    ul.dataset.lazy = "true"
    lazyFolders.set(folderPath, node)
  }

  return li
}

const TOP_FAB_CLASS = "mgp-explorer-top-fab"
const TOP_FAB_LABEL = "Voltar ao topo do acervo"
const TOP_FAB_THRESHOLD = 200
const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * Botão "Voltar ao topo" do menu do acervo. Quem rola é a lista (.explorer-ul); o listener fica em
 * captura no .explorer para valer também se a rolagem passar para .explorer-content.
 */
function setupTopFab(explorer: HTMLElement) {
  if (explorer.classList.contains("mgp-compact-tree")) return
  const scrollers = () =>
    [explorer.querySelector(".explorer-ul"), explorer.querySelector(".explorer-content")].filter(
      (n): n is HTMLElement => n instanceof HTMLElement,
    )

  let fab = explorer.querySelector<HTMLButtonElement>(`:scope > .${TOP_FAB_CLASS}`)
  if (!fab) {
    fab = document.createElement("button")
    fab.type = "button"
    fab.className = TOP_FAB_CLASS
    fab.title = TOP_FAB_LABEL
    fab.setAttribute("aria-label", TOP_FAB_LABEL)
    const svg = document.createElementNS(SVG_NS, "svg")
    svg.setAttribute("viewBox", "0 0 24 24")
    svg.setAttribute("width", "16")
    svg.setAttribute("height", "16")
    svg.setAttribute("fill", "none")
    svg.setAttribute("stroke", "currentColor")
    svg.setAttribute("stroke-width", "2")
    svg.setAttribute("stroke-linecap", "round")
    svg.setAttribute("stroke-linejoin", "round")
    svg.setAttribute("aria-hidden", "true")
    for (const d of ["M12 19V5", "M5 12l7-7 7 7"]) {
      const path = document.createElementNS(SVG_NS, "path")
      path.setAttribute("d", d)
      svg.appendChild(path)
    }
    fab.appendChild(svg)
    explorer.appendChild(fab)
  }
  const button = fab

  const sync = () => {
    const scrolled = scrollers().some((n) => n.scrollTop > TOP_FAB_THRESHOLD)
    button.classList.toggle("is-visible", scrolled)
    // Fora da tela, também sai da ordem do Tab
    button.tabIndex = scrolled ? 0 : -1
  }
  const onClick = () => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    for (const n of scrollers()) n.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" })
  }

  explorer.addEventListener("scroll", sync, { capture: true, passive: true })
  button.addEventListener("click", onClick)
  window.addCleanup(() => {
    explorer.removeEventListener("scroll", sync, { capture: true })
    button.removeEventListener("click", onClick)
  })
  sync()
}

async function setupExplorer(currentSlug: FullSlug) {
  const allExplorers = document.querySelectorAll("div.explorer") as NodeListOf<HTMLElement>

  for (const explorer of allExplorers) {
    const dataFns = JSON.parse(explorer.dataset.dataFns || "{}")
    const opts: ParsedOptions = {
      folderClickBehavior: (explorer.dataset.behavior || "collapse") as "collapse" | "link",
      folderDefaultState: (explorer.dataset.collapsed || "collapsed") as "collapsed" | "open",
      useSavedState: explorer.dataset.savestate === "true",
      order: dataFns.order || ["filter", "map", "sort"],
      sortFn: new Function("return " + (dataFns.sortFn || "undefined"))(),
      filterFn: new Function("return " + (dataFns.filterFn || "undefined"))(),
      mapFn: new Function("return " + (dataFns.mapFn || "undefined"))(),
    }

    // Get folder state from local storage
    const storageTree = localStorage.getItem("fileTree")
    const serializedExplorerState = storageTree && opts.useSavedState ? JSON.parse(storageTree) : []
    const oldIndex = new Map<string, boolean>(
      serializedExplorerState.map((entry: FolderState) => [entry.path, entry.collapsed]),
    )

    const data = await fetchData
    const entries = [...Object.entries(data)] as [FullSlug, ContentDetails][]
    const trie = FileTrieNode.fromEntries(entries)

    // Apply functions in order
    for (const fn of opts.order) {
      switch (fn) {
        case "filter":
          if (opts.filterFn) trie.filter(opts.filterFn)
          break
        case "map":
          if (opts.mapFn) trie.map(opts.mapFn)
          break
        case "sort":
          if (opts.sortFn) trie.sort(opts.sortFn)
          break
      }
    }

    // Get folder paths for state management
    const folderPaths = trie.getFolderPaths()
    currentExplorerState = folderPaths.map((path) => {
      const previousState = oldIndex.get(path)
      return {
        path,
        collapsed:
          previousState === undefined ? opts.folderDefaultState === "collapsed" : previousState,
      }
    })

    const explorerUl = explorer.querySelector(".explorer-ul")
    if (!explorerUl) continue
    lazyFolders.clear()
    lazyContext = { currentSlug, opts }

    // Create and insert new content
    const fragment = document.createDocumentFragment()
    for (const child of trie.children) {
      const node = child.isFolder
        ? createFolderNode(currentSlug, child, opts)
        : createFileNode(currentSlug, child)

      fragment.appendChild(node)
    }
    explorerUl.insertBefore(fragment, explorerUl.firstChild)

    // restore explorer scrollTop position if it exists
    const scrollTop = sessionStorage.getItem("explorerScrollTop")
    if (scrollTop) {
      explorerUl.scrollTop = parseInt(scrollTop)
    } else {
      // try to scroll to the active element if it exists
      const activeElement = explorerUl.querySelector(".active")
      if (activeElement) {
        activeElement.scrollIntoView({ behavior: "smooth" })
      }
    }

    // Set up event handlers
    const explorerButtons = explorer.getElementsByClassName(
      "explorer-toggle",
    ) as HTMLCollectionOf<HTMLElement>
    for (const button of explorerButtons) {
      button.addEventListener("click", toggleExplorer)
      window.addCleanup(() => button.removeEventListener("click", toggleExplorer))
    }

    // Cliques nas pastas: um único listener delegado, que também vale para as pastas criadas
    // depois (montagem sob demanda). A setinha sempre abre/recolhe; o título só no modo "collapse".
    const collapseOnTitle = opts.folderClickBehavior === "collapse"
    const onFolderClick = (evt: MouseEvent) => {
      const target = evt.target instanceof Element ? evt.target : null
      if (!target) return
      if (target.closest(".folder-icon") || (collapseOnTitle && target.closest(".folder-button"))) {
        toggleFolder(evt)
      }
    }
    explorer.addEventListener("click", onFolderClick)
    window.addCleanup(() => explorer.removeEventListener("click", onFolderClick))

    setupTopFab(explorer)
  }
}

document.addEventListener("prenav", async () => {
  // save explorer scrollTop position
  const explorer = document.querySelector(".explorer-ul")
  if (!explorer) return
  sessionStorage.setItem("explorerScrollTop", explorer.scrollTop.toString())
})

document.addEventListener("nav", async (e: CustomEventMap["nav"]) => {
  const currentSlug = e.detail.url
  await setupExplorer(currentSlug)

  // if mobile hamburger is visible, collapse by default
  for (const explorer of document.getElementsByClassName("explorer")) {
    const mobileExplorer = explorer.querySelector(".mobile-explorer")
    if (!mobileExplorer) return

    if (mobileExplorer.checkVisibility()) {
      explorer.classList.add("collapsed")
      explorer.setAttribute("aria-expanded", "false")

      // Allow <html> to be scrollable when mobile explorer is collapsed
      document.documentElement.classList.remove("mobile-no-scroll")
    }

    mobileExplorer.classList.remove("hide-until-loaded")
  }
})

window.addEventListener("resize", function () {
  // Desktop explorer opens by default, and it stays open when the window is resized
  // to mobile screen size. Applies `no-scroll` to <html> in this edge case.
  const explorer = document.querySelector(".explorer")
  if (explorer && !explorer.classList.contains("collapsed")) {
    document.documentElement.classList.add("mobile-no-scroll")
    return
  }
})

function setFolderState(folderElement: HTMLElement, collapsed: boolean) {
  return collapsed ? folderElement.classList.remove("open") : folderElement.classList.add("open")
}
