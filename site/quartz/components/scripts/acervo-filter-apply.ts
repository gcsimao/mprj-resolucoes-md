// Aplicação do Filtro Global do Acervo na página (FEAT-014):
//  - faixa de filtros ativos no topo de .center;
//  - Explorer: itens com 0 normas no recorte ficam esmaecidos (continuam clicáveis);
//  - norma fora do recorte: corpo escondido + aviso com "Exibir mesmo assim" / "Limpar filtro";
//  - índices: linhas de norma fora do recorte escondidas (data-global-filter-hidden, AND com o "/"),
//    linhas de resumo com 0 esmaecidas, aviso quando a página inteira fica de fora.
// Ao terminar dispara `mprj:global-filter-applied` (o PageFind recalcula seções e contador).
import { ACERVO_LABELS, isNormSlug, normalizeSlug } from "./acervo-filter"
import { AcervoFilterApi, getAcervoFilter } from "./acervo-filter-engine"

const HIDDEN_ATTR = "globalFilterHidden" // data-global-filter-hidden
const DIM_CLASS = "mgp-filter-dimmed"
const DIM_TITLE = "Fora do filtro ativo"

const STATUS_LABEL: Record<string, string> = {
  vigente: "Vigente",
  alterada: "Alterada",
  exaurida: "Exaurida",
  revogada: "Revogada",
}

/** Slug cuja exibição foi liberada só nesta visita ("Exibir mesmo assim"). */
let shownAnyway: string | null = null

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

const currentSlug = () => normalizeSlug(document.body.dataset.slug || "index")
const siteBase = () => document.querySelector<HTMLElement>(".mgp-top-header")?.dataset.baseUrl || "."

function hide(node: Element | null) {
  if (node instanceof HTMLElement) node.dataset[HIDDEN_ATTR] = "true"
}

function dim(node: Element | null) {
  if (!(node instanceof HTMLElement)) return
  node.classList.add(DIM_CLASS)
  if (!node.title) {
    node.title = DIM_TITLE
    node.dataset.mgpDimTitle = "1"
  } else if (node.dataset.mgpDimOrigTitle === undefined) {
    // Item que já tem dica (nome completo da norma no menu): as duas informações convivem
    node.dataset.mgpDimOrigTitle = node.title
    node.title = `${node.title} — ${DIM_TITLE}`
  }
}

/** Desfaz tudo o que este módulo marcou (antes de reaplicar ou ao limpar o filtro). */
function restoreAll(scope: Element = document.documentElement) {
  scope.querySelectorAll<HTMLElement>("[data-global-filter-hidden]").forEach((n) => delete n.dataset[HIDDEN_ATTR])
  scope.querySelectorAll<HTMLElement>(`.${DIM_CLASS}`).forEach((n) => {
    n.classList.remove(DIM_CLASS)
    if (n.dataset.mgpDimTitle) {
      n.removeAttribute("title")
      delete n.dataset.mgpDimTitle
    }
    if (n.dataset.mgpDimOrigTitle !== undefined) {
      n.title = n.dataset.mgpDimOrigTitle
      delete n.dataset.mgpDimOrigTitle
    }
  })
  scope
    .querySelectorAll(".mgp-filter-excluded, .mgp-filter-empty-page, .mgp-filter-empty-note")
    .forEach((n) => n.remove())
}

function chipNodes(f: AcervoFilterApi, removable: boolean): HTMLElement[] {
  return f.chips().map((chip) =>
    removable
      ? el(
          "button",
          { type: "button", class: "mgp-filter-chip", "data-chip": chip.key, "aria-label": `Remover filtro ${chip.label}` },
          el("span", { text: chip.label }),
          el("span", { class: "mgp-filter-chip-x", "aria-hidden": "true", text: "×" }),
        )
      : el("span", { class: "mgp-filter-chip mgp-filter-chip--static", text: chip.label }),
  )
}

function clearButton(label: string, cls: string): HTMLButtonElement {
  const b = el("button", { type: "button", class: cls, text: label })
  b.addEventListener("click", () => getAcervoFilter().clear())
  return b
}

// ---------- Faixa de filtros ativos ----------

function renderBar(f: AcervoFilterApi) {
  document.querySelectorAll(".mgp-active-filter-bar").forEach((n) => n.remove())
  if (!f.isActive()) return
  const center = document.querySelector(".page > #quartz-body > .center")
  if (!center) return
  const n = f.matchingCount()
  const count = el("span", {
    class: "mgp-active-filter-count",
    text: n === null ? "Carregando o recorte…" : `${n.toLocaleString("pt-BR")} ${n === 1 ? "norma" : "normas"} no recorte`,
  })
  const adjust = el("button", { type: "button", class: "mgp-btn-tertiary", text: "Ajustar" })
  adjust.addEventListener("click", () => document.querySelector<HTMLButtonElement>(".mgp-filter-trigger")?.click())
  const bar = el(
    "div",
    { class: "mgp-active-filter-bar", role: "region", "aria-label": "Filtro do acervo ativo" },
    el("span", { class: "mgp-active-filter-label", text: "Filtro ativo:" }),
    el("div", { class: "mgp-active-filter-chips" }, ...chipNodes(f, true)),
    count,
    el("div", { class: "mgp-active-filter-actions" }, adjust, clearButton("Limpar tudo", "mgp-btn-tertiary")),
  )
  bar.addEventListener("click", (ev) => {
    const chipBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".mgp-filter-chip[data-chip]")
    if (!chipBtn) return
    const chip = f.chips().find((c) => c.key === chipBtn.dataset.chip)
    if (chip) f.setState(chip.without(f.getState()))
  })
  center.prepend(bar)
}

