import {
  applyMarks,
  buildMatchRanges,
  clearMarks,
  collectArticleBlocks,
  findPageMatches,
  normalizeStr,
  openAncestorCollapsibles,
  type TextBlockModel,
} from "./page-find-matcher"

/** Nomes das pinturas da busca na norma (CSS Custom Highlight API; estilos em page-find.scss). */
const HL_ALL = "mgp-find"
const HL_ACTIVE = "mgp-find-active"
/** Texto acima disto (a CF/88 tem ~700 mil caracteres) espera um pouco mais entre teclas. */
const BIG_TEXT_CHARS = 200_000

/** Pinta resultados sem tocar no DOM (Chrome 105+, Safari 17.2+, Firefox 140+). PERF-002. */
function supportsHighlights(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
}

function clearFindHighlights(): void {
  if (!supportsHighlights()) return
  CSS.highlights.delete(HL_ALL)
  CSS.highlights.delete(HL_ACTIVE)
}

/** Rola até o trecho (Range): centraliza o 1º retângulo da linha, sem depender de elemento. */
function scrollRangeIntoView(range: Range): void {
  const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    range.startContainer.parentElement?.scrollIntoView({ behavior: smooth ? "smooth" : "instant", block: "center" })
    return
  }
  const top = window.scrollY + rect.top - window.innerHeight / 2 + rect.height / 2
  window.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "instant" })
}

function isTypingTarget(el: HTMLElement | null): boolean {
  if (!el) return false
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  )
}

function isModalOverlayOpen(): boolean {
  if (document.querySelector(".search-container.active")) return true
  // Norma fora do filtro global do acervo (FEAT-014): texto escondido, sem busca na página
  if (document.documentElement.classList.contains("mgp-norm-excluded")) return true
  if (document.querySelector(".ai-chat-drawer.is-open")) return true
  return false
}

function getShortSelection(): string {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed) return ""
  const txt = sel.toString().replace(/\s+/g, " ").trim()
  if (!txt || txt.length > 80 || txt.includes("\n")) return ""
  return txt
}

/* =========================================================================
   MODO A — Filtro Inteligente em Páginas de Índice
   ========================================================================= */

interface FilterableItem {
  el: HTMLElement
  normText: string
  normCompact: string
  container: HTMLElement | null
}

