// Painel lateral esquerdo "Meu Acervo" (FEAT-022): Notas e Grifos + Favoritos.
// - A casca do painel é HTML estático (NotesPanel.tsx); este script a preenche a cada página (SPA).
// - Aberto/fechado fica em html.mgp-notes-open + sessionStorage e sobrevive à navegação.
//   Fechado, fica com inert + aria-hidden. Acoplado abre e fecha instantâneo; só a gaveta
//   sobreposta desliza (html.mgp-notes-animating, posta aqui e tirada no fim do deslize).
//   A reidratação (F5, troca de página) usa mgp-notes-no-anim.
// - Acoplado (empurra a página) ou sobreposto (gaveta com película): quem decide é
//   syncCompactClasses() em ai-chat-resize.ts, olhando os dois painéis (este e o Assistente IA).
// - Também monta a estrela de favoritar no cabeçalho das normas (bookmark-star.ts).
// - Texto do usuário entra sempre por textContent/value. A chave de API não passa por aqui.
import { USER_DATA_EVENT, browserUserDataStore } from "./user-data-store"
import { countPageEntries, ALL_FOLDERS } from "./notes-model"
import { isReadingSlug, normalizeReadingSlug } from "./reading-scope"
import {
  AI_CHAT_CLOSE_EVENT,
  NOTES_CLOSE_EVENT,
  NOTES_TOGGLE_EVENT,
  READING_APPLIED_EVENT,
} from "./reading-actions"
import { notesWouldOverlay, syncCompactClasses } from "./ai-chat-resize"
import { mountStar } from "./bookmark-star"
import { renderNotesTab } from "./notes-panel-notes"
import { renderBookmarksTab } from "./notes-panel-bookmarks"
import { PAGE_SIZE, type PanelCtx, type PanelState, type PanelTab } from "./notes-panel-ui"

const SESSION_KEY = "mprj_notes_panel_v1"
const DESKTOP_MIN = 1024
/** Folga sobre os 170ms do deslize sobreposto (notes-panel.scss) caso o transitionend não chegue. */
const SLIDE_FALLBACK_MS = 270
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
// Camadas que ficam por cima do painel e tratam o próprio Esc
const UPPER_LAYERS =
  "#ai-settings-modal:not([hidden]), #mgp-filter-popover:not([hidden]), #mgp-auth-popover:not([hidden]), .search-container.active, .mgp-star-popover"

const store = browserUserDataStore()

function loadState(): PanelState {
  const state: PanelState = {
    open: false,
    tab: "notes",
    scope: null,
    query: "",
    color: "all",
    limit: PAGE_SIZE,
    exportOpen: false,
    edit: null,
    confirmDelete: null,
    bmQuery: "",
    bmFolder: ALL_FOLDERS,
    bmMove: null,
    folderEdit: null,
    folderConfirm: null,
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as Record<string, unknown> | null
    if (saved && typeof saved === "object") {
      state.open = saved.open === true
      if (saved.tab === "bookmarks") state.tab = "bookmarks"
      if (saved.scope === "page" || saved.scope === "all") state.scope = saved.scope
    }
  } catch {
    // sessionStorage indisponível ou conteúdo inválido: começa fechado
  }
  return state
}

// Estado no módulo: sobrevive à navegação SPA (o <body> é reescrito; este script, não)
const state = loadState()
// Rolagem de cada aba, guardada ao sair da página e devolvida na seguinte: abrir uma norma pelo
// painel não joga a lista de volta para o topo
const scrollMemo: Record<string, number> = {}

function persist() {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ open: state.open, tab: state.tab, scope: state.scope }))
  } catch {
    // vale só nesta página
  }
}

/** Sinais do último desenho, para decidir onde pôr o foco depois de redesenhar. */
interface FocusMarks {
  edit: string | null
  discard: boolean
  confirm: string | null
  folderEdit: string | null
  folderConfirm: string | null
}

const marksOf = (): FocusMarks => ({
  edit: state.edit?.key ?? null,
  discard: state.edit?.confirmDiscard ?? false,
  confirm: state.confirmDelete,
  folderEdit: state.folderEdit?.key ?? null,
  folderConfirm: state.folderConfirm,
})

