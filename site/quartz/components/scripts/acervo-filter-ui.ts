// Filtro Global do Acervo (FEAT-014) — popover de controles ancorado ao botão Filtrar.
// Montado no <body> (fora do cabeçalho, z-index 985); o micromorph remove nós extras do <body>
// a cada navegação, então é recriado sob demanda e fechado no `nav`. Só controles: o recorte é
// aplicado pela wiki inteira (acervo-filter-apply.ts, Ctrl+K e Assistente IA).
import {
  ACERVOS,
  ACERVO_LABELS,
  AcervoKey,
  FilterState,
  SITUACAO_LABELS,
  Situacao,
  TEMATICA_NA_TITLE,
  countActive,
  listAnos,
  listAreas,
  listAssuntos,
  listTemas,
  temClassificacaoTematica,
  toggleAcervo,
  toggleSituacao,
} from "./acervo-filter"
import { getAcervoFilter } from "./acervo-filter-engine"

const POPOVER_ID = "mgp-filter-popover"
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

/** Badge do botão Filtrar: quantos grupos de filtro estão ativos nesta sessão. */
export function syncFilterBadge() {
  const n = countActive(getAcervoFilter().getState())
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".mgp-filter-trigger")) {
    const badge = btn.querySelector<HTMLElement>(".mgp-header-badge")
    if (badge) {
      badge.hidden = n === 0
      badge.textContent = n > 0 ? String(n) : ""
    }
    btn.setAttribute(
      "aria-label",
      n === 0 ? "Filtrar acervo" : `Filtrar acervo (${n} ${n === 1 ? "filtro ativo" : "filtros ativos"})`,
    )
  }
}

// ---------- Estrutura ----------

const SVG_NS = "http://www.w3.org/2000/svg"

/** Botão "i" com dica (hover/foco) explicando o total do filtro; texto preenchido no render. */
function infoButton(): HTMLButtonElement {
  const btn = el("button", { type: "button", class: "mgp-filter-info", hidden: true })
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("viewBox", "0 0 16 16")
  svg.setAttribute("width", "14")
  svg.setAttribute("height", "14")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("focusable", "false")
  const circle = document.createElementNS(SVG_NS, "circle")
  circle.setAttribute("cx", "8")
  circle.setAttribute("cy", "8")
  circle.setAttribute("r", "6.5")
  circle.setAttribute("fill", "none")
  circle.setAttribute("stroke", "currentColor")
  circle.setAttribute("stroke-width", "1.4")
  const stem = document.createElementNS(SVG_NS, "path")
  stem.setAttribute("d", "M8 7.2v4")
  stem.setAttribute("stroke", "currentColor")
  stem.setAttribute("stroke-width", "1.6")
  stem.setAttribute("stroke-linecap", "round")
  const dot = document.createElementNS(SVG_NS, "circle")
  dot.setAttribute("cx", "8")
  dot.setAttribute("cy", "4.9")
  dot.setAttribute("r", "0.95")
  dot.setAttribute("fill", "currentColor")
  svg.append(circle, stem, dot)
  btn.append(svg)
  return btn
}

/** Explica por que o total do filtro passa do total de atos da página inicial. */
function totalExplanation(entries: { acervo: AcervoKey }[]): string {
  const fmt = (n: number) => n.toLocaleString("pt-BR")
  const refs = entries.filter((e) => e.acervo === "referencia").length
  const atos = entries.length - refs
  return (
    `O filtro abrange ${fmt(entries.length)} itens: ${fmt(atos)} atos normativos dos 3 acervos oficiais ` +
    `(GPGJ, Conjuntas e CNMP) + ${fmt(refs)} diplomas da Legislação Estruturante (Referência Base). ` +
    `O total de atos da página inicial conta só os ${fmt(atos)} atos.`
  )
}

