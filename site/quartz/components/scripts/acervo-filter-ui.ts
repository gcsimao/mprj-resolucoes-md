// Filtro Estruturado do Acervo (FEAT-013) — modal. Montada por JS direto no <body> (fora do
// cabeçalho, z-index 985): o micromorph remove nós extras do <body> a cada navegação, então a
// modal é recriada sob demanda e fechada no `nav`. Texto do índice entra só por textContent.
import { loadSharedAiIndex } from "./ai-index-cache"
import {
  ACERVO_LABELS,
  AcervoEntry,
  EMPTY_FILTER,
  FilterState,
  IndexPayload,
  PAGE_SIZE,
  Situacao,
  applyFilter,
  buildEntries,
  countActive,
  entryHref,
  listAnos,
  listAreas,
  listTemas,
  sanitizeState,
  toggleSituacao,
  withArea,
} from "./acervo-filter"

const MODAL_ID = "mgp-filter-modal"
const STORAGE_KEY = "mprj_acervo_filter_v1"

const SITUACAO_LABELS: Record<Situacao, string> = {
  vigente: "Vigentes",
  alterada: "Alteradas",
  exaurida: "Exauridas",
  revogada: "Revogadas",
}

const STATUS_BADGE: Record<Situacao, string> = {
  vigente: "Vigente",
  alterada: "Alterada",
  exaurida: "Exaurida",
  revogada: "Revogada",
}

let entries: AcervoEntry[] | null = null
let state: FilterState = loadState()
let shown = PAGE_SIZE
let returnFocusTo: HTMLElement | null = null
let baseDir = "."

type Attrs = Record<string, string | boolean | undefined>

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (k === "text") node.textContent = String(v)
    else node.setAttribute(k, v === true ? "" : v)
  }
  for (const c of children) {
    if (c === null) continue
    node.append(typeof c === "string" ? document.createTextNode(c) : c)
  }
  return node
}

function loadState(): FilterState {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    return raw ? sanitizeState(JSON.parse(raw)) : { ...EMPTY_FILTER }
  } catch {
    return { ...EMPTY_FILTER }
  }
}

function saveState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Sem storage: o filtro vale até fechar a página
  }
}

/** Badge do botão Filtrar: quantos grupos de filtro estão ativos nesta sessão. */
export function syncFilterBadge() {
  const n = countActive(state)
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".mgp-filter-trigger")) {
    const badge = btn.querySelector<HTMLElement>(".mgp-header-badge")
    if (badge) {
      badge.hidden = n === 0
      badge.textContent = n > 0 ? String(n) : ""
    }
    const label =
      n === 0 ? "Filtrar acervo" : `Filtrar acervo (${n} ${n === 1 ? "filtro ativo" : "filtros ativos"})`
    btn.setAttribute("aria-label", label)
  }
}

// ---------- Estrutura da modal ----------

