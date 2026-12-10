// Painel "Meu Acervo" (FEAT-022): aba "Notas e Grifos". Lista os cartões (grifos, com a nota
// ligada, e notas sobre a norma), filtra, edita no lugar, salta até o trecho e exporta.
// Todo texto do usuário entra por textContent/value. Confirmações são sempre no próprio cartão.
// ATENÇÃO (GOTCHAS): ao editar com o iniciar.bat ligado, regrave o notes-panel.inline.ts.
import {
  buildEntries,
  filterEntries,
  groupByNorm,
  type ColorFilter,
  type NoteEntry,
  type NoteGroup,
} from "./notes-model"
import { buildNotesHtml, buildNotesMarkdown, buildNotesPlainText, formatDateBr, notesFileName } from "./notes-export"
import { formatCitationHtml, formatCitationText, type CitationInput } from "./reading-citation"
import {
  MAX_NOTE,
  READING_FOCUS_EVENT,
  askAiAbout,
  centerTop,
  copyRich,
  currentNormTitle,
  removeHighlightIn,
  removeNoteIn,
  saveGeneralNote,
  saveHighlightNote,
  savePendingJump,
  showTip,
} from "./reading-actions"
import { el, icon, noteBox } from "./reading-dom"
import { slugUrl } from "./site-url"
import { PAGE_SIZE, confirmRow, iconButton, pill, searchField, textButton, type PanelCtx } from "./notes-panel-ui"

const COLOR_PILLS: [ColorFilter, string][] = [
  ["all", "Todas"],
  ["yellow", "Amarelo"],
  ["green", "Verde"],
  ["blue", "Azul"],
  ["noted", "Só com nota"],
]
const COLOR_NAME: Record<string, string> = { yellow: "amarelo", green: "verde", blue: "azul" }
const NEW_KEY = "new"

const absoluteUrl = (ctx: PanelCtx, slug: string, hash?: string): string =>
  new URL(slugUrl(ctx.baseDir, slug, hash), window.location.href).href

function scopeOf(ctx: PanelCtx): "page" | "all" {
  if (!ctx.isReading) return "all"
  return ctx.state.scope ?? "page"
}

/** Cartões visíveis com o escopo e os filtros atuais, agrupados por norma. */
function visibleGroups(ctx: PanelCtx): NoteGroup[] {
  const { state } = ctx
  const entries = filterEntries(buildEntries(ctx.store.get()), {
    scope: scopeOf(ctx),
    slug: ctx.slug,
    query: state.query,
    color: state.color,
  })
  const order = new Map<string, number>()
  if (ctx.applied && ctx.applied.slug === ctx.slug) ctx.applied.ids.forEach((id, i) => order.set(id, i))
  return groupByNorm(entries, ctx.slug, order, scopeOf(ctx) !== "all")
}

