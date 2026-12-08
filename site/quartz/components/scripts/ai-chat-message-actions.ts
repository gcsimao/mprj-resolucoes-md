// Barra de ações por mensagem do Assistente IA: Editar, Tentar de novo, Copiar e 👍/👎.
// Só monta DOM (textContent, nunca innerHTML com texto do usuário) e faz a delegação de eventos;
// o estado da conversa (histórico, envio) fica em ai-chat.inline.ts, que recebe os handlers.

import { aiIcon, AiIconName } from "./ai-chat-icons"
import { FEEDBACK_REASONS } from "./ai-chat-feedback"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export interface ActionableMessage {
  role: "user" | "assistant" | "system"
  content: string
  loading?: boolean
  status?: "done" | "error" | "aborted"
  feedback?: { rating: "up" | "down"; reason?: string; comment?: string }
}

export interface MessageActionHandlers {
  onEdit(index: number): void
  onEditCancel(index: number): void
  onEditSave(index: number, text: string): void
  onRetry(index: number): void
  onCopy(index: number, button: HTMLButtonElement): void
  onRate(index: number, rating: "up" | "down"): void
  onFeedbackSubmit(index: number, reason: string, comment: string): void
  onFeedbackCancel(index: number): void
}

function iconButton(
  action: string,
  icon: AiIconName,
  label: string,
  index: number,
  opts: { disabled?: boolean; pressed?: boolean; disabledTitle?: string } = {},
): HTMLButtonElement {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = "ai-msg-action-btn"
  btn.dataset.action = action
  btn.dataset.index = String(index)
  btn.setAttribute("aria-label", label)
  btn.title = opts.disabled && opts.disabledTitle ? opts.disabledTitle : label
  btn.innerHTML = aiIcon(icon, 15) // SVG estático do próprio módulo (sem texto externo)
  if (opts.pressed !== undefined) btn.setAttribute("aria-pressed", String(opts.pressed))
  if (opts.disabled) btn.disabled = true
  return btn
}

function toolbar(): HTMLDivElement {
  const bar = document.createElement("div")
  bar.className = "ai-msg-actions"
  bar.setAttribute("role", "toolbar")
  bar.setAttribute("aria-label", "Ações da mensagem")
  return bar
}

const BUSY_TITLE = "Aguarde a resposta atual terminar (ou clique em Parar)"

export function buildUserActions(index: number, busy: boolean): HTMLElement {
  const bar = toolbar()
  bar.appendChild(
    iconButton("edit", "pencil", "Editar pergunta", index, { disabled: busy, disabledTitle: BUSY_TITLE }),
  )
  bar.appendChild(iconButton("copy", "copy", "Copiar pergunta", index))
  return bar
}

export function buildAssistantActions(
  msg: ActionableMessage,
  index: number,
  busy: boolean,
  canRetry: boolean,
  feedbackFormOpen = false,
): HTMLElement | null {
  if (msg.loading) return null
  const bar = toolbar()
  const failed = msg.status === "error" || msg.status === "aborted"

  if (!failed) {
    bar.appendChild(iconButton("copy", "copy", "Copiar resposta", index))
  }
  if (canRetry) {
    bar.appendChild(
      iconButton("retry", "retry", "Tentar de novo", index, { disabled: busy, disabledTitle: BUSY_TITLE }),
    )
  }
  if (!failed) {
    // 👍/👎 nunca travam: clicar de novo desmarca, clicar no outro troca a avaliação.
    const rating = msg.feedback?.rating
    const upOn = rating === "up" && !feedbackFormOpen
    const downOn = rating === "down" || feedbackFormOpen
    bar.appendChild(
      iconButton("rate-up", "thumbsUp", upOn ? "Boa resposta (clique para desmarcar)" : "Boa resposta", index, {
        pressed: upOn,
      }),
    )
    bar.appendChild(
      iconButton(
        "rate-down",
        "thumbsDown",
        rating === "down" ? "Resposta ruim (clique para desmarcar)" : "Resposta ruim",
        index,
        { pressed: downOn },
      ),
    )
    if (rating && !feedbackFormOpen) {
      const thanks = document.createElement("span")
      thanks.className = "ai-msg-action-note"
      thanks.setAttribute("role", "status")
      thanks.textContent = "Obrigado pelo feedback!"
      bar.appendChild(thanks)
    }
  }
  return bar.childElementCount > 0 ? bar : null
}

function textButton(action: string, label: string, kind: "primary" | "secondary", index: number) {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = kind === "primary" ? "ai-btn-primary" : "ai-btn-secondary"
  btn.dataset.action = action
  btn.dataset.index = String(index)
  btn.textContent = label
  return btn
}

export function buildEditBox(text: string, index: number): HTMLElement {
  const box = document.createElement("div")
  box.className = "ai-edit-box"

  const ta = document.createElement("textarea")
  ta.className = "ai-edit-textarea"
  ta.dataset.index = String(index)
  ta.rows = 3
  ta.value = text
  ta.setAttribute("aria-label", "Editar pergunta")
  box.appendChild(ta)

  const actions = document.createElement("div")
  actions.className = "ai-edit-actions"
  const hint = document.createElement("small")
  hint.className = "ai-edit-hint"
  hint.textContent = "Enter reenvia · Shift+Enter quebra linha · Esc cancela"
  actions.appendChild(hint)
  actions.appendChild(textButton("edit-cancel", "Cancelar", "secondary", index))
  actions.appendChild(textButton("edit-save", "Salvar e reenviar", "primary", index))
  box.appendChild(actions)
  return box
}

let feedbackFormSeq = 0

