import FlexSearch, { DefaultDocumentSearchResults } from "flexsearch"
import { ContentDetails } from "../../plugins/emitters/contentIndex"
import { registerEscapeHandler, removeAllChildren } from "./util"
import { FullSlug, normalizeRelativeURLs, resolveRelative } from "../../util/path"
import {
  buildDiplomaIdentity,
  DiplomaIdentity,
  getHistoricalStatus,
  isReferenceSlug,
  matchDiploma,
  normalizeForMatch,
  parseSearchQuery,
  queryTargetsHistorical,
  rankCandidates,
  RankInput,
  stripAccents,
  subjectQuery,
} from "./search-ranking"
import { FILTER_CHANGE_EVENT, getAcervoFilter } from "./acervo-filter-engine"
import {
  buildNormIdentity,
  digitRunPattern,
  encodeSearchText,
  matchesNormReference,
  NormIdentity,
  normalizeSearchQuery,
  parseNormReference,
  stripThousandsDots,
} from "./search-normalize"
import { applySearchJump, clearSearchJump, saveSearchJump } from "./search-jump-apply"
import { opensAtTop, previewHighlightTerms } from "./search-jump"
import { createSearchTelemetry, isSearchTelemetryEnabled, sendTelemetry } from "./telemetry"

interface Item {
  id: number
  slug: FullSlug
  title: string
  content: string
  tags: string[]
  [key: string]: any
}

// Can be expanded with things like "term" in the future
type SearchType = "basic" | "tags"
let searchType: SearchType = "basic"
let currentSearchTerm: string = ""
// Revogadas/exauridas ficam fora da busca por padrão; vale para a sessão da aba (sobrevive à navegação SPA).
let includeHistorical = false
// FEAT-014: recorte do Filtro Global do Acervo, capturado no início de cada busca.
let filterScopeOn = false
let statusByFilter = false
const HISTORICAL_LABEL: Record<string, string> = { revogada: "Revogada", exaurida: "Exaurida" }
const escapeRegex = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Builds a case- and accent-insensitive RegExp for a literal string
function buildAccentInsensitiveRegex(term: string): RegExp {
  const accentMap: Record<string, string> = {
    a: "[aàáâãäå]",
    e: "[eèéêë]",
    i: "[iìíîï]",
    o: "[oòóôõö]",
    u: "[uùúûü]",
    c: "[cç]",
    n: "[nñ]",
  }
  // Números entram sem ponto de milhar e casam com as duas grafias: "2227" acende "2.227"
  const clean = stripThousandsDots(stripAccents(term).toLowerCase().trim())
  let pattern = ""
  let digits = ""
  const flushDigits = () => {
    if (digits) pattern += digitRunPattern(digits)
    digits = ""
  }
  for (const ch of clean) {
    if (/\d/.test(ch)) {
      digits += ch
      continue
    }
    flushDigits()
    if (/\s/.test(ch)) {
      pattern += "\\s+"
    } else if (accentMap[ch]) {
      pattern += accentMap[ch]
    } else {
      pattern += escapeRegex(ch)
    }
  }
  flushDigits()
  return new RegExp(pattern, "gi")
}

// Mesmo codificador no índice e na consulta (sem acento, sem ponto de milhar, com pedaços de
// tokens pontuados); o texto original segue intacto em `data` para exibição.
const encoder = encodeSearchText

let index = new FlexSearch.Document<Item>({
  encode: encoder,
  document: {
    id: "id",
    tag: "tags",
    index: [
      {
        field: "title",
        tokenize: "forward",
      },
      {
        field: "content",
        tokenize: "forward",
      },
      {
        field: "tags",
        tokenize: "forward",
      },
    ],
  },
})

const p = new DOMParser()
const fetchContentCache: Map<FullSlug, Element[]> = new Map()
const contextWindowWords = 30
const numSearchResults = 50
const candidatePoolLimit = 300
// Com o filtro global ativo, o pool cresce para o recorte não esvaziar os 50 primeiros.
const poolLimit = () => (filterScopeOn ? 10000 : candidatePoolLimit)
const numTagResults = 5

function isExcludedSearchSlug(rawSlug: string): boolean {
  const s = (rawSlug || "").replace(/^\//, "").replace(/\/$/, "")
  const low = s.toLowerCase()
  return (
    s === "" ||
    low === "index" ||
    low === "indice" ||
    low === "404" ||
    low.endsWith("/index") ||
    low.endsWith("/indice") ||
    low === "areas" ||
    low.startsWith("areas/") ||
    low === "tags" ||
    low.startsWith("tags/") ||
    low === "resolucoes" ||
    low === "conjuntas" ||
    low === "cnmp" ||
    low === "referencia-base" ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}(?:\/index)?$/.test(s) ||
    /^anos(?:\/\d{4})?(?:\/index)?$/.test(low)
  )
}

const tokenizeTerm = (term: string) => {
  const parsed = parseSearchQuery(term)
  if (parsed.hasQuotes) {
    // When exact phrases are quoted, highlight the full phrases (plus any extra free words),
    // instead of splitting the phrase into common stop-words like "de".
    const terms = [...parsed.phrases, ...parsed.freeTerms]
    return terms.sort((a, b) => b.length - a.length)
  }

  const tokens = parsed.cleanQuery.split(/\s+/).filter((t) => t.trim() !== "")
  const tokenLen = tokens.length
  if (tokenLen > 1) {
    for (let i = 1; i < tokenLen; i++) {
      tokens.push(tokens.slice(0, i + 1).join(" "))
    }
  }

  return tokens.sort((a, b) => b.length - a.length) // always highlight longest terms first
}