document.addEventListener("nav", () => {
  const root = document.documentElement
  const panel = document.getElementById("mgp-notes-panel")
  const backdrop = document.querySelector<HTMLElement>("#mgp-notes-root .mgp-notes-backdrop")
  const panes: Record<PanelTab, HTMLElement | null> = {
    notes: document.getElementById("mgp-notes-pane-notes"),
    bookmarks: document.getElementById("mgp-notes-pane-bookmarks"),
  }
  const tabs: Record<PanelTab, HTMLElement | null> = {
    notes: document.getElementById("mgp-notes-tab-notes"),
    bookmarks: document.getElementById("mgp-notes-tab-bookmarks"),
  }
  if (!panel || !panes.notes || !panes.bookmarks) {
    root.classList.remove(
      "mgp-notes-open",
      "mgp-notes-overlay",
      "mgp-notes-closing-overlay",
      "mgp-notes-animating",
      "mgp-notes-no-anim",
    )
    syncCompactClasses()
    return
  }
  const closeBtn = panel.querySelector<HTMLElement>(".mgp-notes-close")
  const trigger = document.querySelector<HTMLElement>(".mgp-top-header .mgp-notes-trigger")
  const slug = normalizeReadingSlug(document.body.dataset.slug)
  const isReading = isReadingSlug(slug)
  const baseDir = document.querySelector<HTMLElement>(".mgp-top-header")?.dataset.baseUrl || "."

  // Página nova: nada de confirmação ou seletor pendurado da página anterior. Uma anotação em
  // edição com texto digitado é mantida (ela guarda a que norma pertence); sem texto novo, sai.
  state.confirmDelete = null
  state.bmMove = null
  state.folderEdit = null
  state.folderConfirm = null
  state.exportOpen = false
  state.limit = PAGE_SIZE
  // (o cartão em edição é sempre mostrado, mesmo fora do escopo/filtro: ver notes-panel-notes.ts)
  if (state.edit && state.edit.draft === state.edit.baseline) state.edit = null
  if (state.edit) state.edit.confirmDiscard = false

  let lastMarks = marksOf()

  const ctx: PanelCtx = {
    store,
    state,
    slug,
    isReading,
    baseDir,
    applied: null,
    drawList: null,
    render,
    closeIfOverlay: () => {
      if (root.classList.contains("mgp-notes-overlay")) close(false)
    },
  }

  function syncTrigger() {
    if (!trigger) return
    trigger.setAttribute("aria-expanded", state.open ? "true" : "false")
    const count = isReading ? countPageEntries(store.get(), slug) : 0
    const badge = trigger.querySelector<HTMLElement>(".mgp-header-badge")
    if (badge) {
      badge.hidden = count === 0
      badge.textContent = count > 0 ? String(count) : ""
    }
    const base = "Meu Acervo: notas, grifos e favoritos"
    const label = count > 0 ? `${base} (${count} ${count === 1 ? "item" : "itens"} nesta página)` : base
    trigger.setAttribute("aria-label", label)
    trigger.title = label
  }

  function syncShell() {
    // Fechado: fora da ordem de Tab e da árvore de acessibilidade (o CSS cuida do visual)
    panel!.toggleAttribute("inert", !state.open)
    if (state.open) panel!.removeAttribute("aria-hidden")
    else panel!.setAttribute("aria-hidden", "true")
    root.classList.toggle("mgp-notes-open", state.open)
    syncCompactClasses() // decide acoplado × sobreposto e as colunas da wiki
    for (const name of ["notes", "bookmarks"] as PanelTab[]) {
      const active = state.tab === name
      tabs[name]?.setAttribute("aria-selected", active ? "true" : "false")
      if (tabs[name]) tabs[name]!.tabIndex = active ? 0 : -1
      panes[name]!.hidden = !active
    }
    syncTrigger()
  }

  function render() {
    if (!state.open) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const hadFocus = !!active && panel!.contains(active)
    const fk = hadFocus ? (active!.dataset.fk ?? "") : ""
    const caret = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null
    const pane = panes[state.tab]!
    const scrollTop = pane.scrollTop
    ctx.drawList = null
    if (state.tab === "notes") renderNotesTab(pane, ctx)
    else renderBookmarksTab(pane, ctx)
    pane.scrollTop = scrollTop

    // Foco: vai para o que acabou de abrir (campo de edição, confirmação) ou volta ao mesmo controle
    const now = marksOf()
    let want = ""
    if (now.edit && (now.edit !== lastMarks.edit || now.discard !== lastMarks.discard)) {
      want = now.discard ? "edit-keep" : "edit-area"
    } else if (now.confirm && now.confirm !== lastMarks.confirm) want = `keep:${now.confirm}`
    else if (now.folderEdit && now.folderEdit !== lastMarks.folderEdit) want = "folder-name"
    else if (now.folderConfirm && now.folderConfirm !== lastMarks.folderConfirm) want = "folder-keep"
    lastMarks = now
    const target = want || fk
    if (!want && !hadFocus) return
    const next = target ? panel!.querySelector<HTMLElement>(`[data-fk="${CSS.escape(target)}"]`) : null
    if (next && !(next as HTMLButtonElement).disabled) {
      next.focus({ preventScroll: !want })
      if ((next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) && next.type !== "search") {
        const end = want ? next.value.length : (caret ?? next.value.length)
        try {
          next.setSelectionRange(end, end)
        } catch {
          // tipo de campo sem seleção de texto
        }
      }
    } else if (hadFocus) {
      panel!.focus({ preventScroll: true })
    }
  }

  /** Dados mudaram por fora (outra aba, nuvem, barra de leitura): atualiza sem atrapalhar a digitação. */
  function refresh() {
    syncTrigger()
    if (!state.open) return
    const active = document.activeElement
    if (active instanceof HTMLElement && panel!.contains(active) && active.matches("textarea, input, select")) {
      // Na busca, só a lista muda; num campo de edição, o redesenho espera o Salvar/Cancelar
      if (active.classList.contains("mgp-notes-search-input")) ctx.drawList?.()
      return
    }
    render()
  }

  // Deslize da gaveta sobreposta: mgp-notes-animating liga a transição (e o will-change) só
  // enquanto ela anda; mgp-notes-closing-overlay mantém largura/sombra/camada na saída.
  let slideTimer = 0
  function endSlide() {
    if (slideTimer) window.clearTimeout(slideTimer)
    slideTimer = 0
    root.classList.remove("mgp-notes-closing-overlay", "mgp-notes-animating")
  }
  function startSlide() {
    endSlide()
    if (reducedMotion()) return
    root.classList.add("mgp-notes-animating")
    slideTimer = window.setTimeout(endSlide, SLIDE_FALLBACK_MS)
  }

  let openFrame = 0
  function open(viaKeyboard: boolean) {
    if (openFrame) return
    endSlide()
    state.open = true
    persist()
    // Tela pequena: os dois painéis são gavetas por cima da página; fica um por vez
    if (window.innerWidth < DESKTOP_MIN) document.dispatchEvent(new CustomEvent(AI_CHAT_CLOSE_EVENT, { detail: {} }))
    // Conteúdo da aba ativa primeiro (painel ainda fechado); a abertura entra no quadro seguinte,
    // sem disputar CPU com o desenho da lista
    for (const name of ["notes", "bookmarks"] as PanelTab[]) panes[name]!.hidden = state.tab !== name
    render()
    openFrame = requestAnimationFrame(() => {
      openFrame = 0
      if (!state.open) return
      // A decisão acoplado × sobreposto vem antes de mgp-notes-open: o primeiro cálculo de estilo
      // já precisa ver a gaveta (com transição) ou o dock (instantâneo)
      if (notesWouldOverlay()) {
        root.classList.add("mgp-notes-overlay")
        startSlide()
      }
      syncShell()
      if (viaKeyboard) tabs[state.tab]?.focus({ preventScroll: true })
    })
  }

  function close(returnFocus: boolean) {
    if (!state.open) return
    if (openFrame) cancelAnimationFrame(openFrame)
    const opening = openFrame !== 0
    openFrame = 0
    state.open = false
    persist()
    if (opening) return // ainda não tinha aparecido: nada a desfazer na tela
    const inside = panel!.contains(document.activeElement)
    const wasOverlay = root.classList.contains("mgp-notes-overlay")
    // O foco sai antes de o painel ficar inert
    if ((returnFocus || inside) && trigger) trigger.focus({ preventScroll: true })
    endSlide()
    if (wasOverlay) {
      startSlide()
      if (root.classList.contains("mgp-notes-animating")) root.classList.add("mgp-notes-closing-overlay")
    }
    syncShell()
  }

  function setTab(name: PanelTab, focusTab: boolean) {
    if (state.tab === name) return
    state.tab = name
    state.confirmDelete = null
    state.bmMove = null
    state.folderEdit = null
    state.folderConfirm = null
    persist()
    syncShell()
    render()
    if (focusTab) tabs[name]?.focus({ preventScroll: true })
  }

  /** Esc em camadas: primeiro desfaz o que estiver aberto dentro do painel; só depois fecha. */
  function stepBack(): boolean {
    // A anotação em edição só é "a camada de cima" na aba em que ela aparece
    if (state.edit && state.tab === "notes") {
      if (state.edit.draft !== state.edit.baseline && !state.edit.confirmDiscard) state.edit.confirmDiscard = true
      else if (state.edit.confirmDiscard) state.edit.confirmDiscard = false // Esc não descarta texto
      else state.edit = null
      return true
    }
    if (state.confirmDelete || state.bmMove || state.folderEdit || state.folderConfirm || state.exportOpen) {
      state.confirmDelete = null
      state.bmMove = null
      state.folderEdit = null
      state.folderConfirm = null
      state.exportOpen = false
      return true
    }
    return false
  }

  const listen = (
    source: Document | Window | HTMLElement | null,
    type: string,
    fn: (e: Event) => void,
    opts?: AddEventListenerOptions,
  ) => {
    if (!source) return
    const target = source as unknown as EventTarget
    target.addEventListener(type, fn, opts)
    window.addCleanup(() => target.removeEventListener(type, fn, opts))
  }

  listen(document, NOTES_TOGGLE_EVENT, (e) => {
    const from = (e as CustomEvent<{ trigger?: HTMLElement | null }>).detail?.trigger
    if (state.open) close(true)
    else open(!!from && from.matches(":focus-visible"))
  })
  listen(document, NOTES_CLOSE_EVENT, () => close(false))
  listen(closeBtn, "click", () => close(true))
  listen(backdrop, "click", () => close(false))
  listen(panel, "transitionend", (e) => {
    const te = e as TransitionEvent
    if (te.target === panel && te.propertyName === "transform") endSlide()
  })

  for (const name of ["notes", "bookmarks"] as PanelTab[]) {
    listen(tabs[name], "click", () => setTab(name, false))
    listen(tabs[name], "keydown", (e) => {
      const key = (e as KeyboardEvent).key
      if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return
      e.preventDefault()
      const next: PanelTab = key === "Home" ? "notes" : key === "End" ? "bookmarks" : name === "notes" ? "bookmarks" : "notes"
      setTab(next, true)
    })
  }

  listen(document, "keydown", (e) => {
    const event = e as KeyboardEvent
    if (event.key !== "Escape" || !state.open || event.defaultPrevented) return
    if (root.classList.contains("ai-chat-fullscreen") || document.querySelector(UPPER_LAYERS)) return
    const target = event.target instanceof Element ? event.target : null
    const inside = !!target && panel!.contains(target)
    const overlay = root.classList.contains("mgp-notes-overlay")
    // Esc digitado em outro componente (chat, busca, texto da norma) é dele; no modo sobreposto,
    // sem foco em lugar nenhum, o painel é a camada de cima e fecha.
    if (!inside && !(overlay && (target === document.body || target === root))) return
    // Campos com Esc próprio: busca com texto (limpa) e nome de pasta (cancela só o campo)
    if (target instanceof HTMLInputElement) {
      if (target.classList.contains("mgp-folder-input")) return
      if (target.classList.contains("mgp-notes-search-input") && target.value !== "") return
    }
    event.preventDefault()
    event.stopPropagation()
    if (stepBack()) {
      render()
      return
    }
    close(true)
  }, { capture: true })

  listen(document, USER_DATA_EVENT, () => {
    star?.sync()
    refresh()
  })
  listen(document, READING_APPLIED_EVENT, (e) => {
    const detail = (e as CustomEvent<{ slug?: unknown; ids?: unknown }>).detail
    if (!detail || detail.slug !== slug || !Array.isArray(detail.ids)) return
    const ids = detail.ids.filter((id): id is string => typeof id === "string")
    const same = ctx.applied && ctx.applied.ids.length === ids.length && ctx.applied.ids.every((id, i) => id === ids[i])
    ctx.applied = { slug, ids }
    if (!same && state.tab === "notes") refresh()
  })

  let resizeFrame = 0
  listen(window, "resize", () => {
    if (resizeFrame) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0
      onePanelOnSmallScreens()
      syncCompactClasses()
    })
  })

  // Estrela de favoritar no cabeçalho da norma
  const star = isReading ? mountStar(store, slug) : null
  window.addCleanup(() => {
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    if (openFrame) cancelAnimationFrame(openFrame)
    openFrame = 0
    endSlide()
    star?.dispose()
  })

  /** Abaixo de 1024px os dois painéis são gavetas por cima da página: nunca os dois juntos. */
  function onePanelOnSmallScreens() {
    if (state.open && window.innerWidth < DESKTOP_MIN && root.classList.contains("ai-chat-open")) close(false)
  }

  // Reidratação: a classe que desliga a transição entra ANTES de mgp-notes-open e só sai depois
  // de dois quadros, já com o painel pintado no lugar (zero animação no F5 e na troca de página).
  root.classList.add("mgp-notes-no-anim")
  syncShell()
  onePanelOnSmallScreens()
  render()
  for (const name of ["notes", "bookmarks"]) {
    const pane = panes[name as PanelTab]
    if (pane && scrollMemo[name]) pane.scrollTop = scrollMemo[name]
  }
  window.addCleanup(() => {
    for (const name of ["notes", "bookmarks"]) {
      const pane = panes[name as PanelTab]
      if (pane && !pane.hidden) scrollMemo[name] = pane.scrollTop
    }
  })
  void panel.offsetWidth
  let animFrame = requestAnimationFrame(() => {
    animFrame = requestAnimationFrame(() => {
      animFrame = 0
      root.classList.remove("mgp-notes-no-anim")
    })
  })
  window.addCleanup(() => {
    if (animFrame) cancelAnimationFrame(animFrame)
    root.classList.remove("mgp-notes-no-anim")
  })
})