export function renderNotesTab(pane: HTMLElement, ctx: PanelCtx): void {
  const { state, store } = ctx
  const scope = scopeOf(ctx)
  pane.replaceChildren()
  const drawn = new Set<string>()
  // Edição de um cartão que não existe mais (apagado em outro aparelho): nada a editar
  if (state.edit && state.edit.key !== NEW_KEY && !buildEntries(store.get()).some((e) => e.key === state.edit!.key)) {
    state.edit = null
  }

  // ----- Barra de filtros -----
  const tools = el("div", "mgp-notes-tools")
  if (ctx.isReading) {
    const scopes = el("div", "mgp-notes-pills")
    scopes.setAttribute("role", "group")
    scopes.setAttribute("aria-label", "Onde procurar")
    const setScope = (value: "page" | "all") => {
      state.scope = value
      state.limit = PAGE_SIZE
      ctx.render()
    }
    scopes.appendChild(pill("Nesta página", scope === "page", () => setScope("page"), "scope:page"))
    scopes.appendChild(pill("Todo o acervo", scope === "all", () => setScope("all"), "scope:all"))
    tools.appendChild(scopes)
  }
  tools.appendChild(
    searchField({
      value: state.query,
      label: "Buscar nas notas e grifos",
      placeholder: "Buscar no trecho, na nota ou na norma",
      fk: "notes-search",
      onInput: (value) => {
        state.query = value
        state.limit = PAGE_SIZE
        ctx.drawList?.()
      },
    }),
  )
  const colors = el("div", "mgp-notes-pills")
  colors.setAttribute("role", "group")
  colors.setAttribute("aria-label", "Filtrar por cor do grifo")
  for (const [value, label] of COLOR_PILLS) {
    const p = pill(label, state.color === value, () => {
      state.color = value
      state.limit = PAGE_SIZE
      ctx.render()
    }, `color:${value}`)
    if (value === "yellow" || value === "green" || value === "blue") p.classList.add(`mgp-notes-pill--${value}`)
    colors.appendChild(p)
  }
  tools.appendChild(colors)

  const actions = el("div", "mgp-notes-toolbar")
  if (ctx.isReading) {
    const add = textButton("mgp-btn-tertiary mgp-notes-add", "", () => {
      state.edit = {
        key: NEW_KEY,
        draft: "",
        baseline: "",
        confirmDiscard: false,
        slug: ctx.slug,
        normTitle: currentNormTitle(ctx.slug),
      }
      state.confirmDelete = null
      ctx.render()
    }, "note-new")
    add.appendChild(icon("plus"))
    add.appendChild(el("span", undefined, "Nota sobre esta norma"))
    add.disabled = state.edit !== null
    if (add.disabled) add.title = "Termine a anotação em edição primeiro"
    actions.appendChild(add)
  }
  const exportBtn = textButton("mgp-btn-tertiary mgp-notes-export-toggle", "", () => {
    state.exportOpen = !state.exportOpen
    ctx.render()
  }, "export-toggle")
  exportBtn.appendChild(icon("download"))
  exportBtn.appendChild(el("span", undefined, "Exportar"))
  exportBtn.setAttribute("aria-expanded", state.exportOpen ? "true" : "false")
  actions.appendChild(exportBtn)
  tools.appendChild(actions)

  const exportBox = el("div", "mgp-notes-export")
  exportBox.hidden = !state.exportOpen
  tools.appendChild(exportBox)
  pane.appendChild(tools)

  const list = el("div", "mgp-notes-list")
  pane.appendChild(list)

  // ----- Exportar (usa exatamente o que está listado) -----
  const exportGroups = () =>
    visibleGroups(ctx).map((g) => ({
      normTitle: g.normTitle || g.slug,
      url: absoluteUrl(ctx, g.slug),
      entries: g.entries,
    }))

  const drawExport = (total: number) => {
    exportBtn.disabled = total === 0
    exportBtn.title = total === 0 ? "Nada para exportar com os filtros atuais" : "Exportar as anotações listadas"
    exportBox.replaceChildren()
    if (!state.exportOpen || total === 0) {
      exportBox.hidden = true
      return
    }
    exportBox.hidden = false
    exportBox.appendChild(
      el("p", "mgp-notes-hint", `Exporta ${total} ${total === 1 ? "item listado" : "itens listados"} abaixo.`),
    )
    const row = el("div", "mgp-notes-row-actions mgp-notes-row-actions--start")
    const download = textButton("mgp-btn-secondary", "", () => {
      // Download: o roteador SPA não pode interceptar o link (GOTCHAS) e o tipo genérico evita
      // que o navegador abra o arquivo em vez de baixar.
      const blob = new Blob([buildNotesMarkdown(exportGroups())], { type: "application/octet-stream" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = notesFileName()
      link.hidden = true
      link.dataset.routerIgnore = ""
      link.addEventListener("click", (e) => e.stopPropagation())
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }, "export-md")
    download.appendChild(icon("download"))
    download.appendChild(el("span", undefined, "Baixar Markdown (.md)"))
    const copy = textButton("mgp-btn-secondary", "", () => {
      const groups = exportGroups()
      const at = centerTop(copy.getBoundingClientRect())
      void copyRich(buildNotesHtml(groups), buildNotesPlainText(groups)).then((ok) =>
        showTip(ok ? "Anotações copiadas" : "Não foi possível copiar", at),
      )
    }, "export-copy")
    copy.appendChild(icon("copy"))
    copy.appendChild(el("span", undefined, "Copiar para Word / MGP"))
    row.append(download, copy)
    exportBox.appendChild(row)
  }

  // ----- Gravação -----
  const stamp = () => new Date().toISOString()

  const commitEdit = (entry: NoteEntry | null) => {
    const edit = state.edit
    if (!edit) return
    const noteText = edit.draft
    state.edit = null
    const now = stamp()
    store.update((d) => {
      if (!entry) saveGeneralNote(d, { slug: edit.slug ?? ctx.slug, normTitle: edit.normTitle ?? "" }, noteText, now)
      else if (entry.kind === "highlight") saveHighlightNote(d, entry.key, noteText, now)
      else saveGeneralNote(d, { id: entry.key, slug: entry.slug, normTitle: entry.normTitle }, noteText, now)
    })
    ctx.render()
  }

  const cancelEdit = () => {
    const edit = state.edit
    if (!edit) return
    if (edit.draft !== edit.baseline && !edit.confirmDiscard) {
      edit.confirmDiscard = true
    } else {
      state.edit = null
    }
    ctx.render()
  }

  const removeEntry = (entry: NoteEntry) => {
    const now = stamp()
    state.confirmDelete = null
    if (state.edit?.key === entry.key) state.edit = null
    store.update((d) => {
      if (entry.kind === "highlight") removeHighlightIn(d, entry.key, now)
      else removeNoteIn(d, entry.key, now)
    })
    ctx.render()
  }

  const goTo = (entry: NoteEntry) => {
    if (entry.slug === ctx.slug) {
      ctx.closeIfOverlay()
      document.dispatchEvent(new CustomEvent(READING_FOCUS_EVENT, { detail: { id: entry.key } }))
      return
    }
    savePendingJump(entry.slug, entry.key)
    ctx.closeIfOverlay()
    window.spaNavigate(new URL(slugUrl(ctx.baseDir, entry.slug), window.location.href))
  }

  const cite = (entry: NoteEntry, anchor: HTMLElement) => {
    const input: CitationInput = {
      quote: entry.quote,
      reference: entry.normTitle || entry.slug,
      articleLabel: entry.articleLabel,
      articleAnchor: entry.articleId,
      url: absoluteUrl(ctx, entry.slug),
    }
    const at = centerTop(anchor.getBoundingClientRect())
    void copyRich(formatCitationHtml(input), formatCitationText(input)).then((ok) =>
      showTip(ok ? "Citação copiada" : "Não foi possível copiar", at),
    )
  }

  // ----- Cartões -----
  const editor = (entry: NoteEntry | null): HTMLElement => {
    const edit = state.edit!
    const box = el("div", "mgp-notes-editor")
    if (edit.confirmDiscard) {
      box.appendChild(
        confirmRow({
          question: "Descartar o que você escreveu?",
          yes: "Descartar",
          no: "Continuar editando",
          fk: "edit-keep",
          onYes: () => {
            state.edit = null
            ctx.render()
          },
          onNo: () => {
            edit.confirmDiscard = false
            ctx.render()
          },
        }),
      )
      return box
    }
    const area = el("textarea", "mgp-input mgp-notes-textarea")
    area.rows = 4
    area.maxLength = MAX_NOTE
    area.placeholder = entry?.kind === "highlight" ? "Escreva sua anotação sobre o trecho…" : "Escreva sua anotação sobre a norma…"
    area.setAttribute("aria-label", "Anotação pessoal")
    area.value = edit.draft
    area.dataset.fk = "edit-area"
    area.addEventListener("input", () => {
      edit.draft = area.value
    })
    area.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        commitEdit(entry)
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        cancelEdit()
      }
    })
    box.appendChild(area)
    const row = el("div", "mgp-notes-row-actions")
    row.appendChild(textButton("mgp-btn-secondary", "Cancelar", cancelEdit))
    const save = textButton("mgp-btn-primary", "Salvar", () => commitEdit(entry))
    save.title = "Salvar anotação (Ctrl+Enter)"
    row.appendChild(save)
    box.appendChild(row)
    return box
  }

  const card = (entry: NoteEntry): HTMLElement => {
    const node = el("div", `mgp-notes-card mgp-notes-card--${entry.kind === "highlight" ? entry.color : "general"}`)
    const isHighlight = entry.kind === "highlight"
    const meta = el("div", "mgp-notes-card-meta")
    const parts: string[] = []
    if (isHighlight) parts.push(`Grifo ${COLOR_NAME[entry.color ?? "yellow"]}`)
    else parts.push(entry.quote ? "Nota (grifo removido)" : "Nota sobre a norma")
    if (entry.articleLabel) parts.push(entry.articleLabel)
    const date = formatDateBr(entry.createdAt)
    if (date) parts.push(date)
    meta.appendChild(el("span", "mgp-notes-card-meta-text", parts.join(" · ")))
    if (isHighlight && entry.note) {
      const flag = el("span", "mgp-notes-card-flag")
      flag.title = "Grifo com anotação"
      flag.setAttribute("role", "img")
      flag.setAttribute("aria-label", "Com anotação")
      flag.appendChild(icon("sticky"))
      meta.appendChild(flag)
    }
    node.appendChild(meta)

    const missing =
      isHighlight && entry.slug === ctx.slug && ctx.applied?.slug === ctx.slug && !ctx.applied.ids.includes(entry.key)
    if (missing) {
      node.appendChild(el("p", "mgp-notes-hint", "Trecho não localizado nesta versão da norma (o registro foi mantido)."))
    }
    if (entry.quote) node.appendChild(el("p", "mgp-notes-card-quote", entry.quote))

    const editing = state.edit?.key === entry.key
    if (editing) {
      node.appendChild(editor(entry))
      return node
    }
    if (entry.note) node.appendChild(noteBox(entry.note, "mgp-notes-card-note"))

    if (state.confirmDelete === entry.key) {
      node.appendChild(
        confirmRow({
          question: isHighlight ? "Excluir o grifo e a anotação? Isso não pode ser desfeito." : "Excluir esta anotação? Isso não pode ser desfeito.",
          yes: "Excluir",
          no: "Manter",
          fk: `keep:${entry.key}`,
          onYes: () => removeEntry(entry),
          onNo: () => {
            state.confirmDelete = null
            ctx.render()
          },
        }),
      )
      return node
    }

    const row = el("div", "mgp-notes-card-actions")
    const busy = state.edit !== null
    if (isHighlight) {
      row.appendChild(iconButton("goto", "Ir para o trecho", () => goTo(entry), `goto:${entry.key}`))
    }
    const editBtn = iconButton("note", entry.note ? "Editar anotação" : "Adicionar anotação", () => {
      state.edit = { key: entry.key, draft: entry.note, baseline: entry.note, confirmDiscard: false }
      state.confirmDelete = null
      ctx.render()
    }, `edit:${entry.key}`)
    editBtn.disabled = busy
    if (busy) editBtn.title = "Termine a anotação em edição primeiro"
    row.appendChild(editBtn)
    if (entry.quote) {
      const citeBtn = iconButton("quote", "Copiar citação com a referência da norma", () => cite(entry, citeBtn), `cite:${entry.key}`)
      row.appendChild(citeBtn)
      row.appendChild(
        iconButton("ai", "Perguntar à IA sobre o trecho", () => {
          ctx.closeIfOverlay()
          askAiAbout({
            quote: entry.quote,
            normTitle: entry.normTitle || entry.slug,
            slug: entry.slug,
            articleLabel: entry.articleLabel,
            articleId: entry.articleId,
          })
        }, `ai:${entry.key}`),
      )
    }
    const del = iconButton("trash", isHighlight ? "Excluir grifo" : "Excluir anotação", () => {
      // Sem anotação não há o que perder além do grifo: exclui direto; com anotação, confirma
      if (isHighlight && !entry.note) {
        removeEntry(entry)
        return
      }
      state.confirmDelete = entry.key
      ctx.render()
    }, `del:${entry.key}`)
    del.classList.add("mgp-notes-card-del")
    row.appendChild(del)
    node.appendChild(row)
    return node
  }

  // ----- Lista -----
  const drawList = () => {
    const groups = visibleGroups(ctx)
    const total = groups.reduce((sum, g) => sum + g.entries.length, 0)
    drawExport(total)
    list.replaceChildren()
    drawn.clear()

    if (state.edit?.key === NEW_KEY) {
      const here = (state.edit.slug ?? ctx.slug) === ctx.slug
      const fresh = el("div", "mgp-notes-card mgp-notes-card--general")
      fresh.appendChild(
        el("div", "mgp-notes-card-meta", here ? "Nova nota sobre esta norma" : `Nova nota sobre ${state.edit.normTitle || "a norma anterior"}`),
      )
      fresh.appendChild(editor(null))
      list.appendChild(fresh)
    } else if (state.edit) {
      // Cartão em edição escondido pelo escopo, pelos filtros ou além do "Mostrar mais": aparece
      // no topo para não se perder (e não é desenhado de novo na lista)
      const key = state.edit.key
      const flat = groups.flatMap((g) => g.entries)
      const index = flat.findIndex((e) => e.key === key)
      if (index < 0 || index >= state.limit) {
        const hidden = buildEntries(store.get()).find((e) => e.key === key)
        if (hidden) {
          list.appendChild(card(hidden))
          drawn.add(key)
        }
      }
    }

    if (total === 0) {
      const filtered = state.query.trim() !== "" || state.color !== "all"
      const empty = el("div", "mgp-notes-empty")
      empty.appendChild(
        el(
          "p",
          undefined,
          filtered
            ? "Nada encontrado com esses filtros."
            : scope === "page"
              ? "Você ainda não tem grifos nem notas nesta página."
              : "Você ainda não tem grifos nem notas.",
        ),
      )
      if (!filtered) {
        empty.appendChild(
          el("p", "mgp-notes-hint", "Selecione um trecho de uma norma para grifar ou anotar; tudo aparece aqui."),
        )
      }
      list.appendChild(empty)
      return
    }

    const count = el("p", "mgp-notes-count", `${total} ${total === 1 ? "item" : "itens"}`)
    count.setAttribute("role", "status")
    list.appendChild(count)

    let shown = 0
    for (const group of groups) {
      if (shown >= state.limit) break
      if (scope === "all") {
        const head = el("div", "mgp-notes-group-head")
        const link = el("a", "mgp-notes-group-link", group.normTitle || group.slug)
        link.href = slugUrl(ctx.baseDir, group.slug)
        link.addEventListener("click", () => ctx.closeIfOverlay())
        if (group.slug === ctx.slug) {
          // Norma aberta na tela: só destaque no título (a lista não muda de ordem nem de rolagem)
          head.classList.add("is-current")
          link.setAttribute("aria-current", "page")
          link.title = "Norma aberta na tela"
        }
        head.appendChild(link)
        head.appendChild(el("span", "mgp-notes-group-count", String(group.entries.length)))
        list.appendChild(head)
      }
      for (const entry of group.entries) {
        if (shown >= state.limit) break
        if (!drawn.has(entry.key)) list.appendChild(card(entry))
        shown++
      }
    }
    if (total > shown) {
      const more = textButton("mgp-btn-secondary mgp-notes-more", `Mostrar mais (${total - shown} restantes)`, () => {
        state.limit += PAGE_SIZE
        ctx.render()
      }, "more")
      list.appendChild(more)
    }
  }

  ctx.drawList = drawList
  drawList()
}