function initIndexFilter(root: HTMLElement, slug: string): void {
  const input = root.querySelector<HTMLInputElement>(".mgp-find-input")
  const countEl = root.querySelector<HTMLElement>(".mgp-find-count")
  const kbdEl = root.querySelector<HTMLElement>(".mgp-find-kbd")
  const clearBtn = root.querySelector<HTMLButtonElement>(".mgp-find-clear")
  const emptyEl = root.querySelector<HTMLElement>(".mgp-find-empty")
  const emptyText = root.querySelector<HTMLElement>(".mgp-find-empty-text")
  const emptyResetBtn = root.querySelector<HTMLButtonElement>(".mgp-find-empty-reset")
  const article = document.querySelector<HTMLElement>("article")

  if (!input) return

  // Reset imediato na entrada da página (evita persistência de texto/estado pelo micromorph SPA)
  input.value = ""
  document.querySelectorAll<HTMLElement>('[data-find-hidden="true"]').forEach((el) => {
    delete el.dataset.findHidden
  })
  if (countEl) {
    countEl.textContent = ""
    countEl.classList.remove("is-empty")
    countEl.hidden = true
  }
  if (clearBtn) clearBtn.hidden = true
  if (emptyEl) emptyEl.hidden = true
  if (kbdEl) kbdEl.hidden = false

  const isTagPage = slug.startsWith("tags/")
  const rawEls: HTMLElement[] = []

  if (isTagPage) {
    document
      .querySelectorAll<HTMLElement>(".center .page-listing ul.section-ul > li.section-li")
      .forEach((li) => rawEls.push(li))
  } else if (article) {
    const seen = new Set<HTMLElement>()
    article.querySelectorAll<HTMLElement>("tbody tr").forEach((tr) => {
      // Resumo por ano recolhível das páginas-raiz: não é item filtrável nem entra no contador
      if (tr.closest(".mgp-page-find, blockquote.callout, details.mgp-year-summary")) return
      seen.add(tr)
      rawEls.push(tr)
    })
    article.querySelectorAll<HTMLElement>("ul > li, ol > li").forEach((li) => {
      if (li.closest(".mgp-page-find, blockquote.callout, .mgp-norma-header")) return
      const parentLi = li.parentElement?.closest("li") as HTMLElement | null
      if (parentLi && seen.has(parentLi)) return
      if (li.closest("tr")) return
      seen.add(li)
      rawEls.push(li)
    })
    if (rawEls.length === 0) {
      const listing = document.querySelector<HTMLElement>(".center .page-listing")
      if (listing && window.getComputedStyle(listing).display !== "none") {
        listing.querySelectorAll<HTMLElement>("ul.section-ul > li.section-li").forEach((li) => rawEls.push(li))
      }
    }
  }

  if (rawEls.length === 0) {
    root.hidden = true
    return
  }

  const items: FilterableItem[] = rawEls.map((el) => {
    const norm = normalizeStr(el.textContent || "")
    const normCompact = norm.replace(/\.(?=\d)/g, "")
    const container =
      (el.closest(".table-container") as HTMLElement | null) ||
      (el.closest("table") as HTMLElement | null) ||
      (el.closest("ul, ol") as HTMLElement | null)
    return { el, normText: norm, normCompact, container }
  })

  const uniqueContainers = Array.from(
    new Set(items.map((it) => it.container).filter((c): c is HTMLElement => c !== null)),
  )
  const containerItemsMap = new Map<HTMLElement, FilterableItem[]>()
  for (const it of items) {
    if (!it.container) continue
    const arr = containerItemsMap.get(it.container)
    if (arr) arr.push(it)
    else containerItemsMap.set(it.container, [it])
  }

  interface MappedSection {
    sectionEls: HTMLElement[]
    sectionItems: FilterableItem[]
  }

  const h3Sections: MappedSection[] = []
  const h2Sections: MappedSection[] = []

  if (article && !isTagPage) {
    const children = Array.from(article.children) as HTMLElement[]
    const mapHeadingLevel = (level: "H2" | "H3", target: MappedSection[]) => {
      for (let i = 0; i < children.length; i++) {
        const el = children[i]
        if (el.tagName !== level) continue
        const sectionEls: HTMLElement[] = [el]
        for (let j = i + 1; j < children.length; j++) {
          const sib = children[j]
          if (sib.tagName === "H2" || (level === "H3" && sib.tagName === "H3")) break
          if (sib === root || sib.classList.contains("mgp-page-find")) continue
          sectionEls.push(sib)
        }
        const sectionItems = items.filter((it) => sectionEls.some((sEl) => sEl.contains(it.el)))
        if (sectionItems.length > 0) {
          target.push({ sectionEls, sectionItems })
        }
      }
    }
    mapHeadingLevel("H3", h3Sections)
    mapHeadingLevel("H2", h2Sections)
  }

  const hiddenElements = new Set<HTMLElement>()

  function setHidden(el: HTMLElement, hide: boolean): void {
    if (hide) {
      el.dataset.findHidden = "true"
      hiddenElements.add(el)
    } else {
      delete el.dataset.findHidden
      hiddenElements.delete(el)
    }
  }

  function restoreAll(): void {
    hiddenElements.forEach((el) => {
      delete el.dataset.findHidden
    })
    hiddenElements.clear()
  }

  /** Escondido pelo texto digitado (/) OU pelo filtro global do acervo (FEAT-014) — operam em AND. */
  const isHid = (el: HTMLElement) =>
    el.dataset.findHidden === "true" || el.dataset.globalFilterHidden === "true"

  function hideEmptySections(): void {
    const hideLevel = (sections: MappedSection[]) => {
      for (const sec of sections) {
        if (sec.sectionItems.every((it) => isHid(it.el))) {
          for (const sEl of sec.sectionEls) setHidden(sEl, true)
        }
      }
    }
    hideLevel(h3Sections)
    hideLevel(h2Sections)
  }

  function syncUiState(queryRaw: string, visibleCount: number, inScope = items.length, globalOn = false): void {
    const hasQuery = queryRaw.trim().length > 0
    if (clearBtn) clearBtn.hidden = !hasQuery
    if (kbdEl) kbdEl.hidden = hasQuery || document.activeElement === input

    if (countEl) {
      if (hasQuery) {
        countEl.textContent = `Exibindo ${visibleCount} de ${inScope} itens${globalOn ? " no recorte" : ""}`
        countEl.classList.toggle("is-empty", visibleCount === 0)
        countEl.hidden = false
      } else if (globalOn) {
        countEl.textContent = `${inScope} de ${items.length} no filtro`
        countEl.title = "Itens desta página dentro do filtro do acervo ativo"
        countEl.classList.toggle("is-empty", inScope === 0)
        countEl.hidden = false
      } else {
        countEl.textContent = ""
        countEl.classList.remove("is-empty")
        countEl.hidden = true
      }
    }

    if (emptyEl && emptyText) {
      if (hasQuery && visibleCount === 0) {
        emptyText.textContent = `Nenhum item encontrado para «${queryRaw.trim()}»`
        emptyEl.hidden = false
      } else {
        emptyEl.hidden = true
      }
    }
  }

  function applyFilter(): void {
    const rawQuery = input!.value
    const normQuery = normalizeStr(rawQuery).trim()
    const tokens = normQuery ? normQuery.split(/\s+/).filter(Boolean) : []

    restoreAll()

    // Filtro global do acervo ativo nesta página: mesmo sem texto digitado, seções zeradas somem
    const globalOn = document.documentElement.classList.contains("mgp-global-filter-on")
    if (tokens.length === 0 && !globalOn) {
      syncUiState("", items.length)
      window.dispatchEvent(new Event("mgp:pagefind-updated"))
      return
    }

    let visibleCount = 0
    let inScope = 0
    for (const item of items) {
      if (item.el.dataset.globalFilterHidden === "true") continue
      inScope++
      const matched =
        tokens.length === 0 ||
        tokens.every((tok) => item.normText.includes(tok) || item.normCompact.includes(tok))
      if (matched) visibleCount++
      else setHidden(item.el, true)
    }

    for (const container of uniqueContainers) {
      const cItems = containerItemsMap.get(container) || []
      if (cItems.length > 0 && cItems.every((it) => isHid(it.el))) {
        setHidden(container, true)
      }
    }

    hideEmptySections()
    syncUiState(rawQuery, visibleCount, inScope, globalOn)
    window.dispatchEvent(new Event("mgp:pagefind-updated"))
  }

  function clearFilter(blurInput = false): void {
    input!.value = ""
    applyFilter()
    if (blurInput) input!.blur()
    else input!.focus()
  }

  let debounceTimer: number | null = null
  const onInput = () => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null
      applyFilter()
    }, 80)
  }

  const onFocus = () => {
    if (kbdEl) kbdEl.hidden = true
  }
  const onBlur = () => {
    if (kbdEl) kbdEl.hidden = input.value.trim().length > 0
  }

  const onInputKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      clearFilter(true)
    }
  }

  const onClearClick = () => clearFilter(false)
  const onEmptyResetClick = () => clearFilter(false)

  const onDocKeydown = (e: KeyboardEvent) => {
    if (
      e.key === "/" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !isTypingTarget(document.activeElement as HTMLElement | null) &&
      !isModalOverlayOpen()
    ) {
      e.preventDefault()
      const rect = root.getBoundingClientRect()
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        root.scrollIntoView({ behavior: "smooth", block: "start" })
      }
      input.focus()
      input.select()
    }
  }

  input.addEventListener("input", onInput)
  input.addEventListener("focus", onFocus)
  input.addEventListener("blur", onBlur)
  input.addEventListener("keydown", onInputKeydown)
  clearBtn?.addEventListener("click", onClearClick)
  emptyResetBtn?.addEventListener("click", onEmptyResetClick)
  document.addEventListener("keydown", onDocKeydown)
  // O filtro global marcou/desmarcou linhas (acervo-filter-apply.ts): recalcula seções e contador
  const onGlobalApplied = () => applyFilter()
  document.addEventListener("mprj:global-filter-applied", onGlobalApplied)
  window.addCleanup(() => document.removeEventListener("mprj:global-filter-applied", onGlobalApplied))

  window.addCleanup(() => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    input.removeEventListener("input", onInput)
    input.removeEventListener("focus", onFocus)
    input.removeEventListener("blur", onBlur)
    input.removeEventListener("keydown", onInputKeydown)
    clearBtn?.removeEventListener("click", onClearClick)
    emptyResetBtn?.removeEventListener("click", onEmptyResetClick)
    document.removeEventListener("keydown", onDocKeydown)
    input.value = ""
    restoreAll()
    syncUiState("", items.length)
  })
}

