// Barra Flutuante de Leitura (FEAT-021): ao selecionar um trecho de uma norma ou lei, oferece
// Grifar (3 cores), Anotar, Citar e Perguntar à IA; reaplica os grifos salvos a cada página.
// - Só atua no texto principal de páginas de norma/lei (reading-scope.ts).
// - Barra e cartão são montados sob demanda no <body> e removidos na navegação (SPA).
// - Grifo = <mark class="mgp-hl"> em volta de NÓS DE TEXTO (nunca de elementos): links, negrito,
//   <del> do Modo Leitura Limpa e as marcas da busca "/" continuam intactos.
// - Texto digitado pelo usuário entra sempre por textContent/value. A chave de API não passa aqui.
import { computePosition, flip, inline, offset, shift } from "@floating-ui/dom"
import {
  HIGHLIGHT_COLORS,
  USER_DATA_EVENT,
  activeItems,
  browserUserDataStore,
  newItemId,
  timeOf,
  upsertItem,
  type HighlightColor,
  type UserItem,
} from "./user-data-store"
import { contextOf, flattenSpans, locateQuote, tidy, type Span } from "./reading-anchor"
import { mountNoteTip } from "./reading-note-tip"
import {
  buildModel,
  button,
  el,
  headerHeight,
  icon,
  isRendered,
  unwrapMarks,
  wrapPieces,
  type IconName,
  type MarkStyle,
  type Seg,
  type TextModel,
  noteBox,
} from "./reading-dom"
import {
  anchorIdFromArticleLabel,
  articleLabelFromAnchorId,
  articleLabelFromText,
  formatCitationHtml,
  formatCitationText,
  type CitationInput,
} from "./reading-citation"
import { setupArticleAnchorLinks } from "./article-anchor-link"
import {
  READING_ARTICLE_SELECTOR,
  READING_EXCLUDED_SELECTOR,
  isReadingSlug,
  isReferenceSlug,
  normalizeReadingSlug,
} from "./reading-scope"
import {
  MAX_NOTE,
  MAX_QUOTE,
  READING_APPLIED_EVENT,
  READING_FOCUS_EVENT,
  askAiAbout,
  centerTop,
  copyRich,
  currentNormTitle,
  hideTip,
  removeHighlightIn,
  saveHighlightNote,
  showTip,
  takePendingJump,
} from "./reading-actions"

/** Quanto tempo o grifo fica pulsando depois de "Ir para o trecho". */
const PULSE_MS = 1700
/** Âncoras de artigo da Legislação Estruturante (o formato do id é validado em reading-citation). */
const ARTICLE_ANCHOR_SELECTOR = '[id^="art-"], [id^="adct-art-"]'

const COLOR_LABEL: Record<HighlightColor, string> = { yellow: "amarelo", green: "verde", blue: "azul" }

const store = browserUserDataStore()

// ---------- Uma página de leitura ----------

interface Picked {
  quote: string
  prefix: string
  suffix: string
  startNode: Node
  range: Range
}

type CardMode = "view" | "edit" | "confirm-remove" | "confirm-discard"

interface CardState {
  id: string
  mode: CardMode
  draft: string
  /** Texto original ao entrar em edição: decide se há algo não salvo. */
  baseline: string
  /** Grifo aberto por clique num link grifado: o cartão oferece "Abrir link" (o clique não navega). */
  link?: HTMLAnchorElement
}

