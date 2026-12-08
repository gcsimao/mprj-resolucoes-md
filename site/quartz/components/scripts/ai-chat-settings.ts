// Modal de Configurações do Assistente IA (aba "API / Conexão"; preparada para novas abas).
// Abre/fecha, prende o foco (Tab), fecha por Esc / clique na película e devolve o foco a quem abriu.

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export interface SettingsModal {
  open(trigger?: HTMLElement | null): void
  close(): void
  isOpen(): boolean
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function createSettingsModal(backdropEl: HTMLElement, on: OnFn): SettingsModal {
  const dialog = backdropEl.querySelector<HTMLElement>('[role="dialog"]')
  const initialFocus = backdropEl.querySelector<HTMLElement>("[data-modal-initial-focus]")
  let returnFocusTo: HTMLElement | null = null

  const isOpen = () => !backdropEl.hidden

  function visibleFocusables(): HTMLElement[] {
    if (!dialog) return []
    return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => !el.hidden && el.offsetParent !== null,
    )
  }

  function open(trigger?: HTMLElement | null) {
    returnFocusTo = trigger ?? (document.activeElement as HTMLElement | null)
    backdropEl.hidden = false
    document.body.classList.add("ai-settings-open")
    const target = initialFocus ?? visibleFocusables()[0]
    target?.focus({ preventScroll: true })
  }

  function close() {
    if (!isOpen()) return
    backdropEl.hidden = true
    document.body.classList.remove("ai-settings-open")
    if (returnFocusTo && document.contains(returnFocusTo)) {
      returnFocusTo.focus({ preventScroll: true })
    }
    returnFocusTo = null
  }

  on(backdropEl, "mousedown", (e: Event) => {
    // Só fecha quando o clique começa na película (evita fechar ao arrastar seleção de texto para fora).
    if (e.target === backdropEl) backdropEl.dataset.pressStart = "1"
  })
  on(backdropEl, "click", (e: Event) => {
    const startedOnBackdrop = backdropEl.dataset.pressStart === "1"
    delete backdropEl.dataset.pressStart
    if (e.target === backdropEl && startedOnBackdrop) close()
  })

  // Teclado no document (fase de captura): funciona mesmo se o foco cair no <body> por clique em área neutra
  const onKey = (e: Event) => {
    if (!isOpen()) return
    const ke = e as KeyboardEvent
    if (ke.key === "Escape") {
      ke.preventDefault()
      ke.stopPropagation() // Esc fecha só a modal, não o painel do chat
      close()
      return
    }
    if (ke.key !== "Tab") return
    const items = visibleFocusables()
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (ke.shiftKey && (active === first || !dialog?.contains(active))) {
      ke.preventDefault()
      last.focus()
    } else if (!ke.shiftKey && (active === last || !dialog?.contains(active))) {
      ke.preventDefault()
      first.focus()
    }
  }
  document.addEventListener("keydown", onKey, true)
  window.addCleanup(() => document.removeEventListener("keydown", onKey, true))

  backdropEl.querySelectorAll<HTMLElement>("[data-modal-close]").forEach((btn) => {
    on(btn, "click", () => close())
  })

  window.addCleanup(() => {
    backdropEl.hidden = true
    document.body.classList.remove("ai-settings-open")
  })

  return { open, close, isOpen }
}