/* =========================================================================
   MODO B — Barra Flutuante e Navegação em Páginas Normativas
   ========================================================================= */

function initNormFind(root: HTMLElement): void {
  const triggerBtn = root.querySelector<HTMLButtonElement>(".mgp-find-trigger")
  const floating = root.querySelector<HTMLElement>(".mgp-find-floating")
  const input = root.querySelector<HTMLInputElement>(".mgp-find-input")
  const countEl = root.querySelector<HTMLElement>(".mgp-find-count")
  const prevBtn = root.querySelector<HTMLButtonElement>(".mgp-find-prev")
  const nextBtn = root.querySelector<HTMLButtonElement>(".mgp-find-next")
  const closeBtn = root.querySelector<HTMLButtonElement>(".mgp-find-close")
  const article = document.querySelector<HTMLElement>("article")

  if (!floating || !input || !article) return

  // Reset imediato na entrada da página (evita persistência pelo micromorph SPA)
  input.value = ""
  floating.hidden = true
  triggerBtn?.setAttribute("aria-expanded", "false")
  clearMarks(article)
  clearFindHighlights()

  // PERF-002: com a Highlight API os resultados são Ranges pintados (zero mutação no DOM); sem
  // ela, o caminho antigo com <mark>, limitado a MAX_FALLBACK_MARKS resultados.
  const useHighlights = supportsHighlights()
  const bigText = (article.textContent?.length ?? 0) > BIG_TEXT_CHARS
  let rangeGroups: Range[][] = []
  let markGroups: HTMLElement[][] = []
  /** Total real de resultados (no caminho antigo pode passar do que foi marcado). */
  let totalMatches = 0
  let activeIdx = -1
  let debounceTimer: number | null = null
  const groupCount = () => (useHighlights ? rangeGroups.length : markGroups.length)

  // Blocos de texto lidos uma vez por abertura da barra (antes: a cada tecla). Qualquer mudança
  // no texto, nos grifos ou na Leitura Limpa invalida o cache e refaz a busca em andamento.
  let blocksCache: TextBlockModel[] | null = null
  let observing = false
  const observer = new MutationObserver(() => {
    blocksCache = null
    // Texto/visibilidade mudou (Leitura Limpa, grifos, filtro): refaz sem pular de resultado
    if (!floating.hidden && input.value.trim()) scheduleSearch(true)
  })
  function startObserving(): void {
    if (observing) return
    observing = true
    observer.observe(article!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "style", "open"],
    })
    // Leitura Limpa ou filtros que mexam em classe do <html>/<body> também mudam o que está visível
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] })
  }
  function stopObserving(): void {
    if (!observing) return
    observing = false
    observer.disconnect()
  }
  /** Mudança feita pela própria busca (marcas, abrir recolhidos): não conta como "texto mudou". */
  function quietly(fn: () => void): void {
    const was = observing
    stopObserving()
    try {
      fn()
    } finally {
      if (was) startObserving()
    }
  }

  function clearResults(): void {
    clearFindHighlights()
    if (!useHighlights) quietly(() => clearMarks(article!))
    rangeGroups = []
    markGroups = []
    totalMatches = 0
    activeIdx = -1
  }

  function updateNavUi(hasQuery: boolean): void {
    const total = groupCount()
    if (countEl) {
      if (!hasQuery) {
        countEl.textContent = ""
        countEl.classList.remove("is-empty")
        countEl.removeAttribute("title")
      } else if (total === 0) {
        countEl.textContent = "0 resultados"
        countEl.classList.add("is-empty")
        countEl.removeAttribute("title")
      } else {
        const capped = totalMatches > total
        countEl.textContent = `${activeIdx + 1} de ${total.toLocaleString("pt-BR")}${capped ? "+" : ""}`
        countEl.classList.remove("is-empty")
        if (capped) {
          countEl.title = `Mostrando os primeiros ${total.toLocaleString("pt-BR")} de ${totalMatches.toLocaleString("pt-BR")} resultados; refine a busca`
        } else countEl.removeAttribute("title")
      }
    }
    const navDisabled = total <= 1
    if (prevBtn) prevBtn.disabled = navDisabled
    if (nextBtn) nextBtn.disabled = navDisabled
  }

  updateNavUi(false)

  function setActiveMatch(nextIdx: number, scroll = true): void {
    const total = groupCount()
    if (!useHighlights && activeIdx >= 0 && activeIdx < markGroups.length) {
      const prev = markGroups[activeIdx]
      quietly(() => prev.forEach((m) => m.classList.remove("is-active")))
    }
    if (total === 0) {
      activeIdx = -1
      if (useHighlights) CSS.highlights.delete(HL_ACTIVE)
      updateNavUi(input!.value.trim().length > 0)
      return
    }
    activeIdx = ((nextIdx % total) + total) % total

    if (useHighlights) {
      // Troca só a pintura do ativo; a de todos os resultados fica como está
      const group = rangeGroups[activeIdx]
      const active = new Highlight()
      active.priority = 1
      for (const r of group) active.add(r)
      CSS.highlights.set(HL_ACTIVE, active)
      const first = group[0]
      if (first && first.startContainer.isConnected) {
        // Abre <details>/callout recolhido ANTES de medir: fechado, o Range mede 0×0
        quietly(() => openAncestorCollapsibles(first.startContainer.parentElement ?? article!))
        if (scroll) scrollRangeIntoView(first)
      }
    } else {
      const group = markGroups[activeIdx]
      const firstMark = group[0]
      quietly(() => {
        group.forEach((m) => m.classList.add("is-active"))
        if (firstMark) openAncestorCollapsibles(firstMark)
      })
      if (firstMark && scroll) firstMark.scrollIntoView({ behavior: "smooth", block: "center" })
    }
    updateNavUi(true)
  }

  /** keepPosition: refaz a busca ficando no mesmo resultado (ou no último), sem rolar a tela. */
  function runNormSearch(keepPosition = false): void {
    const prevIdx = activeIdx
    clearResults()

    const rawQuery = input!.value.trim()
    if (!rawQuery) {
      updateNavUi(false)
      return
    }

    // No caminho antigo as marcas picam os nós de texto: o cache não sobrevive entre buscas
    if (!useHighlights) blocksCache = null
    if (!blocksCache) blocksCache = collectArticleBlocks(article!)
    const blocks = blocksCache
    const rawMatches = findPageMatches(blocks, rawQuery)
    totalMatches = rawMatches.length

    if (useHighlights) {
      rangeGroups = buildMatchRanges(blocks, rawMatches)
      if (rangeGroups.length > 0) {
        // add() um a um: sem spread, que estoura a pilha com dezenas de milhares de trechos
        const all = new Highlight()
        for (const group of rangeGroups) for (const r of group) all.add(r)
        CSS.highlights.set(HL_ALL, all)
      }
    } else {
      quietly(() => {
        markGroups = applyMarks(article!, blocks, rawMatches)
      })
      blocksCache = null
    }

    if (groupCount() > 0) {
      if (keepPosition && prevIdx >= 0) setActiveMatch(Math.min(prevIdx, groupCount() - 1), false)
      else setActiveMatch(0)
    } else updateNavUi(true)
  }

  let pendingKeepPosition = true
  function scheduleSearch(keepPosition = false): void {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    // Digitação vence: se alguma tecla entrou na fila, o próximo resultado ativo volta ao 1º
    pendingKeepPosition = (debounceTimer === null || pendingKeepPosition) && keepPosition
    debounceTimer = window.setTimeout(
      () => {
        debounceTimer = null
        runNormSearch(pendingKeepPosition)
      },
      bigText ? 220 : 120,
    )
  }

  function openBar(prefill?: string): void {
    floating!.hidden = false
    triggerBtn?.setAttribute("aria-expanded", "true")
    startObserving()
    if (prefill && prefill.trim()) {
      input!.value = prefill.trim()
      runNormSearch()
    } else if (input!.value.trim()) {
      runNormSearch()
    } else {
      updateNavUi(false)
    }
    input!.focus()
    input!.select()
  }

  function closeBar(): void {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer)
      debounceTimer = null
    }
    floating!.hidden = true
    triggerBtn?.setAttribute("aria-expanded", "false")
    stopObserving()
    clearResults()
    blocksCache = null
    updateNavUi(false)
  }

  const onTriggerClick = () => {
    if (floating.hidden) openBar(getShortSelection())
    else closeBar()
  }

  const onInput = () => {
    // Campo esvaziado: apaga a pintura na hora (sem esperar o debounce nem reter nós da página)
    if (!input.value.trim()) {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = null
      clearResults()
      updateNavUi(false)
      return
    }
    scheduleSearch()
  }

  const onInputKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      closeBar()
      input.blur()
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
        runNormSearch()
        return
      }
      if (groupCount() > 0) {
        setActiveMatch(e.shiftKey ? activeIdx - 1 : activeIdx + 1)
      }
    }
  }

  const onPrevClick = () => {
    if (groupCount() > 0) setActiveMatch(activeIdx - 1)
  }
  const onNextClick = () => {
    if (groupCount() > 0) setActiveMatch(activeIdx + 1)
  }
  const onCloseClick = () => closeBar()

  const onDocKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !floating.hidden) {
      e.preventDefault()
      closeBar()
      return
    }
    if (
      e.key === "/" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !isTypingTarget(document.activeElement as HTMLElement | null) &&
      !isModalOverlayOpen()
    ) {
      e.preventDefault()
      openBar(getShortSelection())
    }
  }

  triggerBtn?.addEventListener("click", onTriggerClick)
  input.addEventListener("input", onInput)
  input.addEventListener("keydown", onInputKeydown)
  prevBtn?.addEventListener("click", onPrevClick)
  nextBtn?.addEventListener("click", onNextClick)
  closeBtn?.addEventListener("click", onCloseClick)
  document.addEventListener("keydown", onDocKeydown)

  window.addCleanup(() => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    triggerBtn?.removeEventListener("click", onTriggerClick)
    input.removeEventListener("input", onInput)
    input.removeEventListener("keydown", onInputKeydown)
    prevBtn?.removeEventListener("click", onPrevClick)
    nextBtn?.removeEventListener("click", onNextClick)
    closeBtn?.removeEventListener("click", onCloseClick)
    document.removeEventListener("keydown", onDocKeydown)
    input.value = ""
    floating.hidden = true
    triggerBtn?.setAttribute("aria-expanded", "false")
    stopObserving()
    // Navegação SPA: nenhuma pintura pode segurar Ranges (e nós) da página que está saindo
    clearResults()
    blocksCache = null
    updateNavUi(false)
  })
}

function initPageFind(): void {
  const root = document.querySelector<HTMLElement>(".mgp-page-find")
  if (!root) return
  const mode = root.dataset.mode
  const slug = root.dataset.slug || ""
  if (mode === "index") initIndexFilter(root, slug)
  else if (mode === "norm") initNormFind(root)
}

document.addEventListener("nav", initPageFind)