function buildModal(): HTMLElement {
  const pill = (group: string, value: string, label: string) =>
    el("button", { type: "button", class: "mgp-filter-pill", "data-group": group, "data-value": value, text: label })

  const situacaoPills = el(
    "div",
    { class: "mgp-filter-pills", role: "group", "aria-labelledby": "mgp-filter-sit-label" },
    pill("situacao", "todas", "Todas"),
    ...(Object.keys(SITUACAO_LABELS) as Situacao[]).map((s) => {
      const b = pill("situacao", s, SITUACAO_LABELS[s])
      b.classList.add(`mgp-filter-pill--${s}`)
      return b
    }),
    el("button", {
      type: "button",
      class: "mgp-filter-pill mgp-filter-pill--shortcut",
      "data-group": "situacao",
      "data-value": "vigente+alterada",
      title: "Mostrar só as normas em vigor (vigentes e alteradas)",
      text: "Vigentes + Alteradas",
    }),
  )

  const acervoPills = el(
    "div",
    { class: "mgp-filter-pills", role: "radiogroup", "aria-labelledby": "mgp-filter-acervo-label" },
    pill("acervo", "todos", "Todos"),
    ...(Object.keys(ACERVO_LABELS) as (keyof typeof ACERVO_LABELS)[]).map((k) =>
      pill("acervo", k, ACERVO_LABELS[k]),
    ),
  )
  for (const b of acervoPills.querySelectorAll("button")) b.setAttribute("role", "radio")

  const select = (id: string, label: string, first: string) =>
    el(
      "label",
      { class: "mgp-filter-field", for: id },
      el("span", { class: "mgp-filter-field-label", text: label }),
      el("select", { id, class: "mgp-select" }, el("option", { value: "", text: first })),
    )

  const modal = el(
    "div",
    { class: "mgp-filter-backdrop", id: MODAL_ID, hidden: true },
    el(
      "div",
      { class: "mgp-filter-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "mgp-filter-title" },
      el(
        "div",
        { class: "mgp-filter-head" },
        el("h2", { id: "mgp-filter-title", class: "mgp-filter-title", text: "Filtrar acervo" }),
        el("p", {
          class: "mgp-filter-hint",
          text: "Combine situação, acervo, área, tema e ano. Para procurar por palavras, use a busca (Ctrl+K).",
        }),
      ),
      el(
        "div",
        { class: "mgp-filter-body" },
        el(
          "div",
          { class: "mgp-filter-controls" },
          el(
            "div",
            { class: "mgp-filter-group" },
            el("span", { class: "mgp-filter-group-label", id: "mgp-filter-sit-label", text: "Situação" }),
            situacaoPills,
          ),
          el(
            "div",
            { class: "mgp-filter-group" },
            el("span", { class: "mgp-filter-group-label", id: "mgp-filter-acervo-label", text: "Acervo" }),
            acervoPills,
          ),
          el(
            "div",
            { class: "mgp-filter-selects" },
            select("mgp-filter-area", "Área temática", "Todas as áreas"),
            select("mgp-filter-tema", "Tema", "Todos os temas"),
            select("mgp-filter-ano", "Ano", "Todos os anos"),
          ),
        ),
        el("div", { class: "mgp-filter-summary", "aria-live": "polite" }),
        el(
          "div",
          { class: "mgp-filter-loading", hidden: true, "aria-hidden": "true" },
          el("span", { class: "mgp-filter-skeleton" }),
          el("span", { class: "mgp-filter-skeleton" }),
          el("span", { class: "mgp-filter-skeleton" }),
        ),
        el(
          "div",
          { class: "mgp-filter-error", hidden: true, role: "alert" },
          el("span", { text: "Não foi possível carregar o índice do acervo." }),
          el("button", { type: "button", class: "mgp-btn-secondary mgp-filter-retry", text: "Tentar de novo" }),
        ),
        el("ul", { class: "mgp-filter-results" }),
        el(
          "div",
          { class: "mgp-filter-more", hidden: true },
          el("button", { type: "button", class: "mgp-btn-secondary mgp-filter-more-btn", text: "Carregar mais" }),
        ),
      ),
      el(
        "div",
        { class: "mgp-filter-foot" },
        el("button", { type: "button", class: "mgp-btn-tertiary mgp-filter-clear", text: "Limpar filtros" }),
        el("button", {
          type: "button",
          class: "mgp-btn-secondary mgp-filter-close",
          "data-modal-initial-focus": true,
          text: "Fechar",
        }),
      ),
    ),
  )
  wireModal(modal)
  return modal
}

function getModal(): HTMLElement {
  const existing = document.getElementById(MODAL_ID)
  if (existing) return existing
  const modal = buildModal()
  document.body.appendChild(modal)
  return modal
}

// ---------- Render ----------

function fillSelect(sel: HTMLSelectElement, values: (string | number)[], current: string) {
  const first = sel.options[0]
  sel.replaceChildren(first)
  for (const v of values) sel.append(el("option", { value: String(v), text: String(v) }))
  sel.value = values.map(String).includes(current) ? current : ""
}

function renderControls(modal: HTMLElement) {
  for (const b of modal.querySelectorAll<HTMLButtonElement>('.mgp-filter-pill[data-group="situacao"]')) {
    const v = b.dataset.value!
    let on: boolean
    if (v === "todas") on = state.situacoes.length === 0
    else if (v === "vigente+alterada")
      on = state.situacoes.length === 2 && state.situacoes.includes("vigente") && state.situacoes.includes("alterada")
    else on = state.situacoes.includes(v as Situacao)
    b.setAttribute("aria-pressed", on ? "true" : "false")
  }
  for (const b of modal.querySelectorAll<HTMLButtonElement>('.mgp-filter-pill[data-group="acervo"]')) {
    b.setAttribute("aria-checked", b.dataset.value === state.acervo ? "true" : "false")
    b.tabIndex = b.dataset.value === state.acervo ? 0 : -1
  }
  if (!entries) return
  fillSelect(modal.querySelector<HTMLSelectElement>("#mgp-filter-area")!, listAreas(entries), state.area)
  fillSelect(modal.querySelector<HTMLSelectElement>("#mgp-filter-tema")!, listTemas(entries, state.area), state.tema)
  fillSelect(modal.querySelector<HTMLSelectElement>("#mgp-filter-ano")!, listAnos(entries), state.ano)
}

function renderItem(e: AcervoEntry): HTMLLIElement {
  const href = entryHref(baseDir, e.slug)
  const badge = e.status
    ? el("span", { class: `res-status-badge res-status-${e.status}`, text: STATUS_BADGE[e.status] })
    : el("span", { class: "mgp-filter-badge-neutral", text: "Legislação" })
  const when = e.data ? e.data.split("-").reverse().join("/") : e.ano ? String(e.ano) : ""
  return el(
    "li",
    { class: "mgp-filter-result" },
    el("a", { class: "mgp-filter-result-title", href, "data-router-ignore": true, text: e.titulo }),
    el(
      "div",
      { class: "mgp-filter-result-meta" },
      badge,
      el("span", { class: "mgp-filter-result-acervo", text: ACERVO_LABELS[e.acervo] }),
      when ? el("span", { class: "mgp-filter-result-date", text: when }) : null,
    ),
    e.ementa ? el("p", { class: "mgp-filter-result-ementa", text: e.ementa }) : null,
  )
}

function renderResults(modal: HTMLElement) {
  if (!entries) return
  const results = applyFilter(entries, state)
  const list = modal.querySelector<HTMLUListElement>(".mgp-filter-results")!
  const summary = modal.querySelector<HTMLElement>(".mgp-filter-summary")!
  const more = modal.querySelector<HTMLElement>(".mgp-filter-more")!
  const total = results.length
  summary.textContent =
    total === 0
      ? "Nenhuma norma encontrada com esses filtros."
      : `${total.toLocaleString("pt-BR")} ${total === 1 ? "norma encontrada" : "normas encontradas"}`
  list.replaceChildren(...results.slice(0, shown).map(renderItem))
  more.hidden = shown >= total
  const btn = more.querySelector<HTMLButtonElement>(".mgp-filter-more-btn")!
  btn.textContent = `Carregar mais (mostrando ${Math.min(shown, total)} de ${total.toLocaleString("pt-BR")})`
}

function update(modal: HTMLElement, resetPage = true) {
  if (resetPage) {
    shown = PAGE_SIZE
    modal.querySelector<HTMLElement>(".mgp-filter-body")?.scrollTo({ top: 0 })
  }
  saveState()
  syncFilterBadge()
  renderControls(modal)
  renderResults(modal)
}

// ---------- Carregamento ----------

async function ensureEntries(modal: HTMLElement) {
  if (entries) return
  const loading = modal.querySelector<HTMLElement>(".mgp-filter-loading")!
  const error = modal.querySelector<HTMLElement>(".mgp-filter-error")!
  const summary = modal.querySelector<HTMLElement>(".mgp-filter-summary")!
  loading.hidden = false
  error.hidden = true
  summary.textContent = "Carregando o acervo…"
  try {
    const url = entryHref(baseDir, "static/ai-index").replace(/\.html$/, ".json")
    const payload = await loadSharedAiIndex<IndexPayload>(url)
    entries = buildEntries(payload)
    // Área/Tema salvos que não existem mais no índice são descartados
    if (state.area && !listAreas(entries).includes(state.area)) state = withArea(state, entries, "")
    if (state.tema && !listTemas(entries, state.area).includes(state.tema)) state = { ...state, tema: "" }
  } catch {
    error.hidden = false
    summary.textContent = ""
  } finally {
    loading.hidden = true
  }
}

// ---------- Eventos ----------

function wireModal(modal: HTMLElement) {
  modal.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement
    if (target === modal) return closeFilter()
    const pill = target.closest<HTMLButtonElement>(".mgp-filter-pill")
    if (pill) {
      const { group, value } = pill.dataset
      if (group === "situacao") {
        if (value === "todas") state = { ...state, situacoes: [] }
        else if (value === "vigente+alterada") state = { ...state, situacoes: ["vigente", "alterada"] }
        else state = toggleSituacao(state, value as Situacao)
      } else if (group === "acervo") {
        state = { ...state, acervo: (value as FilterState["acervo"]) ?? "todos" }
      }
      return update(modal)
    }
    const link = target.closest<HTMLAnchorElement>("a.mgp-filter-result-title")
    if (link) {
      const mouse = ev as MouseEvent
      if (mouse.ctrlKey || mouse.metaKey || mouse.shiftKey || mouse.button !== 0) return
      ev.preventDefault()
      const url = new URL(link.getAttribute("href")!, window.location.href)
      closeFilter(false)
      void window.spaNavigate(url, false)
      return
    }
    if (target.closest(".mgp-filter-close")) return closeFilter()
    if (target.closest(".mgp-filter-clear")) {
      state = { ...EMPTY_FILTER }
      return update(modal)
    }
    if (target.closest(".mgp-filter-more-btn")) {
      shown += PAGE_SIZE
      return update(modal, false)
    }
    if (target.closest(".mgp-filter-retry")) {
      void ensureEntries(modal).then(() => update(modal))
    }
  })

  modal.addEventListener("change", (ev) => {
    const sel = ev.target as HTMLSelectElement
    if (!entries) return
    if (sel.id === "mgp-filter-area") state = withArea(state, entries, sel.value)
    else if (sel.id === "mgp-filter-tema") state = { ...state, tema: sel.value }
    else if (sel.id === "mgp-filter-ano") state = { ...state, ano: sel.value }
    else return
    update(modal)
  })

  modal.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault()
      ev.stopPropagation()
      return closeFilter()
    }
    // Setas no grupo de rádio do Acervo
    const radio = (ev.target as HTMLElement).closest<HTMLButtonElement>('[role="radio"]')
    if (radio && ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(ev.key)) {
      ev.preventDefault()
      const radios = [...modal.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      const step = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1
      const next = radios[(radios.indexOf(radio) + step + radios.length) % radios.length]
      state = { ...state, acervo: (next.dataset.value as FilterState["acervo"]) ?? "todos" }
      update(modal)
      next.focus()
      return
    }
    if (ev.key !== "Tab") return
    const focusables = [
      ...modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([tabindex="-1"]), select:not([disabled]), a[href]',
      ),
    ].filter((n) => n.offsetParent !== null)
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault()
      last.focus()
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault()
      first.focus()
    }
  })
}

export function isFilterOpen(): boolean {
  const modal = document.getElementById(MODAL_ID)
  return !!modal && !modal.hidden
}

export async function openFilter(trigger: HTMLElement | null, siteBase: string) {
  baseDir = siteBase || "."
  returnFocusTo = trigger
  const modal = getModal()
  modal.hidden = false
  document.documentElement.classList.add("mgp-filter-open")
  trigger?.setAttribute("aria-expanded", "true")
  modal.querySelector<HTMLElement>("[data-modal-initial-focus]")?.focus({ preventScroll: true })
  renderControls(modal)
  await ensureEntries(modal)
  if (!modal.hidden) update(modal, true)
}

export function closeFilter(restoreFocus = true) {
  const modal = document.getElementById(MODAL_ID)
  if (modal) modal.hidden = true
  document.documentElement.classList.remove("mgp-filter-open")
  for (const b of document.querySelectorAll(".mgp-filter-trigger")) b.setAttribute("aria-expanded", "false")
  if (restoreFocus && returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true })
  returnFocusTo = null
}
