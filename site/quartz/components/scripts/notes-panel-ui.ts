// Painel "Meu Acervo" (FEAT-022): estado da interface e pecinhas de DOM comuns às duas abas e à
// estrela de favoritar. Todo texto do usuário entra por textContent/value (nunca innerHTML).
// ATENÇÃO (GOTCHAS): ao editar com o iniciar.bat ligado, regrave o notes-panel.inline.ts.
import { type UserDataStore } from "./user-data-store"
import { type ColorFilter } from "./notes-model"
import { button, el, icon, type IconName } from "./reading-dom"

export type PanelTab = "notes" | "bookmarks"

export interface NoteEdit {
  /** Chave do cartão em edição; "new" = nota nova sobre a norma. */
  key: string
  draft: string
  baseline: string
  confirmDiscard: boolean
  /** Só na nota nova: a norma a que ela pertence (o usuário pode navegar antes de salvar). */
  slug?: string
  normTitle?: string
}

/** Estado da interface: vive no módulo e sobrevive à navegação (o painel é redesenhado a cada página). */
export interface PanelState {
  open: boolean
  tab: PanelTab
  /** null = automático (Nesta página numa norma; Todo o acervo fora dela). */
  scope: "page" | "all" | null
  query: string
  color: ColorFilter
  limit: number
  exportOpen: boolean
  edit: NoteEdit | null
  confirmDelete: string | null
  bmQuery: string
  bmFolder: string
  /** Slug do favorito com o seletor de pasta aberto. */
  bmMove: string | null
  folderEdit: { key: string; draft: string } | null
  folderConfirm: string | null
}

export interface PanelCtx {
  store: UserDataStore
  state: PanelState
  /** Slug da página aberta ("" quando não há). */
  slug: string
  isReading: boolean
  baseDir: string
  /** Grifos desenhados na página aberta, na ordem do texto (avisado pela barra de leitura). */
  applied: { slug: string; ids: string[] } | null
  /** Redesenha a aba ativa inteira, devolvendo o foco ao mesmo controle. */
  render(): void
  /** Redesenha só a lista (usado enquanto se digita na busca). */
  drawList: (() => void) | null
  /** No modo sobreposto, fecha o painel (para o texto da norma aparecer). */
  closeIfOverlay(): void
}

export const PAGE_SIZE = 150

/** Botão só com ícone. `fk` identifica o controle para o foco voltar a ele após redesenhar. */
export function iconButton(name: IconName, label: string, onClick: () => void, fk?: string): HTMLButtonElement {
  const b = button("mgp-btn-utility", "", onClick)
  b.title = label
  b.setAttribute("aria-label", label)
  b.appendChild(icon(name))
  if (fk) b.dataset.fk = fk
  return b
}

export function textButton(className: string, label: string, onClick: () => void, fk?: string): HTMLButtonElement {
  const b = button(className, label, onClick)
  if (fk) b.dataset.fk = fk
  return b
}

/** Pílula de filtro (aria-pressed); reutiliza .mgp-filter-pill do cabeçalho. */
export function pill(label: string, pressed: boolean, onClick: () => void, fk: string): HTMLButtonElement {
  const b = button("mgp-filter-pill", label, onClick)
  b.setAttribute("aria-pressed", pressed ? "true" : "false")
  b.dataset.fk = fk
  return b
}

/** Campo de busca com botão × de limpar. `onInput` roda a cada tecla (sem redesenhar o campo). */
export function searchField(opts: {
  value: string
  label: string
  placeholder: string
  fk: string
  onInput: (value: string) => void
}): HTMLElement {
  const wrap = el("div", "mgp-notes-search")
  const input = el("input", "mgp-input mgp-notes-search-input")
  input.type = "search"
  input.autocomplete = "off"
  input.spellcheck = false
  input.maxLength = 120
  input.value = opts.value
  input.placeholder = opts.placeholder
  input.setAttribute("aria-label", opts.label)
  input.dataset.fk = opts.fk
  const clear = button("mgp-btn-utility mgp-notes-search-clear", "", () => {
    input.value = ""
    clear.hidden = true
    opts.onInput("")
    input.focus({ preventScroll: true })
  })
  clear.title = "Limpar busca"
  clear.setAttribute("aria-label", "Limpar busca")
  clear.appendChild(icon("close"))
  clear.hidden = opts.value === ""
  input.addEventListener("input", () => {
    clear.hidden = input.value === ""
    opts.onInput(input.value)
  })
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && input.value !== "") {
      e.stopPropagation()
      input.value = ""
      clear.hidden = true
      opts.onInput("")
    }
  })
  wrap.append(input, clear)
  return wrap
}