function buildPopover(): HTMLElement {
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
      title: "Só as normas em vigor (vigentes e alteradas)",
      text: "Vigentes + Alteradas",
    }),
  )

  // Acervo: multi-seleção como a Situação (pílulas aria-pressed; vários acervos combinam em OU)
  const acervoPills = el(
    "div",
    { class: "mgp-filter-pills", role: "group", "aria-labelledby": "mgp-filter-acervo-label" },
    pill("acervo", "todos", "Todos"),
    ...ACERVOS.map((k) => pill("acervo", k, ACERVO_LABELS[k])),
  )

  const select = (id: string, label: string, first: string) =>
    el(
      "label",
      { class: "mgp-filter-field", for: id },
      el("span", { class: "mgp-filter-field-label", text: label }),
      el("select", { id, class: "mgp-select" }, el("option", { value: "", text: first })),
    )

  const pop = el(
    "div",
    { class: "mgp-filter-popover", id: POPOVER_ID, role: "dialog", "aria-labelledby": "mgp-filter-title", hidden: true },
    el(
      "div",
      { class: "mgp-filter-head" },
      el("h2", { id: "mgp-filter-title", class: "mgp-filter-title", text: "Filtrar acervo" }),
      el("p", {
        class: "mgp-filter-hint",
        text: "O recorte vale para o menu, as listas, a busca (Ctrl+K) e o Assistente IA.",
      }),
    ),
    el(
      "div",
      { class: "mgp-filter-body" },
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
        select("mgp-filter-assunto", "Assunto", "Todos os assuntos"),
        select("mgp-filter-ano", "Ano", "Todos os anos"),
      ),
      el("p", { class: "mgp-filter-na", hidden: true, text: "Área temática, tema e assunto existem só no GPGJ e nas Conjuntas." }),
      el(
        "div",
        { class: "mgp-filter-error", hidden: true, role: "alert" },
        el("span", { text: "Não foi possível carregar o índice do acervo." }),
        el("button", { type: "button", class: "mgp-btn-secondary mgp-filter-retry", text: "Tentar de novo" }),
      ),
    ),
    el(
      "div",
      { class: "mgp-filter-foot" },
      el(
        "span",
        { class: "mgp-filter-total" },
        el("span", { class: "mgp-filter-count", "aria-live": "polite" }),
        infoButton(),
      ),
      el("button", { type: "button", class: "mgp-btn-tertiary mgp-filter-clear", text: "Limpar filtros" }),
      el("button", { type: "button", class: "mgp-btn-secondary mgp-filter-close", text: "Fechar" }),
    ),
  )
  wire(pop)
  return pop
}

function getPopover(): HTMLElement {
  const existing = document.getElementById(POPOVER_ID)
  if (existing) return existing
  const pop = buildPopover()
  document.body.appendChild(pop)
  return pop
}

// ---------- Render ----------

function fillSelect(sel: HTMLSelectElement, values: (string | number)[], current: string, disabled: boolean) {
  const first = sel.options[0]
  sel.replaceChildren(first)
  for (const v of values) sel.append(el("option", { value: String(v), text: String(v), title: String(v) }))
  sel.value = values.map(String).includes(current) ? current : ""
  sel.disabled = disabled
  // Nome longo: o title mostra o valor escolhido inteiro
  sel.title = disabled ? TEMATICA_NA_TITLE : sel.value
}

function render(pop: HTMLElement) {
  const f = getAcervoFilter()
  const state = f.getState()
  const semTematica = !temClassificacaoTematica(state.acervos)

  for (const b of pop.querySelectorAll<HTMLButtonElement>('.mgp-filter-pill[data-group="situacao"]')) {
    const v = b.dataset.value!
    let on: boolean
    if (v === "todas") on = state.situacoes.length === 0
    else if (v === "vigente+alterada")
      on = state.situacoes.length === 2 && state.situacoes.includes("vigente") && state.situacoes.includes("alterada")
    else on = state.situacoes.includes(v as Situacao)
    b.setAttribute("aria-pressed", on ? "true" : "false")
  }
  for (const b of pop.querySelectorAll<HTMLButtonElement>('.mgp-filter-pill[data-group="acervo"]')) {
    const v = b.dataset.value!
    const on = v === "todos" ? state.acervos.length === 0 : state.acervos.includes(v as AcervoKey)
    b.setAttribute("aria-pressed", on ? "true" : "false")
  }
  pop.querySelector<HTMLElement>(".mgp-filter-na")!.hidden = !semTematica

  const entries = f.entries()
  const count = pop.querySelector<HTMLElement>(".mgp-filter-count")!
  if (!entries) {
    count.textContent = "Carregando o acervo…"
    return
  }
  const { acervos, area, tema, assunto } = state
  fillSelect(pop.querySelector("#mgp-filter-area")!, listAreas(entries, acervos), area, semTematica)
  fillSelect(pop.querySelector("#mgp-filter-tema")!, listTemas(entries, acervos, area), tema, semTematica)
  fillSelect(pop.querySelector("#mgp-filter-assunto")!, listAssuntos(entries, acervos, area, tema), assunto, semTematica)
  fillSelect(pop.querySelector("#mgp-filter-ano")!, listAnos(entries, acervos, area, tema, assunto), state.ano, false)

  const info = pop.querySelector<HTMLButtonElement>(".mgp-filter-info")
  if (info) {
    const text = totalExplanation(entries)
    info.dataset.tooltip = text
    info.setAttribute("aria-label", text)
    info.hidden = false
  }

  const total = f.total() ?? 0
  const n = f.isActive() ? f.matchingCount() ?? total : total
  count.textContent = f.isActive()
    ? `${n.toLocaleString("pt-BR")} de ${total.toLocaleString("pt-BR")} itens no recorte`
    : `${total.toLocaleString("pt-BR")} itens (sem filtro)`
}

