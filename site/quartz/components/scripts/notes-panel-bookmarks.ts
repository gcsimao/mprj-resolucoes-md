// Painel "Meu Acervo" (FEAT-022): aba "Favoritos". Normas favoritadas agrupadas por pasta
// (Dossiê), com busca, filtro de pasta, mover, remover, renomear e excluir pasta. Tudo no lugar:
// sem prompt()/confirm() nativos. Texto do usuário entra por textContent/value.
// ATENÇÃO (GOTCHAS): ao editar com o iniciar.bat ligado, regrave o notes-panel.inline.ts.
import { MAX_FOLDER_NAME } from "./user-data-store"
import {
  ALL_FOLDERS,
  clearFolder,
  collectionLabel,
  filterBookmarks,
  folderKey,
  groupBookmarks,
  listBookmarks,
  listFolders,
  moveBookmark,
  removeBookmark,
  renameFolder,
  validFolderFilter,
  type BookmarkEntry,
  type BookmarkGroup,
} from "./notes-model"
import { el, icon } from "./reading-dom"
import { slugUrl } from "./site-url"
import { confirmRow, folderPicker, iconButton, searchField, textButton, type PanelCtx } from "./notes-panel-ui"

export function renderBookmarksTab(pane: HTMLElement, ctx: PanelCtx): void {
  const { state, store } = ctx
  pane.replaceChildren()
  // O filtro de pasta acompanha as pastas que existem agora (ex.: pasta apagada em outro aparelho)
  state.bmFolder = validFolderFilter(store.get(), state.bmFolder)
  let folders = listFolders(store.get())
  let all = listBookmarks(store.get())

  // ----- Busca e filtro de pasta -----
  const tools = el("div", "mgp-notes-tools")
  tools.appendChild(
    searchField({
      value: state.bmQuery,
      label: "Buscar nos favoritos",
      placeholder: "Buscar por norma ou pasta",
      fk: "bm-search",
      onInput: (value) => {
        state.bmQuery = value
        ctx.drawList?.()
      },
    }),
  )
  if (folders.length > 0) {
    const select = el("select", "mgp-select mgp-notes-folder-filter")
    select.setAttribute("aria-label", "Filtrar por pasta")
    select.dataset.fk = "bm-folder"
    const add = (value: string, label: string) => {
      const option = el("option", undefined, label)
      option.value = value
      option.selected = value === state.bmFolder
      select.appendChild(option)
    }
    add(ALL_FOLDERS, "Todas as pastas")
    for (const name of folders) add(name, name)
    if (all.some((b) => !b.folder)) add("", "Sem pasta")
    select.addEventListener("change", () => {
      state.bmFolder = select.value
      ctx.render()
    })
    tools.appendChild(select)
  }
  pane.appendChild(tools)

  const list = el("div", "mgp-notes-list")
  pane.appendChild(list)

  const stamp = () => new Date().toISOString()

  // ----- Pastas -----
  const commitRename = (group: BookmarkGroup) => {
    const edit = state.folderEdit
    if (!edit) return
    const target = edit.draft.replace(/\s+/g, " ").trim()
    state.folderEdit = null
    if (target && target !== group.folder) {
      const wasFiltered = state.bmFolder !== ALL_FOLDERS && folderKey(state.bmFolder) === folderKey(group.folder)
      const now = stamp()
      store.update((d) => {
        renameFolder(d, group.folder, target, now)
      })
      // O filtro segue a pasta renomeada (nunca fica preso num nome que deixou de existir)
      if (wasFiltered) state.bmFolder = validFolderFilter(store.get(), target)
    }
    ctx.render()
  }

  const removeFolder = (group: BookmarkGroup) => {
    const wasFiltered = state.bmFolder !== ALL_FOLDERS && folderKey(state.bmFolder) === folderKey(group.folder)
    state.folderConfirm = null
    const now = stamp()
    store.update((d) => {
      clearFolder(d, group.folder, now)
    })
    if (wasFiltered) state.bmFolder = ALL_FOLDERS
    ctx.render()
  }

  const folderHead = (group: BookmarkGroup): HTMLElement => {
    const key = folderKey(group.folder)
    const head = el("div", "mgp-notes-group-head mgp-notes-folder-head")
    if (group.folder && state.folderEdit?.key === key) {
      const edit = state.folderEdit
      const input = el("input", "mgp-input mgp-folder-input")
      input.type = "text"
      input.maxLength = MAX_FOLDER_NAME
      input.value = edit.draft
      input.setAttribute("aria-label", "Novo nome da pasta")
      input.dataset.fk = "folder-name"
      input.addEventListener("input", () => {
        edit.draft = input.value
      })
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commitRename(group)
        } else if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          state.folderEdit = null
          ctx.render()
        }
      })
      const row = el("div", "mgp-notes-row-actions")
      row.appendChild(
        textButton("mgp-btn-secondary", "Cancelar", () => {
          state.folderEdit = null
          ctx.render()
        }),
      )
      row.appendChild(textButton("mgp-btn-primary", "Salvar", () => commitRename(group)))
      head.classList.add("is-editing")
      head.append(input, row)
      return head
    }
    const title = el("span", "mgp-notes-folder-name")
    title.appendChild(icon(group.folder ? "folder" : "star"))
    title.appendChild(el("span", undefined, group.folder || "Sem pasta"))
    head.appendChild(title)
    head.appendChild(el("span", "mgp-notes-group-count", String(group.items.length)))
    if (group.folder) {
      const tools = el("span", "mgp-notes-folder-tools")
      tools.appendChild(
        iconButton("note", `Renomear a pasta ${group.folder}`, () => {
          state.folderEdit = { key, draft: group.folder }
          state.folderConfirm = null
          state.bmMove = null
          ctx.render()
        }, `folder-rename:${key}`),
      )
      tools.appendChild(
        iconButton("trash", `Excluir a pasta ${group.folder}`, () => {
          state.folderConfirm = key
          state.folderEdit = null
          state.bmMove = null
          ctx.render()
        }, `folder-del:${key}`),
      )
      head.appendChild(tools)
    }
    return head
  }

  // ----- Itens -----
  const item = (b: BookmarkEntry): HTMLElement => {
    const node = el("div", "mgp-notes-bm")
    const main = el("div", "mgp-notes-bm-main")
    const link = el("a", "mgp-notes-bm-link", b.normTitle)
    link.href = slugUrl(ctx.baseDir, b.slug)
    link.addEventListener("click", () => ctx.closeIfOverlay())
    if (b.slug === ctx.slug) link.setAttribute("aria-current", "page")
    main.appendChild(link)
    const label = collectionLabel(b.colecao)
    if (label) main.appendChild(el("span", "mgp-notes-bm-badge", label))
    node.appendChild(main)

    const tools = el("div", "mgp-notes-bm-tools")
    const moving = state.bmMove === b.slug
    const move = iconButton("folder", `Mover ${b.normTitle} de pasta`, () => {
      state.bmMove = moving ? null : b.slug
      state.folderEdit = null
      state.folderConfirm = null
      ctx.render()
    }, `bm-move:${b.slug}`)
    move.setAttribute("aria-expanded", moving ? "true" : "false")
    tools.appendChild(move)
    tools.appendChild(
      iconButton("trash", `Remover ${b.normTitle} dos favoritos`, () => {
        const now = stamp()
        if (state.bmMove === b.slug) state.bmMove = null
        store.update((d) => {
          removeBookmark(d, b.slug, now)
        })
        ctx.render()
      }, `bm-del:${b.slug}`),
    )
    node.appendChild(tools)

    if (moving) {
      node.appendChild(
        folderPicker({
          folders,
          current: b.folder,
          maxLength: MAX_FOLDER_NAME,
          onPick: (folder) => {
            const now = stamp()
            state.bmMove = null
            store.update((d) => {
              moveBookmark(d, b.slug, folder, now)
            })
            ctx.render()
          },
          onCancel: () => {
            state.bmMove = null
            ctx.render()
          },
        }),
      )
    }
    return node
  }

  // ----- Lista -----
  const drawList = () => {
    // Relê os dados: esta função também roda sozinha (busca em foco + mudança vinda de fora)
    folders = listFolders(store.get())
    all = listBookmarks(store.get())
    list.replaceChildren()
    if (all.length === 0) {
      const empty = el("div", "mgp-notes-empty")
      empty.appendChild(el("p", undefined, "Você ainda não tem favoritos."))
      empty.appendChild(
        el("p", "mgp-notes-hint", "Abra uma norma e clique na estrela ao lado da situação para guardá-la aqui."),
      )
      list.appendChild(empty)
      return
    }
    const shown = filterBookmarks(all, state.bmQuery, state.bmFolder)
    if (shown.length === 0) {
      const empty = el("div", "mgp-notes-empty")
      empty.appendChild(el("p", undefined, "Nenhum favorito encontrado com esses filtros."))
      list.appendChild(empty)
      return
    }
    const count = el("p", "mgp-notes-count", `${shown.length} ${shown.length === 1 ? "favorito" : "favoritos"}`)
    count.setAttribute("role", "status")
    list.appendChild(count)
    for (const group of groupBookmarks(shown)) {
      list.appendChild(folderHead(group))
      if (group.folder && state.folderConfirm === folderKey(group.folder)) {
        list.appendChild(
          confirmRow({
            question: `Excluir a pasta “${group.folder}”? Os favoritos dela continuam guardados, em “Sem pasta”.`,
            yes: "Excluir pasta",
            no: "Manter",
            fk: "folder-keep",
            onYes: () => removeFolder(group),
            onNo: () => {
              state.folderConfirm = null
              ctx.render()
            },
          }),
        )
      }
      for (const b of group.items) list.appendChild(item(b))
    }
  }

  ctx.drawList = drawList
  drawList()
}
