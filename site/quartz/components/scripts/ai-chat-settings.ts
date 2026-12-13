// Modal de Configurações (abas "API / Conexão" e "Conta e Dados").
// Abre/fecha, troca de aba (clique, setas, Home/End), prende o foco (Tab), fecha por Esc / clique
// na película e devolve o foco a quem abriu.
// Aba nova = <button role="tab" id="ai-settings-tab-NOME"> + <div role="tabpanel" id="ai-settings-panel-NOME">.
// Botões do rodapé que só valem numa aba levam data-settings-tab="NOME".

import {
  MAX_TOKENS_STORAGE_KEY,
  describeMaxTokensHint,
  parseMaxTokensInput,
} from "./ai-chat-limits"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

// ---------- Limite manual de tokens na resposta (aba API) ----------
// Fica só no localStorage deste dispositivo (fora do user-data-store: não vai para a nuvem),
// porque cada aparelho pode usar um provedor/endpoint diferente.

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

/** Limite manual salvo; null = Automático (padrão do provedor). */
export function readCustomMaxTokens(store: KeyValueStore | null = safeLocalStorage()): number | null {
  try {
    return parseMaxTokensInput(store?.getItem(MAX_TOKENS_STORAGE_KEY) ?? "")
  } catch {
    return null
  }
}

/** Grava o valor do campo (válido) ou apaga a chave (vazio = Automático). Devolve o que vale agora. */
export function writeCustomMaxTokens(raw: string, store: KeyValueStore | null = safeLocalStorage()): number | null {
  const value = parseMaxTokensInput(raw)
  try {
    if (value === null) store?.removeItem(MAX_TOKENS_STORAGE_KEY)
    else store?.setItem(MAX_TOKENS_STORAGE_KEY, String(value))
  } catch {
    // armazenamento bloqueado: vale só nesta página
  }
  return value
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

export interface MaxTokensField {
  /** Reidrata o campo com o valor salvo e atualiza a nota (ao abrir a modal). */
  refresh(): void
}

export function bindMaxTokensField(opts: {
  input: HTMLInputElement | null
  autoBtn: HTMLButtonElement | null
  hint: HTMLElement | null
  providerSel: HTMLSelectElement | null
  on: OnFn
}): MaxTokensField {
  const { input, autoBtn, hint, providerSel, on } = opts

  function syncUi(value: number | null) {
    if (hint) hint.textContent = describeMaxTokensHint(providerSel?.value || "gemini", value)
    if (autoBtn) {
      autoBtn.disabled = value === null
      autoBtn.title = value === null ? "O limite já está no automático" : "Voltar ao limite automático do provedor"
    }
  }

  function refresh() {
    const saved = readCustomMaxTokens()
    if (input) input.value = saved === null ? "" : String(saved)
    syncUi(saved)
  }

  on(input, "input", () => {
    if (input) syncUi(writeCustomMaxTokens(input.value))
  })
  // Ao sair do campo, mostra o valor que de fato vale (arredondado e dentro da faixa)
  on(input, "change", () => {
    if (!input) return
    const value = writeCustomMaxTokens(input.value)
    input.value = value === null ? "" : String(value)
    syncUi(value)
  })
  on(autoBtn, "click", () => {
    writeCustomMaxTokens("")
    if (input) {
      input.value = ""
      input.focus({ preventScroll: true })
    }
    syncUi(null)
  })
  on(providerSel, "change", () => syncUi(readCustomMaxTokens()))

  refresh()
  return { refresh }
}

// ---------- Modo estrito (somente acervo) × Consultora Jurídica ----------

/**
 * Motores embarcados no navegador (próxima etapa: WebLLM, Gemini Nano do Chrome). Modelos pequenos
 * inventam com facilidade, então neles o modo estrito é obrigatório e a caixa fica travada marcada.
 */
export const LOCAL_ENGINE_PROVIDERS: ReadonlySet<string> = new Set(["webllm", "gemini-nano"])

export interface StrictModeState {
  /** true = responder só com base no acervo recuperado */
  strict: boolean
  /** true = o provedor impõe o modo (caixa desabilitada e marcada) */
  locked: boolean
}

/** Política central do modo: o prompt e a interface só leem daqui. */
export function getEffectiveStrictMode(provider: string, userStrictPref: boolean): StrictModeState {
  if (LOCAL_ENGINE_PROVIDERS.has(provider)) return { strict: true, locked: true }
  return { strict: Boolean(userStrictPref), locked: false }
}

export interface SettingsModal {
  /** `tab` = nome da aba a mostrar ("api", "conta"); sem ele abre na primeira. */
  open(trigger?: HTMLElement | null, tab?: string | null): void
  selectTab(name: string, focus?: boolean): void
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

  // ---------- Abas ----------
  const TAB_PREFIX = "ai-settings-tab-"
  const tabs = Array.from(backdropEl.querySelectorAll<HTMLElement>('[role="tab"]'))
  const tabName = (tab: HTMLElement) => tab.id.replace(TAB_PREFIX, "")

  function selectTab(name: string, focus = false) {
    const target = tabs.find((t) => tabName(t) === name) ?? tabs[0]
    if (!target) return
    const active = tabName(target)
    for (const tab of tabs) {
      const selected = tab === target
      tab.setAttribute("aria-selected", selected ? "true" : "false")
      tab.tabIndex = selected ? 0 : -1
      const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "")
      if (panel) panel.hidden = !selected
    }
    backdropEl.querySelectorAll<HTMLElement>("[data-settings-tab]").forEach((node) => {
      node.hidden = node.dataset.settingsTab !== active
    })
    backdropEl.dataset.activeTab = active
    if (focus) target.focus({ preventScroll: true })
  }

  tabs.forEach((tab, index) => {
    on(tab, "click", () => selectTab(tabName(tab)))
    on(tab, "keydown", (e: Event) => {
      const key = (e as KeyboardEvent).key
      let next = -1
      if (key === "ArrowRight") next = (index + 1) % tabs.length
      else if (key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length
      else if (key === "Home") next = 0
      else if (key === "End") next = tabs.length - 1
      if (next < 0) return
      e.preventDefault()
      selectTab(tabName(tabs[next]), true)
    })
  })

  function open(trigger?: HTMLElement | null, tab?: string | null) {
    returnFocusTo = trigger ?? (document.activeElement as HTMLElement | null)
    selectTab(tab ?? (tabs[0] ? tabName(tabs[0]) : ""))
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

  return { open, close, isOpen, selectTab }
}
