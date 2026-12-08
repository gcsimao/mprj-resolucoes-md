import {
  applyMarks,
  clearMarks,
  collectArticleBlocks,
  findMatchesInBlocks,
  normalizeStr,
  openAncestorCollapsibles,
} from "./page-find-matcher"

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
      if (tr.closest(".mgp-page-find, blockquote.callout")) return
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

  let matchGroups: HTMLElement[][] = []
  let activeIdx = -1
  let debounceTimer: number | null = null

  function updateNavUi(hasQuery: boolean): void {
    const total = matchGroups.length
    if (countEl) {
      if (!hasQuery) {
        countEl.textContent = ""
        countEl.classList.remove("is-empty")
      } else if (total === 0) {
        countEl.textContent = "0 resultados"
        countEl.classList.add("is-empty")
      } else {
        countEl.textContent = `${activeIdx + 1} de ${total}`
        countEl.classList.remove("is-empty")
      }
    }
    const navDisabled = total <= 1
    if (prevBtn) prevBtn.disabled = navDisabled
    if (nextBtn) nextBtn.disabled = navDisabled
  }

  updateNavUi(false)

  function setActiveMatch(nextIdx: number): void {
    if (activeIdx >= 0 && activeIdx < matchGroups.length) {
      matchGroups[activeIdx].forEach((m) => m.classList.remove("is-active"))
    }
    if (matchGroups.length === 0) {
      activeIdx = -1
      updateNavUi(input!.value.trim().length > 0)
      return
    }
    activeIdx = ((nextIdx % matchGroups.length) + matchGroups.length) % matchGroups.length
    const group = matchGroups[activeIdx]
    group.forEach((m) => m.classList.add("is-active"))
    const firstMark = group[0]
    if (firstMark) {
      openAncestorCollapsibles(firstMark)
      firstMark.scrollIntoView({ behavior: "smooth", block: "center" })
    }
    updateNavUi(true)
  }

  function runNormSearch(): void {
    clearMarks(article!)
    matchGroups = []
    activeIdx = -1

    const rawQuery = input!.value.trim()
    if (!rawQuery) {
      updateNavUi(false)
      return
    }

    const tokens = normalizeStr(rawQuery).split(/\s+/).filter(Boolean)
    if (tokens.length === 0) {
      updateNavUi(false)
      return
    }

    const blocks = collectArticleBlocks(article!)
    const rawMatches = findMatchesInBlocks(blocks, tokens)
    matchGroups = applyMarks(article!, blocks, rawMatches)

    if (matchGroups.length > 0) setActiveMatch(0)
    else updateNavUi(true)
  }

  function openBar(prefill?: string): void {
    floating!.hidden = false
    triggerBtn?.setAttribute("aria-expanded", "true")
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
    clearMarks(article!)
    matchGroups = []
    activeIdx = -1
    updateNavUi(false)
  }

  const onTriggerClick = () => {
    if (floating.hidden) openBar(getShortSelection())
    else closeBar()
  }

  const onInput = () => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null
      runNormSearch()
    }, 120)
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
      if (matchGroups.length > 0) {
        setActiveMatch(e.shiftKey ? activeIdx - 1 : activeIdx + 1)
      }
    }
  }

  const onPrevClick = () => {
    if (matchGroups.length > 0) setActiveMatch(activeIdx - 1)
  }
  const onNextClick = () => {
    if (matchGroups.length > 0) setActiveMatch(activeIdx + 1)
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
    clearMarks(article)
    matchGroups = []
    activeIdx = -1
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