function highlight(searchTerm: string, text: string, trim?: boolean) {
  const parsed = parseSearchQuery(searchTerm)
  const tokenizedTerms = tokenizeTerm(searchTerm)
  if (tokenizedTerms.length === 0) return text

  let snippet = text
  let prefixEllipsis = false
  let suffixEllipsis = false

  if (trim) {
    // Locate first exact phrase (if any) or best word-window match
    const normText = normalizeForMatch(text)
    if (parsed.hasQuotes) {
      const firstPhrase = normalizeForMatch(parsed.phrases[0])
      const matchPos = normText.indexOf(firstPhrase)
      if (matchPos !== -1) {
        const beforeWords = text.slice(0, matchPos).split(/\s+/).filter(Boolean)
        const startWord = Math.max(beforeWords.length - Math.floor(contextWindowWords / 2), 0)
        const allWords = text.split(/\s+/).filter(Boolean)
        const endWord = Math.min(startWord + 2 * contextWindowWords, allWords.length)
        prefixEllipsis = startWord > 0
        suffixEllipsis = endWord < allWords.length
        snippet = allWords.slice(startWord, endWord).join(" ")
      }
    } else {
      const tokenizedText = text.split(/\s+/).filter((t) => t !== "")
      const normTerms = tokenizedTerms.map((t) => normalizeForMatch(t))
      const includesCheck = (tok: string) => {
        const nt = normalizeForMatch(tok)
        return normTerms.some((term) => nt.startsWith(term) || nt.includes(term))
      }
      const occurrencesIndices = tokenizedText.map(includesCheck)

      let bestSum = 0
      let bestIndex = 0
      for (let i = 0; i < Math.max(tokenizedText.length - contextWindowWords, 0); i++) {
        const window = occurrencesIndices.slice(i, i + contextWindowWords)
        const windowSum = window.reduce((total, cur) => total + (cur ? 1 : 0), 0)
        if (windowSum >= bestSum) {
          bestSum = windowSum
          bestIndex = i
        }
      }

      const startIndex = Math.max(bestIndex - contextWindowWords, 0)
      const endIndex = Math.min(startIndex + 2 * contextWindowWords, tokenizedText.length)
      prefixEllipsis = startIndex > 0
      suffixEllipsis = endIndex < tokenizedText.length
      snippet = tokenizedText.slice(startIndex, endIndex).join(" ")
    }
  }

  // Highlight full phrases and terms in a single pass (accent-insensitive, safe HTML)
  const escapedSnippet = snippet
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

  // Build combined regex ordered longest-first so phrases match before sub-words
  const combinedSource = tokenizedTerms
    .map((t) => buildAccentInsensitiveRegex(t).source)
    .filter(Boolean)
    .join("|")

  const highlighted = combinedSource
    ? escapedSnippet.replace(new RegExp(combinedSource, "gi"), `<span class="highlight">$&</span>`)
    : escapedSnippet

  return `${prefixEllipsis ? "..." : ""}${highlighted}${suffixEllipsis ? "..." : ""}`
}

function highlightHTML(searchTerm: string, el: HTMLElement) {
  const p = new DOMParser()
  // Sem conectivos soltos: "mandado de seguranca" acendia 13 mil "de" na CF/88 (BUG-010)
  const tokenizedTerms = previewHighlightTerms(tokenizeTerm(searchTerm))
  const html = p.parseFromString(el.innerHTML, "text/html")
  if (tokenizedTerms.length === 0) return html.body

  const createHighlightSpan = (text: string) => {
    const span = document.createElement("span")
    span.className = "highlight"
    span.textContent = text
    return span
  }

  const highlightTextNodes = (node: Node, regex: RegExp) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const nodeText = node.nodeValue ?? ""
      regex.lastIndex = 0
      const matches = [...nodeText.matchAll(regex)]
      if (matches.length === 0) return
      const spanContainer = document.createElement("span")
      let lastIndex = 0
      for (const m of matches) {
        const matchIndex = m.index ?? 0
        const matchText = m[0]
        if (!matchText) continue
        if (matchIndex > lastIndex) {
          spanContainer.appendChild(document.createTextNode(nodeText.slice(lastIndex, matchIndex)))
        }
        spanContainer.appendChild(createHighlightSpan(matchText))
        lastIndex = matchIndex + matchText.length
      }
      if (lastIndex < nodeText.length) {
        spanContainer.appendChild(document.createTextNode(nodeText.slice(lastIndex)))
      }
      node.parentNode?.replaceChild(spanContainer, node)
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as HTMLElement).classList.contains("highlight")) return
      Array.from(node.childNodes).forEach((child) => highlightTextNodes(child, regex))
    }
  }

  for (const term of tokenizedTerms) {
    const regex = buildAccentInsensitiveRegex(term)
    highlightTextNodes(html.body, regex)
  }

  return html.body
}