export function buildFeedbackForm(index: number): HTMLElement {
  const formId = `ai-feedback-${++feedbackFormSeq}`
  const box = document.createElement("div")
  box.className = "ai-feedback-form"
  box.dataset.index = String(index)

  const title = document.createElement("p")
  title.className = "ai-feedback-title"
  title.id = `${formId}-title`
  title.textContent = "O que não funcionou nesta resposta?"
  box.appendChild(title)

  const group = document.createElement("div")
  group.className = "ai-feedback-reasons"
  group.setAttribute("role", "radiogroup")
  group.setAttribute("aria-labelledby", title.id)
  for (const reason of FEEDBACK_REASONS) {
    const chip = document.createElement("button")
    chip.type = "button"
    chip.className = "ai-feedback-chip"
    chip.setAttribute("role", "radio")
    chip.setAttribute("aria-checked", "false")
    chip.dataset.action = "fb-reason"
    chip.dataset.index = String(index)
    chip.dataset.reason = reason
    chip.textContent = reason
    group.appendChild(chip)
  }
  box.appendChild(group)

  const label = document.createElement("label")
  label.className = "ai-feedback-label"
  label.htmlFor = `${formId}-comment`
  label.textContent = "Qual norma você esperava encontrar ou o que faltou? "
  const optional = document.createElement("span")
  optional.className = "ai-feedback-optional"
  optional.textContent = "(opcional)"
  label.appendChild(optional)
  box.appendChild(label)

  const ta = document.createElement("textarea")
  ta.id = `${formId}-comment`
  ta.className = "ai-feedback-comment"
  ta.rows = 2
  ta.maxLength = 1000
  box.appendChild(ta)

  const privacy = document.createElement("p")
  privacy.className = "ai-feedback-privacy"
  privacy.textContent = "Não informe dados sigilosos ou números de procedimentos restritos."
  box.appendChild(privacy)

  const actions = document.createElement("div")
  actions.className = "ai-feedback-actions"
  actions.appendChild(textButton("fb-cancel", "Cancelar", "secondary", index))
  const submit = textButton("fb-submit", "Enviar feedback", "primary", index)
  submit.disabled = true
  submit.title = "Escolha um motivo para enviar"
  actions.appendChild(submit)
  box.appendChild(actions)
  return box
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** Troca o ícone por ✓ e mostra "Copiado!" (ou o erro) por ~2s, sem mexer no resto da barra. */
export function flashCopyResult(button: HTMLButtonElement, ok: boolean): void {
  const bar = button.closest(".ai-msg-actions")
  const original = button.innerHTML
  if (ok) button.innerHTML = aiIcon("check", 15)
  const note = document.createElement("span")
  note.className = ok ? "ai-msg-action-note" : "ai-msg-action-note is-error"
  note.setAttribute("role", "status")
  note.textContent = ok ? "Copiado!" : "Não foi possível copiar"
  bar?.appendChild(note)
  window.setTimeout(() => {
    if (button.isConnected) button.innerHTML = original
    note.remove()
  }, 2000)
}

export function bindMessageActions(container: HTMLElement, on: OnFn, h: MessageActionHandlers): void {
  on(container, "click", (e: Event) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-action]")
    if (!target || target.disabled || !container.contains(target)) return
    const index = Number(target.dataset.index)
    if (!Number.isInteger(index)) return

    switch (target.dataset.action) {
      case "edit":
        return h.onEdit(index)
      case "edit-cancel":
        return h.onEditCancel(index)
      case "edit-save": {
        const ta = target.closest(".ai-edit-box")?.querySelector<HTMLTextAreaElement>(".ai-edit-textarea")
        return h.onEditSave(index, ta?.value ?? "")
      }
      case "retry":
        return h.onRetry(index)
      case "copy":
        return h.onCopy(index, target)
      case "rate-up":
        return h.onRate(index, "up")
      case "rate-down":
        return h.onRate(index, "down")
      case "fb-reason": {
        const form = target.closest(".ai-feedback-form")
        form?.querySelectorAll<HTMLElement>(".ai-feedback-chip").forEach((chip) => {
          chip.setAttribute("aria-checked", String(chip === target))
        })
        const submit = form?.querySelector<HTMLButtonElement>('button[data-action="fb-submit"]')
        if (submit) {
          submit.disabled = false
          submit.title = "Enviar feedback"
        }
        return
      }
      case "fb-submit": {
        const form = target.closest(".ai-feedback-form")
        const chosen = form?.querySelector<HTMLElement>('.ai-feedback-chip[aria-checked="true"]')
        const comment = form?.querySelector<HTMLTextAreaElement>(".ai-feedback-comment")?.value ?? ""
        if (!chosen?.dataset.reason) return
        target.disabled = true // anti-duplo-clique
        return h.onFeedbackSubmit(index, chosen.dataset.reason, comment)
      }
      case "fb-cancel":
        return h.onFeedbackCancel(index)
    }
  })

  on(container, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    const ta = ke.target as HTMLElement | null
    if (ta?.classList.contains("ai-feedback-comment") && ke.key === "Escape") {
      ke.preventDefault()
      ke.stopPropagation() // Esc fecha só o formulário de 👎, não o painel
      const index = Number(ta.closest<HTMLElement>(".ai-feedback-form")?.dataset.index)
      if (Number.isInteger(index)) h.onFeedbackCancel(index)
      return
    }
    if (!ta || !ta.classList.contains("ai-edit-textarea")) return
    const index = Number((ta as HTMLTextAreaElement).dataset.index)
    if (ke.key === "Escape") {
      ke.preventDefault()
      ke.stopPropagation() // Esc cancela a edição sem fechar o painel
      h.onEditCancel(index)
    } else if (ke.key === "Enter" && (ke.ctrlKey || ke.metaKey || !ke.shiftKey) && !ke.isComposing) {
      ke.preventDefault()
      h.onEditSave(index, (ta as HTMLTextAreaElement).value)
    }
  })
}