function setupReading(article: HTMLElement, slug: string) {
  const isRef = isReferenceSlug(slug)
  let disposed = false
  let isApplying = false
  let appliedIds = new Set<string>()
  let checkFrame = 0
  let bar: HTMLElement | null = null
  let picked: Picked | null = null
  let card: HTMLElement | null = null
  let cardState: CardState | null = null
  let pulseTimer = 0
  let jumpChecked = false
  let selectionTimer = 0
  let pointerDown = false
  let lastPointerType = "mouse"

  const on = (
    source: Document | Window | HTMLElement,
    type: string,
    fn: (e: Event) => void,
    opts?: AddEventListenerOptions | boolean,
  ) => {
    const target = source as unknown as EventTarget
    target.addEventListener(type, fn, opts)
    window.addCleanup(() => target.removeEventListener(type, fn, opts))
  }

  const normTitle = (): string => currentNormTitle(slug)

  // Prévia somente-leitura da anotação ao passar o mouse (o cartão completo segue no clique/Enter)
  const noteTip = mountNoteTip({
    article,
    noteText: (id) => String(findNote(id)?.text ?? ""),
    blocked: () => !!cardState || !!bar,
  })

  const sameText = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "")
  const pageHighlights = (): UserItem[] => activeItems(store.get().highlights).filter((h) => h.slug === slug)
  const findHighlight = (id: string): UserItem | undefined => pageHighlights().find((h) => h.id === id)
  const findNote = (highlightId: string): UserItem | undefined =>
    activeItems(store.get().notes).find((n) => n.highlightId === highlightId)

  const inReadingText = (node: Node | null): boolean => {
    const element = node && (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)
    return !!element && article.contains(element) && !element.closest(READING_EXCLUDED_SELECTOR)
  }

  // ----- Artigo de onde veio o trecho -----

  function detectArticle(startNode: Node, quote: string): { articleId?: string; articleLabel?: string } {
    if (isRef) {
      let found: Element | null = null
      for (const anchor of article.querySelectorAll(ARTICLE_ANCHOR_SELECTOR)) {
        const pos = anchor.compareDocumentPosition(startNode)
        const startsAfterAnchor =
          anchor === startNode || (pos & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY)) !== 0
        if (!startsAfterAnchor) break
        if (articleLabelFromAnchorId(anchor.id) && !anchor.closest(READING_EXCLUDED_SELECTOR)) found = anchor
      }
      const label = found ? articleLabelFromAnchorId(found.id) : null
      return found && label ? { articleId: found.id, articleLabel: label } : {}
    }
    // Resoluções: o artigo vem do texto (trecho, parágrafo ou o "Art. X" que abre o dispositivo,
    // voltando pelos parágrafos anteriores). A âncora #art-X só entra se existir na página: a
    // redação antiga tachada aponta para o mesmo id da redação vigente.
    const withAnchor = (label: string): { articleId?: string; articleLabel?: string } => {
      const id = anchorIdFromArticleLabel(label)
      const anchor = id ? document.getElementById(id) : null
      const valid = !!anchor && article.contains(anchor) && anchor.classList.contains("mgp-ref-art-anchor")
      return valid ? { articleId: id!, articleLabel: label } : { articleLabel: label }
    }
    const fromQuote = articleLabelFromText(quote)
    if (fromQuote) return withAnchor(fromQuote)
    const element = startNode.nodeType === Node.ELEMENT_NODE ? (startNode as Element) : startNode.parentElement
    const block = element?.closest("p, li") ?? null
    const fromBlock = articleLabelFromText(block?.textContent)
    if (fromBlock) return withAnchor(fromBlock)
    // § / inciso / alínea: sobe até o parágrafo "Art. X" mais próximo, sem atravessar títulos
    let prev: Element | null = (block?.closest("article > *") ?? block)?.previousElementSibling ?? null
    for (let steps = 0; prev && steps < 200; steps++, prev = prev.previousElementSibling) {
      if (/^H[1-6]$/.test(prev.tagName) || prev.closest(READING_EXCLUDED_SELECTOR)) break
      const label = prev.tagName === "P" ? articleLabelFromText(prev.textContent) : null
      if (label) return withAnchor(label)
    }
    return {}
  }

  // ----- Reaplicar grifos -----

  const observer = new MutationObserver(() => {
    if (isApplying || disposed || checkFrame) return
    checkFrame = requestAnimationFrame(() => {
      checkFrame = 0
      if (isApplying || disposed) return
      for (const id of appliedIds) {
        if (!article.querySelector(`mark.mgp-hl[data-hl-id="${CSS.escape(id)}"]`)) {
          applyHighlights()
          return
        }
      }
    })
  })

  function applyHighlights() {
    if (disposed) return
    isApplying = true
    observer.disconnect()
    try {
      unwrapMarks(article)
      appliedIds = new Set()
      const items = pageHighlights()
      if (items.length > 0) {
        const noted = new Set(activeItems(store.get().notes).map((n) => n.highlightId))
        const styles = new Map<string, MarkStyle>()
        for (const h of items) {
          const color = HIGHLIGHT_COLORS.includes(h.color as HighlightColor) ? (h.color as HighlightColor) : "yellow"
          styles.set(h.id, { color, hasNote: noted.has(h.id) })
        }
        const locateAll = (model: TextModel, list: UserItem[]) => {
          const spans: Span[] = []
          const missing: UserItem[] = []
          list.forEach((h, i) => {
            const range = locateQuote(model.index, String(h.quote ?? ""), String(h.prefix ?? ""), String(h.suffix ?? ""))
            if (range) spans.push({ id: h.id, ...range, order: timeOf(h.createdAt) || i })
            else missing.push(h)
          })
          return { spans, missing }
        }
        const full = buildModel(article)
        const first = locateAll(full, items)
        wrapPieces(full, flattenSpans(first.spans), styles).forEach((id) => appliedIds.add(id))
        // Trecho não achado no texto inteiro: tenta só no texto visível (grifo feito quando parte
        // do texto estava oculta). Continua sem achar = norma mudou; o registro é preservado.
        if (first.missing.length > 0) {
          const visible = buildModel(article, true)
          if (visible.raw.length !== full.raw.length) {
            const second = locateAll(visible, first.missing)
            wrapPieces(visible, flattenSpans(second.spans), styles).forEach((id) => appliedIds.add(id))
          }
        }
        decorateMarks(items)
      }
    } catch {
      // Falha ao desenhar grifos nunca derruba a leitura nem apaga dados
    } finally {
      observer.takeRecords()
      observer.observe(article, { childList: true, subtree: true })
      isApplying = false
    }
    syncCardAfterApply()
    announceApplied()
  }

  /** Avisa o painel "Meu Acervo" (ordem dos grifos no texto) e cumpre um salto vindo de outra página. */
  function announceApplied() {
    const ids: string[] = []
    article.querySelectorAll<HTMLElement>("mark.mgp-hl[data-hl-id]").forEach((mark) => {
      const id = mark.dataset.hlId
      if (id && !ids.includes(id)) ids.push(id)
    })
    document.dispatchEvent(new CustomEvent(READING_APPLIED_EVENT, { detail: { slug, ids } }))
    if (jumpChecked) return
    jumpChecked = true
    const target = takePendingJump(slug)
    if (target) focusHighlight(target)
  }

  /**
   * "Ir para o trecho": rola até o grifo e o faz pulsar. Sem erro quando o trecho não existe mais
   * (norma alterada) ou quando a página está oculta pelo Filtro Global: só um aviso discreto.
   */
  function focusHighlight(id: string) {
    if (disposed) return
    const center = { x: window.innerWidth / 2, y: headerHeight() + 60 }
    if (document.documentElement.classList.contains("mgp-norm-excluded")) {
      showTip("Esta norma está fora do filtro do acervo", center)
      return
    }
    const mark = firstMark(id)
    if (!mark || mark.getClientRects().length === 0) {
      showTip("Trecho não encontrado nesta versão da norma", center)
      return
    }
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    mark.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" })
    window.clearTimeout(pulseTimer)
    article.querySelectorAll(".mgp-hl--pulse").forEach((m) => m.classList.remove("mgp-hl--pulse"))
    const marks = article.querySelectorAll<HTMLElement>(`mark.mgp-hl[data-hl-id="${CSS.escape(id)}"]`)
    marks.forEach((m) => m.classList.add("mgp-hl--pulse"))
    pulseTimer = window.setTimeout(() => {
      marks.forEach((m) => m.classList.remove("mgp-hl--pulse"))
    }, PULSE_MS)
  }

  /** Acessibilidade: o primeiro pedaço de cada grifo vira um "botão" alcançável pelo teclado. */
  function decorateMarks(items: UserItem[]) {
    const seen = new Set<string>()
    const lastById = new Map<string, HTMLElement>()
    article.querySelectorAll<HTMLElement>("mark.mgp-hl").forEach((mark) => {
      const id = mark.dataset.hlId ?? ""
      const hasNote = mark.classList.contains("mgp-hl--note")
      // Com anotação não há title: o balão nativo cobriria a prévia da nota (reading-note-tip.ts)
      if (hasNote) mark.removeAttribute("title")
      else mark.title = "Grifo (clique para opções)"
      lastById.set(id, mark)
      if (seen.has(id)) return
      seen.add(id)
      // Pontas do grifo (um grifo pode virar vários <mark> vizinhos): o CSS só fecha as pontas
      mark.dataset.hlStart = ""
      const item = items.find((h) => h.id === id)
      const color = COLOR_LABEL[(item?.color as HighlightColor) ?? "yellow"] ?? "amarelo"
      mark.tabIndex = 0
      mark.setAttribute("role", "button")
      mark.setAttribute("aria-label", `Grifo ${color}${hasNote ? ", com anotação" : ""}. Abrir opções.`)
    })
    lastById.forEach((mark) => {
      mark.dataset.hlEnd = ""
    })
  }

  const firstMark = (id: string): HTMLElement | null =>
    article.querySelector<HTMLElement>(`mark.mgp-hl[data-hl-id="${CSS.escape(id)}"]`)

  // ----- Citar e Perguntar à IA -----

  function cite(quote: string, startNode: Node, at: { x: number; y: number }) {
    const found = detectArticle(startNode, quote)
    const input: CitationInput = {
      quote,
      reference: normTitle(),
      articleLabel: found.articleLabel,
      articleAnchor: found.articleId,
      url: `${window.location.origin}${window.location.pathname}`,
    }
    void copyRich(formatCitationHtml(input), formatCitationText(input)).then((ok) => {
      if (!disposed) showTip(ok ? "Citação copiada" : "Não foi possível copiar", at)
    })
  }

  function askAi(quote: string, startNode: Node) {
    const found = detectArticle(startNode, quote)
    askAiAbout({
      quote: quote.slice(0, MAX_QUOTE),
      normTitle: normTitle(),
      slug,
      articleLabel: found.articleLabel,
      articleId: found.articleId,
    })
  }

  // ----- Seleção -----

  function readSelection(): Picked | null {
    if (document.documentElement.classList.contains("mgp-norm-excluded")) return null
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    // Triplo clique costuma terminar a seleção no início (posição 0) do bloco seguinte, que pode
    // ser zona excluída ou estar fora do article: aí o fim é validado pelo texto realmente coberto.
    const endsAtBlockStart = range.endContainer.nodeType === Node.ELEMENT_NODE && range.endOffset === 0
    if (!inReadingText(range.startContainer)) return null
    if (!endsAtBlockStart && !inReadingText(range.endContainer)) return null

    const model = buildModel(article)
    interface Hit {
      seg: Seg
      from: number
      to: number
    }
    const hits: Hit[] = []
    let skippedHidden = false
    for (const seg of model.segs) {
      if (!range.intersectsNode(seg.node)) {
        if (hits.length > 0) break
        continue
      }
      const from = seg.node === range.startContainer ? range.startOffset : 0
      const to = seg.node === range.endContainer ? range.endOffset : seg.end - seg.start
      if (to <= from) continue
      // Texto sem renderização (display: none) não entra no trecho: o usuário não o viu
      if (!isRendered(seg.node)) {
        skippedHidden = true
        continue
      }
      hits.push({ seg, from, to })
    }
    if (hits.length === 0) return null

    let start = hits[0].seg.start + hits[0].from
    let end = hits[hits.length - 1].seg.start + hits[hits.length - 1].to
    while (start < end && /\s/.test(model.raw[start])) start++
    while (end > start && /\s/.test(model.raw[end - 1])) end--
    if (end <= start) return null

    const text = skippedHidden
      ? hits.map((h) => (h.seg.node.nodeValue ?? "").slice(h.from, h.to)).join(" ")
      : model.raw.slice(start, end)
    const quote = tidy(text).slice(0, MAX_QUOTE)
    if (!quote) return null
    return { quote, ...contextOf(model.raw, { start, end }), startNode: hits[0].seg.node, range }
  }

  // ----- Barra flutuante -----

  function ensureBar(): HTMLElement {
    if (bar) return bar
    const node = el("div", "mgp-read-bar")
    node.setAttribute("role", "toolbar")
    node.setAttribute("aria-label", "Ações para o trecho selecionado")
    // Clicar na barra não pode desfazer a seleção do texto
    const keepSelection = (e: Event) => e.preventDefault()
    node.addEventListener("mousedown", keepSelection)
    node.addEventListener("pointerdown", keepSelection)

    const swatches = el("span", "mgp-read-swatches")
    for (const color of HIGHLIGHT_COLORS) {
      const b = button(`mgp-read-swatch mgp-read-swatch--${color}`, "", () => runBarAction((p) => createHighlight(p, color)))
      b.setAttribute("aria-label", `Grifar em ${COLOR_LABEL[color]}`)
      b.title = `Grifar em ${COLOR_LABEL[color]}`
      swatches.appendChild(b)
    }
    node.appendChild(swatches)
    node.appendChild(el("span", "mgp-read-sep"))

    const action = (name: IconName, label: string, title: string, run: (p: Picked) => void) => {
      const b = button("mgp-read-bar-btn", "", () => runBarAction(run))
      b.title = title
      b.setAttribute("aria-label", title)
      b.appendChild(icon(name))
      b.appendChild(el("span", "mgp-read-bar-label", label))
      node.appendChild(b)
    }
    action("note", "Anotar", "Grifar e escrever uma anotação", (p) => {
      const id = createHighlight(p, "yellow")
      if (id) openCard(id, "edit")
    })
    action("quote", "Citar", "Copiar citação com a referência da norma", (p) =>
      cite(p.quote, p.startNode, centerTop(p.range.getBoundingClientRect())),
    )
    action("ai", "Perguntar à IA", "Levar o trecho para o Assistente IA", (p) => askAi(p.quote, p.startNode))

    document.body.appendChild(node)
    bar = node
    return node
  }

  function runBarAction(run: (p: Picked) => void) {
    const current = picked
    hideBar()
    if (!current) return
    run(current)
    window.getSelection()?.removeAllRanges()
  }

  function hideBar() {
    picked = null
    if (bar) {
      bar.remove()
      bar = null
    }
  }

  function positionBar() {
    if (!bar || !picked) return
    const range = picked.range
    const reference = {
      getBoundingClientRect: () => range.getBoundingClientRect(),
      getClientRects: () => range.getClientRects(),
    }
    const node = bar
    const top = headerHeight() + 8
    void computePosition(reference, node, {
      strategy: "fixed",
      // No toque, o menu nativo do sistema aparece acima da seleção: a barra vai para baixo
      placement: lastPointerType === "touch" ? "bottom" : "top",
      middleware: [inline(), offset(8), flip({ padding: { top, bottom: 8 } }), shift({ padding: { top, left: 8, right: 8, bottom: 8 } })],
    }).then(({ x, y }) => {
      if (bar !== node) return
      node.style.left = `${Math.round(x)}px`
      node.style.top = `${Math.round(y)}px`
      node.classList.add("is-ready")
    })
  }

  function evaluateSelection() {
    if (disposed || pointerDown) return
    // Com o cartão em edição, a seleção é do texto da anotação: não disputa atenção
    if (cardState && cardState.mode !== "view") return
    const next = readSelection()
    if (!next) {
      hideBar()
      return
    }
    picked = next
    ensureBar()
    positionBar()
  }

  // ----- Gravação -----

  function createHighlight(p: Picked, color: HighlightColor): string | null {
    // Mesmo trecho já grifado: troca a cor do grifo existente em vez de empilhar outro por cima
    const same = pageHighlights().find((h) => sameText(String(h.quote ?? ""), p.quote) && h.prefix === p.prefix)
    if (same) {
      if (same.color !== color) setColor(same.id, color)
      return same.id
    }
    const found = detectArticle(p.startNode, p.quote)
    const id = newItemId()
    const item: UserItem = {
      id,
      slug,
      normTitle: normTitle(),
      quote: p.quote,
      prefix: p.prefix,
      suffix: p.suffix,
      color,
    }
    if (found.articleId) item.articleId = found.articleId
    const now = new Date().toISOString()
    store.update((d) => {
      upsertItem(d.highlights, item, now)
    })
    return findHighlight(id) ? id : null
  }

  function setColor(id: string, color: HighlightColor) {
    const now = new Date().toISOString()
    store.update((d) => {
      const current = d.highlights.find((h) => h.id === id)
      if (current && !current.deletedAt) upsertItem(d.highlights, { ...current, color }, now)
    })
  }

  function saveNote(highlightId: string, text: string) {
    const now = new Date().toISOString()
    store.update((d) => saveHighlightNote(d, highlightId, text, now))
  }

  function removeHighlight(id: string) {
    const now = new Date().toISOString()
    store.update((d) => removeHighlightIn(d, id, now))
  }

  // ----- Cartão do grifo -----

  function closeCard(returnFocus = false) {
    const id = cardState?.id
    cardState = null
    if (card) {
      card.remove()
      card = null
    }
    if (returnFocus && id) firstMark(id)?.focus({ preventScroll: true })
  }

  const isDirty = (): boolean => !!cardState && cardState.mode === "edit" && cardState.draft !== cardState.baseline

  /** Fechar com respeito ao que foi digitado: texto não salvo pede confirmação no próprio cartão. */
  function requestCloseCard(returnFocus = false) {
    if (!cardState) return
    // Numa confirmação, Esc/clique fora NÃO confirma: volta um passo (nunca perde o rascunho)
    if (cardState.mode === "confirm-discard" || cardState.mode === "confirm-remove") {
      cardState.mode = cardState.mode === "confirm-discard" ? "edit" : "view"
      renderCard()
      return
    }
    if (isDirty()) {
      cardState.mode = "confirm-discard"
      renderCard()
      return
    }
    closeCard(returnFocus)
  }

  function openCard(id: string, mode: "view" | "edit" = "view", link?: HTMLAnchorElement) {
    if (!findHighlight(id) || !firstMark(id)) return
    hideBar()
    noteTip.hide()
    const noteText = String(findNote(id)?.text ?? "")
    cardState = { id, mode, draft: noteText, baseline: noteText, link }
    if (!card) {
      card = el("div", "mgp-read-card")
      card.setAttribute("role", "dialog")
      card.setAttribute("aria-label", "Grifo e anotação")
      card.tabIndex = -1
      document.body.appendChild(card)
    }
    renderCard()
    positionCard()
    if (mode === "view") card.focus({ preventScroll: true })
  }

  function positionCard() {
    if (!card || !cardState) return
    const anchor = firstMark(cardState.id)
    if (!anchor) return
    const node = card
    const top = headerHeight() + 8
    void computePosition(anchor, node, {
      strategy: "fixed",
      placement: "bottom-start",
      middleware: [offset(6), flip({ padding: { top, bottom: 8 } }), shift({ padding: { top, left: 8, right: 8, bottom: 8 } })],
    }).then(({ x, y }) => {
      if (card !== node) return
      node.style.left = `${Math.round(x)}px`
      node.style.top = `${Math.round(y)}px`
      node.classList.add("is-ready")
    })
  }

  function syncCardAfterApply() {
    if (!cardState) return
    if (!findHighlight(cardState.id) || !firstMark(cardState.id)) {
      closeCard()
      return
    }
    // Dados mudaram (ex.: cor, ou nota vinda de outro aparelho): atualiza sem perder o rascunho
    if (cardState.mode === "view") {
      const noteText = String(findNote(cardState.id)?.text ?? "")
      cardState.draft = noteText
      cardState.baseline = noteText
      renderCard()
    }
    positionCard()
  }

  function renderCard() {
    if (!card || !cardState) return
    const state = cardState
    const highlight = findHighlight(state.id)
    if (!highlight) {
      closeCard()
      return
    }
    const note = findNote(state.id)
    const quote = String(highlight.quote ?? "")
    const anchorNode = (): Node => firstMark(state.id) ?? article
    card.replaceChildren()

    // Linha 1: cores + fechar
    const head = el("div", "mgp-read-card-head")
    const swatches = el("span", "mgp-read-swatches")
    swatches.setAttribute("role", "group")
    swatches.setAttribute("aria-label", "Cor do grifo")
    for (const color of HIGHLIGHT_COLORS) {
      const active = highlight.color === color
      const b = button(`mgp-read-swatch mgp-read-swatch--${color}`, "", () => {
        if (findHighlight(state.id)?.color === color) return
        setColor(state.id, color)
        // Em edição/confirmação o cartão não é redesenhado pelo evento: atualiza as bolinhas aqui
        if (cardState === state && state.mode !== "view") renderCard()
      })
      b.setAttribute("aria-label", `Grifo ${COLOR_LABEL[color]}${active ? " (cor atual)" : ""}`)
      b.title = `Grifo ${COLOR_LABEL[color]}`
      b.setAttribute("aria-pressed", active ? "true" : "false")
      swatches.appendChild(b)
    }
    head.appendChild(swatches)
    const close = button("mgp-btn-utility mgp-read-card-close", "", () => requestCloseCard(true))
    close.title = "Fechar"
    close.setAttribute("aria-label", "Fechar")
    close.appendChild(icon("close"))
    head.appendChild(close)
    card.appendChild(head)

    if (state.mode === "edit") {
      const area = el("textarea", "mgp-input mgp-read-card-text")
      area.rows = 4
      area.maxLength = MAX_NOTE
      area.placeholder = "Escreva sua anotação pessoal…"
      area.setAttribute("aria-label", "Anotação pessoal")
      area.value = state.draft
      area.addEventListener("input", () => {
        state.draft = area.value
      })
      area.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          commitNote()
        }
      })
      card.appendChild(area)
      const actions = el("div", "mgp-read-card-actions")
      actions.appendChild(button("mgp-btn-secondary", "Cancelar", () => requestCancelEdit()))
      const save = button("mgp-btn-primary", "Salvar", () => commitNote())
      save.title = "Salvar anotação (Ctrl+Enter)"
      actions.appendChild(save)
      card.appendChild(actions)
      requestAnimationFrame(() => {
        if (area.isConnected) {
          area.focus({ preventScroll: true })
          area.setSelectionRange(area.value.length, area.value.length)
        }
      })
      return
    }

    if (state.mode === "confirm-discard") {
      card.appendChild(el("p", "mgp-read-card-ask", "Descartar o que você escreveu?"))
      const actions = el("div", "mgp-read-card-actions")
      actions.appendChild(button("mgp-btn-danger", "Descartar", () => closeCard(true)))
      const keep = button("mgp-btn-secondary", "Continuar editando", () => {
        state.mode = "edit"
        renderCard()
      })
      actions.appendChild(keep)
      card.appendChild(actions)
      requestAnimationFrame(() => keep.isConnected && keep.focus({ preventScroll: true }))
      return
    }

    if (state.mode === "confirm-remove") {
      card.appendChild(el("p", "mgp-read-card-ask", "Remover o grifo e a anotação? Isso não pode ser desfeito."))
      const actions = el("div", "mgp-read-card-actions")
      actions.appendChild(
        button("mgp-btn-danger", "Remover", () => {
          closeCard()
          removeHighlight(state.id)
        }),
      )
      const keep = button("mgp-btn-secondary", "Manter", () => {
        state.mode = "view"
        renderCard()
      })
      actions.appendChild(keep)
      card.appendChild(actions)
      requestAnimationFrame(() => keep.isConnected && keep.focus({ preventScroll: true }))
      return
    }

    // Modo leitura: nota (se houver) + ações
    if (note) {
      card.appendChild(noteBox(String(note.text ?? ""), "mgp-read-card-note")) // texto do usuário: textContent
    }
    const actions = el("div", "mgp-read-card-actions mgp-read-card-actions--wrap")
    actions.appendChild(
      button("mgp-btn-tertiary", note ? "Editar" : "Adicionar nota", () => {
        state.mode = "edit"
        state.draft = String(findNote(state.id)?.text ?? "")
        state.baseline = state.draft
        renderCard()
        positionCard()
      }),
    )
    actions.appendChild(
      button("mgp-btn-tertiary", "Citar", () => {
        const rect = (card ?? article).getBoundingClientRect()
        cite(quote, anchorNode(), centerTop(rect))
      }),
    )
    actions.appendChild(
      button("mgp-btn-tertiary", "Perguntar à IA", () => {
        const node = anchorNode()
        closeCard()
        askAi(quote, node)
      }),
    )
    const link = state.link
    if (link?.isConnected && link.getAttribute("href")) {
      // Só copia o destino do link da própria norma (href/target/rel); o texto é fixo
      const open = el("a", "mgp-btn-tertiary mgp-read-card-link", "Abrir link")
      open.setAttribute("href", link.getAttribute("href") ?? "")
      if (link.target) open.target = link.target
      const rel = link.getAttribute("rel")
      if (rel) open.setAttribute("rel", rel)
      if (link.classList.contains("internal")) open.classList.add("internal")
      open.addEventListener("click", () => closeCard())
      actions.appendChild(open)
    }
    const remove = button("mgp-btn-danger mgp-read-card-remove", "Remover grifo", () => {
      if (findNote(state.id)) {
        state.mode = "confirm-remove"
        renderCard()
        return
      }
      closeCard()
      removeHighlight(state.id)
    })
    actions.appendChild(remove)
    card.appendChild(actions)
  }

  function commitNote() {
    if (!cardState) return
    const id = cardState.id
    const text = cardState.draft
    cardState.mode = "view"
    cardState.baseline = text
    saveNote(id, text) // o evento do store redesenha os grifos e o cartão
    if (cardState && card) {
      renderCard()
      positionCard()
      card.focus({ preventScroll: true })
    }
  }

  function requestCancelEdit() {
    if (!cardState) return
    if (isDirty()) {
      cardState.mode = "confirm-discard"
      renderCard()
      return
    }
    cardState.mode = "view"
    renderCard()
    positionCard()
    card?.focus({ preventScroll: true })
  }

  // ----- Eventos -----

  on(document, "pointerdown", (e) => {
    const event = e as PointerEvent
    lastPointerType = event.pointerType || "mouse"
    const target = event.target as Node | null
    if (bar && target && bar.contains(target)) return
    pointerDown = true
    if (card && target && !card.contains(target)) {
      const mark = target instanceof Element ? target.closest<HTMLElement>("mark.mgp-hl") : null
      if (!mark || mark.dataset.hlId !== cardState?.id) requestCloseCard()
    }
  }, true)

  const release = () => {
    pointerDown = false
    window.setTimeout(evaluateSelection, 0)
  }
  on(document, "pointerup", release, true)
  on(document, "pointercancel", release, true)

  on(document, "keyup", (e) => {
    const key = (e as KeyboardEvent).key
    if (key === "Shift" || key.startsWith("Arrow") || key === "Home" || key === "End" || key === "a" || key === "A") {
      evaluateSelection()
    }
  })

  // Celular: a seleção muda pelas "alças" do sistema, sem pointerup confiável
  on(document, "selectionchange", () => {
    window.clearTimeout(selectionTimer)
    selectionTimer = window.setTimeout(evaluateSelection, 250)
  })

  on(document, "keydown", (e) => {
    const event = e as KeyboardEvent
    if (event.key === "Escape") {
      if (cardState) {
        event.stopPropagation()
        event.preventDefault()
        requestCloseCard(true)
      } else if (bar) {
        hideBar()
      }
      return
    }
    if (event.key !== "Enter" && event.key !== " ") return
    const target = event.target instanceof Element ? event.target : null
    if (!target?.matches("mark.mgp-hl[role='button']") || !article.contains(target)) return
    event.preventDefault()
    const id = (target as HTMLElement).dataset.hlId
    // Mesmas guardas do clique: não troca de grifo com edição/confirmação em curso
    if (!id || cardState?.id === id || (cardState && cardState.mode !== "view")) return
    openCard(id)
  }, true)

  on(article, "click", (e) => {
    const target = e.target instanceof Element ? e.target : null
    const mark = target?.closest<HTMLElement>("mark.mgp-hl")
    if (!mark || target?.closest("button")) return
    // Grifo sobre link: o clique abre o grifo e o cartão oferece "Abrir link". Ctrl/Shift/Cmd ou o
    // botão do meio continuam abrindo o link direto
    const link = target?.closest<HTMLAnchorElement>("a[href]") ?? null
    if (link && !link.contains(mark)) return // link dentro do grifo? não acontece: o grifo envolve só texto
    const event = e as MouseEvent
    if (link && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0)) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return // está selecionando texto: a barra cuida disso
    const id = mark.dataset.hlId
    if (!id) return
    if (link) {
      event.preventDefault()
      event.stopPropagation() // o roteador do Quartz (SPA) não navega
    }
    if (cardState?.id === id) return
    // Há edição ou confirmação em curso em outro grifo: resolve aquela primeiro
    if (cardState && cardState.mode !== "view") return
    openCard(id, "view", link ?? undefined)
  }, true)

  let layoutFrame = 0
  const relayout = () => {
    if (layoutFrame) return
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0
      positionBar()
      positionCard()
    })
  }
  on(window, "scroll", relayout, { passive: true, capture: true })
  on(window, "resize", relayout)

  // Qualquer mudança nos dados (este navegador, backup importado ou nuvem) redesenha os grifos
  on(document, USER_DATA_EVENT, () => applyHighlights())

  // Painel "Meu Acervo": pedido para ir até um grifo desta página
  on(document, READING_FOCUS_EVENT, (e) => {
    const id = (e as CustomEvent<{ id?: unknown }>).detail?.id
    if (typeof id === "string" && id) focusHighlight(id)
  })

  window.addCleanup(() => {
    disposed = true
    observer.disconnect()
    if (checkFrame) cancelAnimationFrame(checkFrame)
    if (layoutFrame) cancelAnimationFrame(layoutFrame)
    window.clearTimeout(selectionTimer)
    window.clearTimeout(pulseTimer)
    noteTip.dispose()
    hideBar()
    closeCard()
    hideTip()
    isApplying = true
    try {
      unwrapMarks(article)
    } catch {
      // a página está saindo: nada a fazer
    }
  })

  // Depois dos outros scripts da página (Leitura Limpa, busca "/", filtro) mexerem no article
  requestAnimationFrame(() => applyHighlights())
}

document.addEventListener("nav", () => {
  const slug = normalizeReadingSlug(document.body.dataset.slug)
  const article = isReadingSlug(slug) ? document.querySelector<HTMLElement>(READING_ARTICLE_SELECTOR) : null
  if (!article) {
    takePendingJump(slug) // pousou fora de uma norma: o salto pendente é descartado
    return
  }
  setupReading(article, slug)
  setupArticleAnchorLinks(article, slug)
})