/** Pergunta de confirmação dentro do próprio cartão (nunca confirm() nativo). */
export function confirmRow(opts: {
  question: string
  yes: string
  no: string
  onYes: () => void
  onNo: () => void
  fk: string
}): HTMLElement {
  const box = el("div", "mgp-notes-confirm")
  box.setAttribute("role", "group")
  box.appendChild(el("p", "mgp-notes-confirm-text", opts.question))
  const actions = el("div", "mgp-notes-row-actions")
  actions.appendChild(textButton("mgp-btn-danger", opts.yes, opts.onYes))
  actions.appendChild(textButton("mgp-btn-secondary", opts.no, opts.onNo, opts.fk))
  box.appendChild(actions)
  return box
}

/**
 * Seletor de pasta (Dossiê): pastas existentes, "Sem pasta" e "+ Nova pasta" com campo no lugar
 * (sem prompt() nativo). Usado na estrela da norma e em "Mover" na aba Favoritos.
 */
export function folderPicker(opts: {
  folders: string[]
  current: string
  maxLength: number
  onPick: (folder: string) => void
  onCancel?: () => void
}): HTMLElement {
  const box = el("div", "mgp-folder-picker")
  box.setAttribute("role", "group")
  box.setAttribute("aria-label", "Escolher pasta")
  const list = el("div", "mgp-folder-picker-list")
  const option = (label: string, value: string) => {
    const active = value.toLocaleLowerCase("pt-BR") === opts.current.toLocaleLowerCase("pt-BR")
    const b = button("mgp-folder-option", "", () => opts.onPick(value))
    b.setAttribute("aria-pressed", active ? "true" : "false")
    b.appendChild(icon(value ? "folder" : "close"))
    b.appendChild(el("span", "mgp-folder-option-name", label))
    if (active) b.appendChild(el("span", "mgp-folder-option-mark", "atual"))
    list.appendChild(b)
  }
  for (const name of opts.folders) option(name, name)
  option("Sem pasta", "")
  box.appendChild(list)

  const footer = el("div", "mgp-folder-picker-new")
  const showCreate = () => {
    footer.replaceChildren()
    const input = el("input", "mgp-input mgp-folder-input")
    input.type = "text"
    input.maxLength = opts.maxLength
    input.placeholder = "Nome da nova pasta"
    input.setAttribute("aria-label", "Nome da nova pasta")
    const create = button("mgp-btn-primary", "Criar", () => {
      const name = input.value.replace(/\s+/g, " ").trim()
      if (!name) {
        input.focus({ preventScroll: true })
        return
      }
      opts.onPick(name)
    })
    const back = button("mgp-btn-secondary", "Cancelar", () => showAdd(true))
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault()
        create.click()
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        showAdd(true)
      }
    })
    const actions = el("div", "mgp-notes-row-actions")
    actions.append(back, create)
    footer.append(input, actions)
    input.focus({ preventScroll: true })
  }
  const showAdd = (focusAdd = false) => {
    footer.replaceChildren()
    const add = button("mgp-btn-tertiary mgp-folder-add", "", showCreate)
    add.appendChild(icon("plus"))
    add.appendChild(el("span", undefined, "Nova pasta"))
    footer.appendChild(add)
    if (opts.onCancel) footer.appendChild(button("mgp-btn-tertiary", "Fechar", opts.onCancel))
    if (focusAdd) add.focus({ preventScroll: true }) // o foco não pode cair no <body>
  }
  showAdd()
  box.appendChild(footer)
  return box
}