// ---------- Explorer ----------

/** Esmaece, dentro de `root`, os itens do menu sem nenhuma norma no recorte do filtro. */
function dimExplorerLinks(f: AcervoFilterApi, root: Element) {
  if (!f.isActive() || !f.isLoaded()) return
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[data-for]")) {
    const n = f.countForSlug(a.dataset.for || "")
    if (n !== 0) continue
    dim(a)
    dim(a.closest(".folder-container"))
  }
}

function applyExplorer(f: AcervoFilterApi) {
  const ul = document.querySelector(".explorer-ul")
  if (!ul) return
  restoreAll(ul)
  dimExplorerLinks(f, ul)
}

// ---------- Norma individual ----------

function applyNormPage(f: AcervoFilterApi, slug: string) {
  if (f.matchesSlug(slug) !== false || shownAnyway === slug) return
  const article = document.querySelector(".page > #quartz-body > .center article")
  if (!article) return
  hide(article)
  hide(document.querySelector(".mgp-page-find--norm"))
  hide(document.getElementById("clean-view-bar"))
  hide(document.querySelector(".page > #quartz-body > .sidebar.right .toc"))
  document.documentElement.classList.add("mgp-norm-excluded")

  const entry = f.entryFor(slug)
  const showBtn = el("button", { type: "button", class: "mgp-btn-primary", text: "Exibir mesmo assim" })
  showBtn.addEventListener("click", () => {
    shownAnyway = slug
    applyPage()
  })
  const meta = el("div", { class: "mgp-filter-excluded-meta" })
  if (entry) {
    meta.append(el("strong", { text: entry.titulo }))
    meta.append(el("span", { class: "mgp-filter-excluded-acervo", text: ACERVO_LABELS[entry.acervo] }))
    meta.append(
      entry.status
        ? el("span", { class: `res-status-badge res-status-${entry.status}`, text: STATUS_LABEL[entry.status] })
        : el("span", { class: "mgp-filter-badge-neutral", text: "Legislação" }),
    )
  }
  const callout = el(
    "section",
    { class: "mgp-filter-excluded", role: "region", "aria-labelledby": "mgp-filter-excluded-title" },
    el("h2", { id: "mgp-filter-excluded-title", class: "mgp-filter-excluded-title", text: "Esta norma não está incluída no filtro ativo" }),
    meta,
    el(
      "div",
      { class: "mgp-filter-excluded-why" },
      el("span", { text: "Filtro ativo:" }),
      el("div", { class: "mgp-active-filter-chips" }, ...chipNodes(f, false)),
    ),
    el("div", { class: "mgp-filter-excluded-actions" }, showBtn, clearButton("Limpar filtro", "mgp-btn-secondary")),
  )
  article.before(callout)
}

// ---------- Índices e listagens ----------

function rowTargetSlug(row: Element, root: string): string | null {
  const a = row.querySelector<HTMLAnchorElement>("a[data-slug]") ?? row.querySelector<HTMLAnchorElement>("a.internal[href]")
  if (!a) return null
  if (a.dataset.slug) return normalizeSlug(a.dataset.slug)
  // Páginas de tag: links sem data-slug → caminho relativo à raiz do site
  try {
    const path = decodeURIComponent(new URL(a.getAttribute("href")!, window.location.href).pathname)
    return path.startsWith(root) ? normalizeSlug(path.slice(root.length)) : null
  } catch {
    return null
  }
}