function position(pop: HTMLElement, trigger: HTMLElement) {
  const margin = 8
  const r = trigger.getBoundingClientRect()
  const headerBottom = trigger.closest(".mgp-top-header")?.getBoundingClientRect().bottom ?? r.bottom
  pop.style.top = `${Math.round(Math.max(r.bottom, headerBottom) + 6)}px`
  if (window.innerWidth <= 800) {
    pop.style.left = `${margin}px`
    return
  }
  const width = pop.offsetWidth
  const right = Math.min(window.innerWidth - margin, r.right)
  pop.style.left = `${Math.max(margin, Math.round(right - width))}px`
}

// ---------- Eventos ----------

function update(partial: Partial<FilterState>) {
  getAcervoFilter().setState(partial)
}

function wire(pop: HTMLElement) {
  pop.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement
    const f = getAcervoFilter()
    const pill = target.closest<HTMLButtonElement>(".mgp-filter-pill")
    if (pill && !pill.disabled) {
      const { group, value } = pill.dataset
      if (group === "situacao") {
        if (value === "todas") update({ situacoes: [] })
        else if (value === "vigente+alterada") update({ situacoes: ["vigente", "alterada"] })
        else update({ situacoes: toggleSituacao(f.getState(), value as Situacao).situacoes })
      } else if (group === "acervo") {
        if (value === "todos") update({ acervos: [] })
        else update({ acervos: toggleAcervo(f.getState(), value as AcervoKey).acervos })
      }
      return
    }
    if (target.closest(".mgp-filter-close")) return closeFilter()
    if (target.closest(".mgp-filter-clear")) return f.clear()
    if (target.closest(".mgp-filter-retry")) void ensureLoaded(pop)
  })

  pop.addEventListener("change", (ev) => {
    const sel = ev.target as HTMLSelectElement
    if (sel.id === "mgp-filter-area") update({ area: sel.value, tema: "", assunto: "" })
    else if (sel.id === "mgp-filter-tema") update({ tema: sel.value })
    else if (sel.id === "mgp-filter-assunto") update({ assunto: sel.value })
    else if (sel.id === "mgp-filter-ano") update({ ano: sel.value })
  })

  pop.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault()
      ev.stopPropagation()
      return closeFilter()
    }
  })
}

async function ensureLoaded(pop: HTMLElement) {
  const error = pop.querySelector<HTMLElement>(".mgp-filter-error")!
  error.hidden = true
  try {
    await getAcervoFilter().ready(baseDir)
  } catch {
    error.hidden = false
  }
  render(pop)
}

function onOutsidePointer(e: PointerEvent) {
  const pop = document.getElementById(POPOVER_ID)
  const t = e.target as Node
  if (!pop || pop.hidden) return
  if (pop.contains(t) || returnFocusTo?.contains(t)) return
  closeFilter(false)
}

function onResize() {
  const pop = document.getElementById(POPOVER_ID)
  if (pop && !pop.hidden && returnFocusTo?.isConnected) position(pop, returnFocusTo)
}

function onChange() {
  const pop = document.getElementById(POPOVER_ID)
  syncFilterBadge()
  if (pop && !pop.hidden) render(pop)
}

let changeListening = false

export function isFilterOpen(): boolean {
  const pop = document.getElementById(POPOVER_ID)
  return !!pop && !pop.hidden
}

export function openFilter(trigger: HTMLElement | null, siteBase: string) {
  baseDir = siteBase || "."
  returnFocusTo = trigger
  const pop = getPopover()
  pop.hidden = false
  if (trigger) position(pop, trigger)
  trigger?.setAttribute("aria-expanded", "true")
  pop.setAttribute("tabindex", "-1")
  pop.focus({ preventScroll: true })
  document.addEventListener("pointerdown", onOutsidePointer, true)
  window.addEventListener("resize", onResize)
  if (!changeListening) {
    document.addEventListener("mprj:filter-change", onChange)
    changeListening = true
  }
  render(pop)
  void ensureLoaded(pop)
}

export function toggleFilter(trigger: HTMLElement | null, siteBase: string) {
  if (isFilterOpen()) closeFilter()
  else openFilter(trigger, siteBase)
}

export function closeFilter(restoreFocus = true) {
  const pop = document.getElementById(POPOVER_ID)
  if (pop) pop.hidden = true
  document.removeEventListener("pointerdown", onOutsidePointer, true)
  window.removeEventListener("resize", onResize)
  for (const b of document.querySelectorAll(".mgp-filter-trigger")) b.setAttribute("aria-expanded", "false")
  if (restoreFocus && returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true })
  returnFocusTo = null
}