async function setupSearch(searchElement: Element, currentSlug: FullSlug, data: ContentIndex) {
  const container = searchElement.querySelector(".search-container") as HTMLElement
  if (!container) return

  const sidebar = container.closest(".sidebar") as HTMLElement | null

  // Portal (FEAT-023): dentro da barra lateral a modal fica presa na camada dela e aparece POR
  // BAIXO do Meu Acervo e do Assistente IA. Aberta, ela vai para o <body> dentro de um invólucro
  // ".search" (os estilos são ".search > .search-container"); fechada, volta para o lugar, para o
  // micromorph reencontrá-la na barra lateral a cada navegação.
  const portal = document.createElement("div")
  portal.className = "search mgp-search-portal"
  const toPortal = () => {
    if (container.parentElement === portal) return
    document.body.appendChild(portal)
    portal.appendChild(container)
  }
  const fromPortal = () => {
    if (container.parentElement === portal) searchElement.appendChild(container)
    portal.remove()
  }
  window.addCleanup(fromPortal)

  const searchButton = searchElement.querySelector(".search-button") as HTMLButtonElement
  if (!searchButton) return

  const searchBar = searchElement.querySelector(".search-bar") as HTMLInputElement
  if (!searchBar) return

  const searchLayout = searchElement.querySelector(".search-layout") as HTMLElement
  if (!searchLayout) return

  const historicalToggle = searchElement.querySelector(
    ".search-include-historical",
  ) as HTMLInputElement | null
  if (historicalToggle) historicalToggle.checked = includeHistorical

  // ---------- FEAT-014: Filtro Global do Acervo ----------
  const filterBanner = searchElement.querySelector<HTMLElement>(".mgp-search-filter-banner")
  const filterBannerText = filterBanner?.querySelector<HTMLElement>(".mgp-search-filter-text") ?? null
  const HISTORICAL_TITLE = historicalToggle?.closest("label")?.getAttribute("title") ?? ""

  async function captureFilterScope() {
    const f = getAcervoFilter()
    if (f.isActive() && !f.isLoaded()) {
      try {
        await f.ready()
      } catch {
        // Índice indisponível: a busca segue sem recorte (o popover do filtro mostra o erro).
      }
    }
    filterScopeOn = f.isActive() && f.isLoaded()
    statusByFilter = filterScopeOn && f.hasStatusFilter()
  }

  function syncFilterUi() {
    const f = getAcervoFilter()
    const on = f.isActive()
    if (filterBanner) filterBanner.hidden = !on
    if (filterBannerText) filterBannerText.textContent = on ? `Filtro do acervo ativo: ${f.chipsText()}` : ""
    if (historicalToggle) {
      const controlled = on && f.hasStatusFilter()
      const label = historicalToggle.closest("label")
      historicalToggle.disabled = controlled
      historicalToggle.checked = controlled ? true : includeHistorical
      label?.classList.toggle("is-disabled", controlled)
      label?.setAttribute("title", controlled ? "Controlado pelo filtro do acervo" : HISTORICAL_TITLE)
    }
  }
  syncFilterUi()

  const onBannerClick = (ev: Event) => {
    if ((ev.target as HTMLElement).closest(".mgp-search-filter-clear")) {
      getAcervoFilter().clear()
      searchBar.focus()
    }
  }
  filterBanner?.addEventListener("click", onBannerClick)
  window.addCleanup(() => filterBanner?.removeEventListener("click", onBannerClick))

  const idDataMap = Object.keys(data) as FullSlug[]
  const referenceIdentities = getReferenceIdentities(idDataMap, data)
  const normIdentities = getNormIdentities(idDataMap, data)
  const appendLayout = (el: HTMLElement) => {
    searchLayout.appendChild(el)
  }

  const enablePreview = searchLayout.dataset.preview === "true"
  let preview: HTMLDivElement | undefined = undefined
  let previewInner: HTMLDivElement | undefined = undefined
  // Norma mostrada na prévia agora (o salto até o trecho só usa a prévia se for a da norma clicada)
  let previewSlug: FullSlug | null = null
  // A pessoa rolou/tocou a prévia atual: o salto vale mesmo numa busca pelo próprio diploma
  let previewTouched = false
  // Prévia mais recente pedida: resultado que chega atrasado (outra prévia, modal fechada) é descartado
  let previewGen = 0
  // Busca básica atual: diplomas reconhecidos com força e normas pedidas pelo número (BUG-010)
  let lastDiplomaMatches = new Map<number, 0 | 1 | 2>()
  let lastNormMatches = new Set<number>()
  let lastRawQuery = ""
  const idBySlug = new Map<string, number>()
  idDataMap.forEach((slug, id) => idBySlug.set(slug, id))
  /**
   * Termo que a prévia destaca e o salto procura nesta norma: na de um diploma da referencia-base,
   * só o assunto ("cf mandado de seguranca" → "mandado de seguranca"), não o nome dele (BUG-010).
   */
  const jumpQueryFor = (slug: string): string => {
    const id = idBySlug.get(slug)
    const identity = id === undefined ? undefined : referenceIdentities.get(id)
    if (!identity || searchType !== "basic") return currentSearchTerm
    const subject = subjectQuery(identity, lastRawQuery)
    return subject ? normalizeSearchQuery(subject) : currentSearchTerm
  }
  /** Busca só pelo próprio diploma e prévia intocada: a norma abre no topo, sem salto. */
  const jumpOpensAtTop = (slug: string): boolean => {
    const id = idBySlug.get(slug)
    if (id === undefined) return false
    return opensAtTop({
      diplomaMatch: lastDiplomaMatches.get(id),
      normMatch: lastNormMatches.has(id),
      previewTouched: previewTouched && previewSlug === slug,
    })
  }
  const results = document.createElement("div")
  results.className = "results-container"
  appendLayout(results)

  if (enablePreview) {
    preview = document.createElement("div")
    preview.className = "preview-container"
    appendLayout(preview)
  }

  let searchTrackTimer: number | undefined = undefined
  let lastTrackedQuery = ""

  // FEAT-007: contagem anônima dos termos (só termo sanitizado + zeroResults; opt-out em Conta e Dados)
  const searchTelemetry = createSearchTelemetry({
    send: sendTelemetry,
    isEnabled: isSearchTelemetryEnabled,
  })

  // Digitação no Ctrl+K em 2 estágios: a busca espera 180 ms parado e a prévia mais 150 ms
  // (80 ms ao andar pelos cards com setas/mouse). searchGen descarta busca assíncrona velha.
  const SEARCH_DEBOUNCE_MS = 180
  const PREVIEW_AFTER_SEARCH_MS = 150
  const PREVIEW_ON_NAV_MS = 80
  let searchTimer: number | undefined
  let previewTimer: number | undefined
  let searchGen = 0
  let lastSearch: Promise<void> = Promise.resolve()
  const cancelPreviewTimer = () => {
    if (previewTimer !== undefined) window.clearTimeout(previewTimer)
    previewTimer = undefined
  }
  const cancelSearchTimers = () => {
    if (searchTimer !== undefined) window.clearTimeout(searchTimer)
    searchTimer = undefined
    cancelPreviewTimer()
  }
  /** Busca já (campo vazio, revogadas, filtro do acervo, Enter): sem esperar o debounce. */
  const searchNow = (value: string): Promise<void> => {
    cancelSearchTimers()
    lastSearch = runSearch(value)
    return lastSearch
  }
  const schedulePreview = (el: HTMLElement | null, ms: number) => {
    cancelPreviewTimer()
    previewTimer = window.setTimeout(() => {
      previewTimer = undefined
      void displayPreview(el)
    }, ms)
  }
  window.addCleanup(() => {
    cancelSearchTimers()
    searchGen++
    searchTelemetry.reset()
  })

  function scheduleSearchTrack(rawTerm: string, resultCount: number) {
    if (searchTrackTimer !== undefined) {
      window.clearTimeout(searchTrackTimer)
      searchTrackTimer = undefined
    }
    const clean = (rawTerm || "").trim()
    if (clean.length < 3) return
    const normKey = normalizeForMatch(clean) + "|" + resultCount
    searchTrackTimer = window.setTimeout(() => {
      if (normKey === lastTrackedQuery) return
      lastTrackedQuery = normKey
      const track = (window as any).manualTrack
      if (typeof track !== "function") return
      const parsed = parseSearchQuery(clean)
      const props = {
        termo: clean.slice(0, 100),
        resultados: resultCount,
        busca_exata: parsed.hasQuotes,
        pagina: currentSlug,
      }
      track("busca_termo", props)
      if (resultCount === 0) {
        track("busca_sem_resultado", props)
      }
    }, 900)
  }

  function hideSearch() {
    if (searchTrackTimer !== undefined) {
      window.clearTimeout(searchTrackTimer)
      searchTrackTimer = undefined
    }
    cancelSearchTimers()
    searchGen++ // busca ainda a caminho não repinta a modal fechada
    // Fechar é um fim de busca: envia o termo pendente (1 vez só; Enter/clique antes não duplica)
    if (container.classList.contains("active")) searchTelemetry.flush()
    searchTelemetry.reset()
    container.classList.remove("active")
    fromPortal()
    searchBar.value = "" // clear the input when we dismiss the search
    if (sidebar) sidebar.style.zIndex = ""
    removeAllChildren(results)
    if (preview) {
      removeAllChildren(preview)
    }
    previewSlug = null
    previewTouched = false
    previewGen++ // prévia ainda a caminho não entra na modal fechada
    searchLayout.classList.remove("display-results")
    searchType = "basic" // reset search type after closing
    searchButton.focus()
  }

  function showSearch(searchTypeNew: SearchType) {
    searchType = searchTypeNew
    cancelSearchTimers()
    searchTelemetry.reset()
    if (sidebar) sidebar.style.zIndex = "1"
    syncFilterUi()
    toPortal()
    container.classList.add("active")
    searchBar.focus()
  }

  let currentHover: HTMLInputElement | null = null
  function setActiveResult(el: HTMLInputElement | null) {
    results.querySelectorAll(".result-card.focus").forEach((card) => {
      if (card !== el) card.classList.remove("focus")
    })
    if (el && !el.classList.contains("no-match")) {
      el.classList.add("focus")
      currentHover = el
    } else {
      currentHover = null
    }
  }

  async function shortcutHandler(e: HTMLElementEventMap["keydown"]) {
    if (e.key === "k" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault()
      const searchBarOpen = container.classList.contains("active")
      searchBarOpen ? hideSearch() : showSearch("basic")
      return
    } else if (e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      // Hotkey to open tag search
      e.preventDefault()
      const searchBarOpen = container.classList.contains("active")
      searchBarOpen ? hideSearch() : showSearch("tags")

      // add "#" prefix for tag search
      searchBar.value = "#"
      return
    }

    // If search is active, then we will render the first result and display accordingly
    if (!container.classList.contains("active")) return
    if (e.key === "Enter" && !e.isComposing) {
      // Digitou e deu Enter antes dos 180 ms: busca já o texto atual; busca em andamento: espera
      if (searchTimer !== undefined) await searchNow(searchBar.value)
      else await lastSearch
      cancelPreviewTimer()
      searchTelemetry.flush() // fim da busca: envia o termo (também quando não há resultado)
      // Navigate to focused or currently highlighted result, otherwise first result
      const candidate = results.contains(document.activeElement)
        ? (document.activeElement as HTMLInputElement)
        : (currentHover ?? (results.querySelector(".result-card") as HTMLInputElement | null))
      if (!candidate || candidate.classList.contains("no-match")) return
      // Prévia já desta norma: não refaz, para valer o ponto até onde o usuário rolou. Busca só
      // pelo próprio diploma: abre no topo, então nem espera a prévia (BUG-010)
      if (previewSlug !== candidate.id && !jumpOpensAtTop(candidate.id)) await displayPreview(candidate)
      candidate.click()
    } else if (e.key === "ArrowUp" || (e.shiftKey && e.key === "Tab")) {
      e.preventDefault()
      const currentResult = currentHover
        ? currentHover
        : (document.activeElement as HTMLInputElement | null)
      const prevResult = currentResult?.previousElementSibling as HTMLInputElement | null
      if (prevResult && prevResult.classList.contains("result-card")) {
        setActiveResult(prevResult)
        prevResult.focus()
        schedulePreview(prevResult, PREVIEW_ON_NAV_MS)
      }
    } else if (e.key === "ArrowDown" || e.key === "Tab") {
      e.preventDefault()
      if (document.activeElement === searchBar || currentHover !== null) {
        const nextResult = currentHover
          ? (currentHover.nextElementSibling as HTMLInputElement | null)
          : (results.querySelector(".result-card") as HTMLInputElement | null)
        if (nextResult && !nextResult.classList.contains("no-match")) {
          setActiveResult(nextResult)
          nextResult.focus()
          schedulePreview(nextResult, PREVIEW_ON_NAV_MS)
        }
      }
    }
  }

  const formatForDisplay = (term: string, id: number) => {
    const slug = idDataMap[id]
    return {
      id,
      slug,
      title: searchType === "tags" ? data[slug].title : highlight(term, data[slug].title ?? ""),
      content: highlight(term, data[slug].content ?? "", true),
      tags: highlightTags(term.substring(1), data[slug].tags),
      status: getHistoricalStatus(data[slug].tags),
    }
  }

  function highlightTags(term: string, tags: string[]) {
    if (!tags || searchType !== "tags") {
      return []
    }

    return tags
      .map((tag) => {
        if (tag.toLowerCase().includes(term.toLowerCase())) {
          return `<li><p class="match-tag">#${tag}</p></li>`
        } else {
          return `<li><p>#${tag}</p></li>`
        }
      })
      .slice(0, numTagResults)
  }

  function resolveUrl(slug: FullSlug): URL {
    return new URL(resolveRelative(currentSlug, slug), location.toString())
  }

  const resultToHTML = ({ slug, title, content, tags, status }: Item, index: number) => {
    const htmlTags = tags.length > 0 ? `<ul class="tags">${tags.join("")}</ul>` : ``
    const itemTile = document.createElement("a")
    itemTile.classList.add("result-card")
    itemTile.id = slug
    itemTile.href = resolveUrl(slug).toString()
    // status vem de uma lista fechada (revogada/exaurida), nunca de texto livre
    const statusBadge =
      status && HISTORICAL_LABEL[status]
        ? `<span class="res-status-badge res-status-${status} mgp-search-status">${HISTORICAL_LABEL[status]}</span>`
        : ``
    itemTile.innerHTML = `
      ${statusBadge}
      <h3 class="card-title">${title}</h3>
      ${htmlTags}
      <p class="card-description">${content}</p>
    `

    const handler = (event: MouseEvent) => {
      const track = (window as any).manualTrack
      const term = (currentSearchTerm || "").trim()
      if (typeof track === "function" && term.length >= 2) {
        if (searchTrackTimer !== undefined) {
          window.clearTimeout(searchTrackTimer)
          searchTrackTimer = undefined
        }
        track("busca_clique_resultado", {
          termo: term.slice(0, 100),
          destino: slug,
          posicao: index + 1,
          pagina: currentSlug,
        })
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      // Guarda o trecho em destaque na prévia para a página abrir direto nele (search-jump)
      if (searchType === "basic") {
        if (jumpOpensAtTop(slug)) clearSearchJump()
        else saveSearchJump({ slug, query: jumpQueryFor(slug), preview: previewSlug === slug ? preview : null })
      }
      searchTelemetry.flush()
      hideSearch()
    }

    async function onMouseEnter(ev: MouseEvent) {
      const target = ev.currentTarget as HTMLInputElement | null
      if (!target) return
      if (results.contains(document.activeElement) && document.activeElement !== target) {
        ;(document.activeElement as HTMLElement).blur()
      }
      setActiveResult(target)
      schedulePreview(target, PREVIEW_ON_NAV_MS)
    }

    itemTile.addEventListener("mouseenter", onMouseEnter)
    window.addCleanup(() => itemTile.removeEventListener("mouseenter", onMouseEnter))
    itemTile.addEventListener("click", handler)
    window.addCleanup(() => itemTile.removeEventListener("click", handler))

    return itemTile
  }

  async function displayResults(finalResults: Item[], totalMatches?: number, hiddenHistorical = 0) {
    removeAllChildren(results)
    const total = totalMatches ?? finalResults.length
    if (finalResults.length === 0 && filterScopeOn) {
      // Texto do recorte vem de dados do acervo: entra por textContent.
      const card = document.createElement("a")
      card.className = "result-card no-match"
      const h3 = document.createElement("h3")
      h3.textContent = "Nenhum resultado no filtro do acervo ativo."
      const hint = document.createElement("p")
      hint.className = "mgp-search-empty-hint"
      hint.textContent = `Recorte atual: ${getAcervoFilter().chipsText()}. Ajuste ou limpe o filtro do acervo para pesquisar fora dele.`
      card.append(h3, hint)
      results.appendChild(card)
    } else if (finalResults.length === 0) {
      results.innerHTML =
        hiddenHistorical > 0
          ? `<a class="result-card no-match">
          <h3>Nenhum resultado vigente encontrado.</h3>
          <p class="mgp-search-empty-hint">Marque «Incluir revogadas/exauridas» para pesquisar no histórico (${hiddenHistorical} ${hiddenHistorical === 1 ? "norma encontrada" : "normas encontradas"}).</p>
      </a>`
          : `<a class="result-card no-match">
          <h3>Nenhum resultado encontrado.</h3>
          <p>Tente outro termo ou remova as aspas.</p>
      </a>`
    } else {
      const counterEl = document.createElement("div")
      counterEl.className = "search-results-count"
      counterEl.setAttribute("role", "status")
      counterEl.setAttribute("aria-live", "polite")
      let counterText: string
      if (total > finalResults.length) {
        counterText = `Exibindo ${finalResults.length} de ${total} resultados`
      } else {
        counterText = total === 1 ? "1 resultado" : `${total} resultados`
      }
      if (hiddenHistorical > 0) {
        counterText += ` · ${hiddenHistorical} ${hiddenHistorical === 1 ? "revogada/exaurida oculta" : "revogadas/exauridas ocultas"}`
      }
      counterEl.textContent = counterText
      results.appendChild(counterEl)
      results.append(...finalResults.map((item, idx) => resultToHTML(item, idx)))
    }

    scheduleSearchTrack(currentSearchTerm, total)
    searchTelemetry.record(currentSearchTerm, total === 0) // envia só no fim da busca

    if (finalResults.length === 0 && preview) {
      // no results, clear previous preview
      cancelPreviewTimer()
      previewGen++
      setActiveResult(null)
      removeAllChildren(preview)
      previewSlug = null
    } else if (finalResults.length > 0) {
      // focus on first result, then also dispatch preview immediately
      const firstCard = results.querySelector(".result-card") as HTMLInputElement | null
      setActiveResult(firstCard)
      schedulePreview(firstCard, PREVIEW_AFTER_SEARCH_MS) // a lista aparece antes da prévia
    }
  }

  async function fetchContent(slug: FullSlug): Promise<Element[]> {
    if (fetchContentCache.has(slug)) {
      return fetchContentCache.get(slug) as Element[]
    }

    const targetUrl = resolveUrl(slug).toString()
    const contents = await fetch(targetUrl)
      .then((res) => res.text())
      .then((contents) => {
        if (contents === undefined) {
          throw new Error(`Could not fetch ${targetUrl}`)
        }
        const html = p.parseFromString(contents ?? "", "text/html")
        normalizeRelativeURLs(html, targetUrl)
        return [...html.getElementsByClassName("popover-hint")]
      })

    fetchContentCache.set(slug, contents)
    return contents
  }

  async function displayPreview(el: HTMLElement | null) {
    if (!searchLayout || !enablePreview || !el || !preview) return
    const gen = ++previewGen
    // Prévia oculta pelo CSS (celular): montar a norma inteira seria trabalho jogado fora (BUG-010)
    if (window.getComputedStyle(preview).display === "none") {
      if (previewSlug !== null) removeAllChildren(preview)
      previewSlug = null
      previewTouched = false
      return
    }
    const slug = el.id as FullSlug
    const contents = await fetchContent(slug)
    // Outra prévia foi pedida (ou a modal fechou) enquanto esta carregava: descarta
    if (gen !== previewGen || !container.classList.contains("active")) return
    const term = jumpQueryFor(slug)
    const innerDiv = contents.flatMap((el) => [...highlightHTML(term, el as HTMLElement).children])
    previewInner = document.createElement("div")
    previewInner.classList.add("preview-inner")
    previewInner.append(...innerDiv)
    preview.replaceChildren(previewInner)
    previewSlug = slug
    previewTouched = false

    // scroll to longest
    const highlights = [...preview.getElementsByClassName("highlight")].sort(
      (a, b) => b.innerHTML.length - a.innerHTML.length,
    )
    highlights[0]?.scrollIntoView({ block: "start" })
  }

  // Clique na prévia: abre a norma direto no trecho clicado (ou no destaque mais próximo dele).
  // Links de dentro da prévia e seleção de texto seguem com o comportamento normal.
  if (preview) {
    const previewEl = preview
    const onPreviewClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0) return
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return
      const target = ev.target instanceof Element ? ev.target : null
      if (!target || !target.closest(".preview-inner") || target.closest("a[href], button, summary")) return
      if (!previewSlug || (window.getSelection()?.toString() ?? "") !== "") return
      const slug = previewSlug
      if (searchType === "basic") {
        saveSearchJump({ slug, query: jumpQueryFor(slug), preview: previewEl, clicked: target, clickY: ev.clientY })
      }
      const url = resolveUrl(slug)
      searchTelemetry.flush()
      hideSearch()
      window.spaNavigate(url)
    }
    previewEl.addEventListener("click", onPreviewClick)
    window.addCleanup(() => previewEl.removeEventListener("click", onPreviewClick))
    // Rolar/tocar a prévia é escolher um trecho: o salto passa a valer mesmo em "CF" (BUG-010)
    const onPreviewTouch = () => {
      previewTouched = true
    }
    const onPreviewKey = (ev: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(ev.key)) previewTouched = true
    }
    const touchEvents = ["wheel", "touchmove", "pointerdown"] as const
    touchEvents.forEach((t) => previewEl.addEventListener(t, onPreviewTouch, { passive: true }))
    previewEl.addEventListener("keydown", onPreviewKey)
    window.addCleanup(() => {
      touchEvents.forEach((t) => previewEl.removeEventListener(t, onPreviewTouch))
      previewEl.removeEventListener("keydown", onPreviewKey)
    })
  }

  // Diplomas da referencia-base cujo número/espécie/apelido casa com a consulta
  function findDiplomaMatches(rawQuery: string): Map<number, 0 | 1 | 2> {
    const out = new Map<number, 0 | 1 | 2>()
    for (const [id, identity] of referenceIdentities) {
      const m = matchDiploma(identity, rawQuery)
      if (m > 0) out.set(id, m)
    }
    return out
  }

  // Normas cujo número (e coleção/ano, se informados) é exatamente o que a consulta pede
  function findNormMatches(effectiveQuery: string): Set<number> {
    const out = new Set<number>()
    const ref = parseNormReference(effectiveQuery)
    if (!ref) return out
    for (const id of normIdentities.byNumber.get(ref.number) ?? []) {
      const identity = normIdentities.byId.get(id)
      if (identity && matchesNormReference(identity, ref)) out.add(id)
    }
    return out
  }

  function toRankInputs(ids: Iterable<number>, titleIds: Set<number>): RankInput[] {
    const out: RankInput[] = []
    for (const id of ids) {
      const slug = idDataMap[id]
      if (!slug || isExcludedSearchSlug(slug)) continue
      // Fora do recorte do filtro (false); páginas que não são normas (null) continuam.
      if (filterScopeOn && getAcervoFilter().matchesSlug(slug) === false) continue
      out.push({ id, slug, item: data[slug], inTitle: titleIds.has(id) })
    }
    return out
  }

  function onType() {
    // Termo mudou: o pendente da telemetria era de um fragmento, não vale mais
    searchTelemetry.clearPending()
    if (searchBar.value === "") {
      void searchNow("")
      return
    }
    cancelSearchTimers()
    searchTimer = window.setTimeout(() => {
      searchTimer = undefined
      lastSearch = runSearch(searchBar.value)
    }, SEARCH_DEBOUNCE_MS)
  }

  async function runSearch(rawValue: string) {
    if (!searchLayout || !index) return
    const gen = ++searchGen
    await captureFilterScope()
    if (gen !== searchGen) return // a pessoa voltou a digitar (ou fechou): resultado velho
    currentSearchTerm = rawValue
    searchLayout.classList.toggle("display-results", currentSearchTerm !== "")
    searchType = currentSearchTerm.startsWith("#") ? "tags" : "basic"

    let searchResults: DefaultDocumentSearchResults<Item>
    let normMatches = new Set<number>()
    lastDiplomaMatches = new Map()
    lastNormMatches = new Set()
    if (searchType === "tags") {
      currentSearchTerm = currentSearchTerm.substring(1).trim()
      const separatorIndex = currentSearchTerm.indexOf(" ")
      if (separatorIndex != -1) {
        // search by title and content index and then filter by tag (implemented in flexsearch)
        const tag = currentSearchTerm.substring(0, separatorIndex)
        const query = currentSearchTerm.substring(separatorIndex + 1).trim()
        searchResults = await index.searchAsync({
          query: query,
          // return at least 10000 documents, so it is enough to filter them by tag (implemented in flexsearch)
          limit: Math.max(poolLimit(), 10000),
          index: ["title", "content"],
          tag: { tags: tag },
        })
        if (gen !== searchGen) return // não sobrescreve o termo/tipo de uma busca mais nova
        for (let searchResult of searchResults) {
          searchResult.result = searchResult.result.slice(0, poolLimit())
        }
        // set search type to basic and remove tag from term for proper highlightning and scroll
        searchType = "basic"
        currentSearchTerm = query
      } else {
        // default search by tags index
        searchResults = await index.searchAsync({
          query: currentSearchTerm,
          limit: poolLimit(),
          index: ["tags"],
        })
      }
    } else if (searchType === "basic") {
      // Consulta efetiva: sem ponto de milhar, abreviações expandidas ("res conj 56"), partículas
      // de ligação fora. Vale para o índice, o ranking e o destaque; a identificação de diplomas
      // da referencia-base segue lendo o que o usuário digitou (rawValue).
      currentSearchTerm = normalizeSearchQuery(currentSearchTerm)
      normMatches = findNormMatches(currentSearchTerm)
      lastNormMatches = normMatches
      lastDiplomaMatches = findDiplomaMatches(rawValue)
      lastRawQuery = rawValue
      const parsed = parseSearchQuery(currentSearchTerm)
      if (parsed.hasQuotes) {
        // Exact phrase search (accent- and case-insensitive) across all indexed normative acts
        const normPhrases = parsed.phrases.map(normalizeForMatch)
        const normFree = parsed.freeTerms.map(normalizeForMatch)
        const diplomaMatches = lastDiplomaMatches
        const exactIds: number[] = []
        const exactTitleIds = new Set<number>()

        idDataMap.forEach((slug, docId) => {
          if (isExcludedSearchSlug(slug)) return
          const item = data[slug]
          const normTitle = normalizeForMatch(item.title ?? "")
          const normContent = normalizeForMatch(item.content ?? "")
          const combined = normTitle + " " + normContent

          const phrasesOk = normPhrases.every((ph) => combined.includes(ph))
          const freeOk = normFree.every((t) => combined.includes(t))
          // Diploma identificado pela consulta ("lei complementar 106") entra mesmo que o título
          // oficial traga palavras no meio ("Lei Complementar Estadual nº 106").
          if ((phrasesOk && freeOk) || diplomaMatches.get(docId) === 2) {
            exactIds.push(docId)
            if (normPhrases.some((ph) => normTitle.includes(ph))) exactTitleIds.add(docId)
          }
        })

        const { ranked, hiddenHistorical } = rankCandidates(
          toRankInputs(exactIds, exactTitleIds),
          currentSearchTerm,
          includeHistorical || statusByFilter || queryTargetsHistorical(rawValue),
          diplomaMatches,
          normMatches,
        )
        const finalResults = ranked
          .slice(0, numSearchResults)
          .map((x) => formatForDisplay(currentSearchTerm, x.id))
        if (gen !== searchGen) return
        await displayResults(finalResults, ranked.length, hiddenHistorical)
        return
      }

      searchResults = await index.searchAsync({
        query: parsed.cleanQuery || currentSearchTerm,
        limit: poolLimit(),
        index: ["title", "content"],
      })
    }

    const getByField = (field: string): number[] => {
      const results = searchResults.filter((x) => x.field === field)
      return results.length === 0 ? [] : ([...results[0].result] as number[])
    }

    const titleIdSet = new Set<number>(getByField("title"))
    const allIds: Set<number> = new Set([
      ...titleIdSet,
      ...getByField("content"),
      ...getByField("tags"),
    ])

    // Diplomas da referencia-base reconhecidos pela consulta entram no conjunto mesmo fora do
    // pool do FlexSearch; a prioridade deles é aplicada ANTES do corte em numSearchResults.
    // Busca básica: já calculado acima. "#tag consulta" vira básica no meio do caminho e segue
    // calculando aqui como antes (sem valer para o salto); busca só por tags: nenhum.
    const diplomaMatches =
      searchType !== "basic" || lastDiplomaMatches.size > 0 ? lastDiplomaMatches : findDiplomaMatches(rawValue)
    for (const [id, m] of diplomaMatches) if (m === 2) allIds.add(id)
    // Idem para a norma cujo número é o alvo da consulta ("2227", "res conj 56")
    for (const id of normMatches) {
      allIds.add(id)
      titleIdSet.add(id)
    }

    const { ranked, hiddenHistorical } = rankCandidates(
      toRankInputs(allIds, titleIdSet),
      currentSearchTerm,
      includeHistorical || statusByFilter || queryTargetsHistorical(rawValue),
      diplomaMatches,
      normMatches,
    )
    const finalResults = ranked
      .slice(0, numSearchResults)
      .map((x) => formatForDisplay(currentSearchTerm, x.id))
    if (gen !== searchGen) return
    await displayResults(finalResults, ranked.length, hiddenHistorical)
  }

  document.addEventListener("keydown", shortcutHandler)
  window.addCleanup(() => document.removeEventListener("keydown", shortcutHandler))
  searchButton.addEventListener("click", () => showSearch("basic"))
  window.addCleanup(() => searchButton.removeEventListener("click", () => showSearch("basic")))
  searchBar.addEventListener("input", onType)
  window.addCleanup(() => searchBar.removeEventListener("input", onType))

  if (historicalToggle) {
    const onToggleHistorical = async () => {
      includeHistorical = historicalToggle.checked
      if (searchBar.value.trim() !== "") await searchNow(searchBar.value)
      searchBar.focus()
    }
    historicalToggle.addEventListener("change", onToggleHistorical)
    window.addCleanup(() => historicalToggle.removeEventListener("change", onToggleHistorical))
  }

  const onGlobalFilterChange = async () => {
    syncFilterUi()
    if (container.classList.contains("active") && searchBar.value.trim() !== "") await searchNow(searchBar.value)
  }
  document.addEventListener(FILTER_CHANGE_EVENT, onGlobalFilterChange)
  window.addCleanup(() => document.removeEventListener(FILTER_CHANGE_EVENT, onGlobalFilterChange))

  registerEscapeHandler(container, hideSearch)
  await fillDocument(data)
}

