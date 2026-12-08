// Lista de conversas do Assistente IA (gaveta interna no painel lateral; coluna retrátil na tela cheia).
// Só monta DOM (textContent para títulos) e delega eventos; quem guarda as conversas é ai-chat-store.ts.
// Renomear e excluir são inline (sem prompt()/confirm() nativos).

import { aiIcon } from "./ai-chat-icons"
import { formatChatDate } from "./ai-chat-store"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
}

export interface ConversationHandlers {
  list(): ConversationSummary[]
  activeId(): string
  busyId(): string | null
  onOpen(id: string): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  onDeleteAll(): void
}

export interface ConversationList {
  render(): void
  /** Sai de renomear/confirmar (ex.: ao fechar a gaveta). Devolve true se havia algo aberto. */
  cancelTransient(): boolean
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function actionBtn(action: string, chatId: string, label: string, kind: string, text = "") {
  const btn = el("button", kind)
  btn.type = "button"
  btn.dataset.action = action
  btn.dataset.chatId = chatId
  if (text) btn.textContent = text
  else {
    btn.innerHTML = action === "conv-rename" ? aiIcon("pencil", 14) : aiIcon("trash", 14) // SVG estático
    btn.setAttribute("aria-label", label)
    btn.title = label
  }
  return btn
}

export function createConversationList(
  listEl: HTMLElement,
  footEl: HTMLElement | null,
  on: OnFn,
  h: ConversationHandlers,
): ConversationList {
  let renamingId: string | null = null
  let confirmDeleteId: string | null = null
  let confirmDeleteAll = false

  function renderItem(chat: ConversationSummary, activeId: string, busyId: string | null): HTMLLIElement {
    const li = el("li", "ai-conv-item")
    li.dataset.chatId = chat.id
    const isActive = chat.id === activeId
    const isBusy = chat.id === busyId
    if (isActive) li.classList.add("is-active")
    if (isBusy) li.classList.add("is-busy")

    if (renamingId === chat.id) {
      const input = el("input", "ai-conv-rename-input")
      input.type = "text"
      input.value = chat.title
      input.maxLength = 80
      input.dataset.chatId = chat.id
      input.setAttribute("aria-label", "Novo nome da conversa")
      li.appendChild(input)
      li.appendChild(el("small", "ai-conv-hint", "Enter salva · Esc cancela"))
      return li
    }

    if (confirmDeleteId === chat.id) {
      li.classList.add("is-confirming")
      const msg = el("p", "ai-conv-confirm-text", "Excluir esta conversa?")
      msg.setAttribute("role", "status")
      li.appendChild(msg)
      const row = el("div", "ai-conv-confirm-actions")
      // Mesmo padrão do rodapé de modal: destrutivo à esquerda, saída à direita
      row.appendChild(actionBtn("conv-delete-confirm", chat.id, "", "ai-btn-danger ai-conv-destructive", "Excluir"))
      row.appendChild(actionBtn("conv-delete-cancel", chat.id, "", "ai-btn-secondary", "Cancelar"))
      li.appendChild(row)
      return li
    }

    const open = el("button", "ai-conv-open")
    open.type = "button"
    open.dataset.action = "conv-open"
    open.dataset.chatId = chat.id
    if (isActive) open.setAttribute("aria-current", "true")
    open.title = chat.title
    open.appendChild(el("span", "ai-conv-title", chat.title))
    const meta = el("span", "ai-conv-meta", formatChatDate(chat.updatedAt))
    if (isBusy) meta.appendChild(el("span", "ai-conv-busy", " · respondendo…"))
    open.appendChild(meta)
    li.appendChild(open)

    const actions = el("div", "ai-conv-item-actions")
    actions.appendChild(actionBtn("conv-rename", chat.id, "Renomear conversa", "ai-msg-action-btn"))
    actions.appendChild(actionBtn("conv-delete", chat.id, "Excluir conversa", "ai-msg-action-btn"))
    li.appendChild(actions)
    return li
  }

  function renderFoot() {
    if (!footEl) return
    footEl.replaceChildren()
    footEl.appendChild(el("p", "ai-conv-privacy", "As conversas ficam salvas só neste navegador."))
    if (confirmDeleteAll) {
      const box = el("div", "ai-conv-confirm-all")
      const msg = el("p", "ai-conv-confirm-text", "Excluir todas as conversas? Não dá para desfazer.")
      msg.setAttribute("role", "status")
      box.appendChild(msg)
      const row = el("div", "ai-conv-confirm-actions")
      row.appendChild(actionBtn("conv-delete-all-confirm", "", "", "ai-btn-danger ai-conv-destructive", "Excluir todas"))
      row.appendChild(actionBtn("conv-delete-all-cancel", "", "", "ai-btn-secondary", "Cancelar"))
      box.appendChild(row)
      footEl.appendChild(box)
    } else {
      footEl.appendChild(actionBtn("conv-delete-all", "", "", "ai-btn-danger ai-conv-delete-all", "Excluir todas"))
    }
  }

  function render() {
    const activeId = h.activeId()
    const busyId = h.busyId()
    listEl.replaceChildren(...h.list().map((c) => renderItem(c, activeId, busyId)))
    renderFoot()
    if (renamingId) {
      const input = listEl.querySelector<HTMLInputElement>(".ai-conv-rename-input")
      if (input) {
        input.focus()
        input.select()
      }
    } else if (confirmDeleteId) {
      listEl.querySelector<HTMLButtonElement>('[data-action="conv-delete-cancel"]')?.focus()
    }
  }

  function cancelTransient(): boolean {
    const had = Boolean(renamingId || confirmDeleteId || confirmDeleteAll)
    renamingId = null
    confirmDeleteId = null
    confirmDeleteAll = false
    return had
  }

  function saveRename(input: HTMLInputElement) {
    const id = input.dataset.chatId || ""
    const title = input.value.trim()
    renamingId = null
    if (id && title) h.onRename(id, title)
    render()
  }

  const onClick = (e: Event) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-action]")
    if (!target || target.disabled) return
    const id = target.dataset.chatId || ""
    switch (target.dataset.action) {
      case "conv-open":
        cancelTransient()
        return h.onOpen(id)
      case "conv-rename":
        cancelTransient()
        renamingId = id
        return render()
      case "conv-delete":
        cancelTransient()
        confirmDeleteId = id
        return render()
      case "conv-delete-cancel":
        confirmDeleteId = null
        render()
        listEl.querySelector<HTMLButtonElement>(`.ai-conv-item[data-chat-id="${CSS.escape(id)}"] [data-action="conv-delete"]`)?.focus()
        return
      case "conv-delete-confirm":
        confirmDeleteId = null
        return h.onDelete(id)
      case "conv-delete-all":
        cancelTransient()
        confirmDeleteAll = true
        renderFoot()
        footEl?.querySelector<HTMLButtonElement>('[data-action="conv-delete-all-cancel"]')?.focus()
        return
      case "conv-delete-all-cancel":
        confirmDeleteAll = false
        renderFoot()
        return
      case "conv-delete-all-confirm":
        confirmDeleteAll = false
        return h.onDeleteAll()
    }
  }
  on(listEl, "click", onClick)
  on(footEl, "click", onClick)

  on(listEl, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    const input = ke.target as HTMLInputElement | null
    if (!input?.classList.contains("ai-conv-rename-input")) return
    if (ke.key === "Enter" && !ke.isComposing) {
      ke.preventDefault()
      saveRename(input)
    } else if (ke.key === "Escape") {
      ke.preventDefault()
      ke.stopPropagation() // Esc cancela só a renomeação
      renamingId = null
      render()
    }
  })
  // Sair do campo sem Enter/Esc também salva (comportamento esperado de edição inline)
  on(listEl, "focusout", (e: Event) => {
    const input = e.target as HTMLInputElement | null
    if (input?.classList.contains("ai-conv-rename-input") && renamingId === input.dataset.chatId) {
      saveRename(input)
    }
  })

  return { render, cancelTransient }
}