function applyIndexPage(f: AcervoFilterApi, slug: string) {
  const article = document.querySelector<HTMLElement>(".page > #quartz-body > .center article")
  if (!article) return
  const root = decodeURIComponent(new URL(`${siteBase().replace(/\/+$/, "")}/`, window.location.href).pathname)
  const rows = [
    ...article.querySelectorAll<HTMLElement>("tbody tr"),
    ...article.querySelectorAll<HTMLElement>("li"),
    ...document.querySelectorAll<HTMLElement>(".center .page-listing li.section-li"),
  ].filter((r) => !r.closest(".callout, .mgp-page-find, .mgp-norma-header, .mgp-active-filter-bar"))

  let normRows = 0
  let normVisible = 0
  let summaryRows = 0
  let summaryPositive = 0
  for (const row of rows) {
    // li com tabela/lista dentro (estrutura) não é item; o item de etiqueta (section-li) traz a lista de tags dentro
    if (row.tagName === "LI" && !row.classList.contains("section-li") && row.querySelector("li, table")) continue
    const target = rowTargetSlug(row, root)
    if (!target) continue
    if (isNormSlug(target)) {
      const m = f.matchesSlug(target)
      if (m === null) continue
      normRows++
      if (m) normVisible++
      else hide(row)
    } else {
      const n = f.countForSlug(target)
      if (n === null) continue
      summaryRows++
      if (n > 0) summaryPositive++
      else dim(row)
    }
  }

  const pageCount = f.countForSlug(slug)
  const pageEmpty =
    pageCount === 0 ||
    (normRows > 0 && normVisible === 0 && summaryPositive === 0) ||
    (normRows === 0 && summaryRows > 0 && summaryPositive === 0)
  if (pageEmpty) {
    const note = el(
      "div",
      { class: "mgp-filter-empty-page", role: "status" },
      el("p", { text: "Nenhuma norma desta página está incluída no filtro ativo." }),
      clearButton("Limpar filtro", "mgp-btn-secondary"),
    )
    // Fora do resumo por ano recolhível (páginas-raiz), senão o aviso some dentro do <details> fechado
    const firstTable =
      [...article.querySelectorAll(".table-container")].find((t) => !t.closest("details.mgp-year-summary")) ?? null
    if (firstTable) firstTable.before(note)
    else article.prepend(note)
  }

  // Sem PageFind (Home): tabela que fica sem linha visível dá lugar a uma nota curta
  if (!document.querySelector(".mgp-page-find--index")) {
    for (const box of article.querySelectorAll<HTMLElement>(".table-container")) {
      const trs = [...box.querySelectorAll<HTMLElement>("tbody tr")]
      if (trs.length === 0 || !trs.every((tr) => tr.dataset[HIDDEN_ATTR] === "true")) continue
      hide(box)
      box.after(el("p", { class: "mgp-filter-empty-note", text: "Nenhum item deste bloco no filtro ativo." }))
    }
  }
}

// ---------- Orquestração ----------

function applyPage() {
  const f = getAcervoFilter()
  restoreAll(document.querySelector(".page > #quartz-body > .center") ?? document.documentElement)
  document.querySelector(".page > #quartz-body > .sidebar.right")?.querySelectorAll<HTMLElement>("[data-global-filter-hidden]").forEach((n) => delete n.dataset[HIDDEN_ATTR])
  document.documentElement.classList.remove("mgp-norm-excluded")
  const on = f.isActive() && f.isLoaded()
  document.documentElement.classList.toggle("mgp-global-filter-on", on)
  if (on) {
    const slug = currentSlug()
    if (isNormSlug(slug)) applyNormPage(f, slug)
    else if (slug !== "404") applyIndexPage(f, slug)
  }
  document.dispatchEvent(new CustomEvent("mprj:global-filter-applied", { detail: {} }))
}

export function applyGlobalFilter() {
  const f = getAcervoFilter()
  renderBar(f)
  applyExplorer(f)
  applyPage()
}

/** Liga a aplicação nesta página (chamado no `nav`). */
export function setupGlobalFilter() {
  const f = getAcervoFilter()
  if (shownAnyway !== currentSlug()) shownAnyway = null

  const onChange = () => applyGlobalFilter()
  document.addEventListener("mprj:filter-change", onChange)
  window.addCleanup(() => document.removeEventListener("mprj:filter-change", onChange))

  // Pasta do menu aberta pela primeira vez (montagem sob demanda, inclusive na cópia do popover
  // "Sumário do Acervo"): os filhos recém-criados entram já esmaecidos quando o filtro está ativo
  const onMaterialized = (ev: Event) => {
    const root = (ev as CustomEvent<{ root?: Element }>).detail?.root
    if (root instanceof Element) dimExplorerLinks(getAcervoFilter(), root)
  }
  document.addEventListener("mprj:explorer-materialized", onMaterialized)
  window.addCleanup(() => document.removeEventListener("mprj:explorer-materialized", onMaterialized))

  // Explorer é montado por JS de forma assíncrona a cada navegação: reaplica quando ele muda
  const ul = document.querySelector(".explorer-ul")
  if (ul) {
    let frame = 0
    const obs = new MutationObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        obs.disconnect()
        applyExplorer(f)
        obs.observe(ul, { childList: true, subtree: true })
      })
    })
    obs.observe(ul, { childList: true, subtree: true })
    window.addCleanup(() => {
      obs.disconnect()
      if (frame) cancelAnimationFrame(frame)
    })
  }

  applyGlobalFilter()
  // Página aberta com filtro já salvo: carrega o índice sozinho (cache compartilhado) e reaplica
  if (f.isActive() && !f.isLoaded()) void f.ready(siteBase()).catch(() => undefined)
}