let referenceIdentityCache: Map<number, DiplomaIdentity> | null = null
function getReferenceIdentities(
  idDataMap: FullSlug[],
  data: ContentIndex,
): Map<number, DiplomaIdentity> {
  if (referenceIdentityCache) return referenceIdentityCache
  const map = new Map<number, DiplomaIdentity>()
  idDataMap.forEach((slug, id) => {
    if (isReferenceSlug(slug)) map.set(id, buildDiplomaIdentity(slug, data[slug]))
  })
  referenceIdentityCache = map
  return map
}

interface NormIdentityIndex {
  byId: Map<number, NormIdentity>
  byNumber: Map<string, number[]>
}
let normIdentityCache: NormIdentityIndex | null = null
function getNormIdentities(idDataMap: FullSlug[], data: ContentIndex): NormIdentityIndex {
  if (normIdentityCache) return normIdentityCache
  const byId = new Map<number, NormIdentity>()
  const byNumber = new Map<string, number[]>()
  idDataMap.forEach((slug, id) => {
    const identity = buildNormIdentity(slug, data[slug]?.title)
    if (!identity) return
    byId.set(id, identity)
    const list = byNumber.get(identity.number)
    if (list) list.push(id)
    else byNumber.set(identity.number, [id])
  })
  normIdentityCache = { byId, byNumber }
  return normIdentityCache
}

/**
 * Fills flexsearch document with data
 * @param index index to fill
 * @param data data to fill index with
 */
let indexPopulated = false
async function fillDocument(data: ContentIndex) {
  if (indexPopulated) return
  let id = 0
  const promises: Array<Promise<unknown>> = []
  for (const [slug, fileData] of Object.entries<ContentDetails>(data)) {
    promises.push(
      index.addAsync(id++, {
        id,
        slug: slug as FullSlug,
        title: fileData.title,
        content: fileData.content,
        tags: fileData.tags,
      }),
    )
  }

  await Promise.all(promises)
  indexPopulated = true
}

document.addEventListener("nav", async (e: CustomEventMap["nav"]) => {
  const currentSlug = e.detail.url
  // Veio do Ctrl+K: rola até o trecho escolhido na prévia e o destaca por instantes
  applySearchJump(currentSlug)
  const data = await fetchData
  const searchElement = document.getElementsByClassName("search")
  for (const element of searchElement) {
    await setupSearch(element, currentSlug, data)
  }
})
