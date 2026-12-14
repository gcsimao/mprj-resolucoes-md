// Instruções personalizadas do Assistente IA (aba API das Configurações).
// O texto fica em preferences.aiCustomInstructions (Meus Dados: sincroniza com o Google Drive e vai
// no backup .json); é gravado ao fechar a modal e, se o usuário permitir, enviado de forma anônima
// (telemetry.ts). Vazio = "" explícito, para a cópia antiga da nuvem não trazer o texto de volta.
// appendChip é puro (testável em Node); bindCustomInstructions mexe no DOM.

import {
  CUSTOM_INSTRUCTIONS_MAX,
  isCustomInstructionsShareEnabled,
  sanitizeCustomInstructions,
  sendCustomInstructionsTelemetry,
  setCustomInstructionsShareEnabled,
} from "./telemetry"
import { USER_DATA_EVENT, type UserDataStore } from "./user-data-store"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

/**
 * Chip de ponto de partida: preenche o campo vazio ou anexa com espaço; não repete um trecho já
 * presente e nunca passa de 600 caracteres (se não couber, o texto fica como está).
 */
export function appendChip(current: string, snippet: string, max: number = CUSTOM_INSTRUCTIONS_MAX): string {
  const base = (current ?? "").replace(/\s+$/, "")
  const piece = (snippet ?? "").trim()
  if (!piece) return current ?? ""
  if (!base.trim()) return piece.slice(0, max)
  if (base.toLowerCase().includes(piece.toLowerCase())) return current
  const joined = `${base} ${piece}`
  return joined.length <= max ? joined : current
}

export interface CustomInstructionsField {
  /** Reidrata o campo com o valor salvo (ao abrir a modal). */
  refresh(): void
  /** Grava (se mudou) e envia a telemetria (ao fechar a modal). */
  commit(): void
}

export function bindCustomInstructions(opts: {
  root: HTMLElement
  badge: HTMLElement | null
  store: UserDataStore
  getStrict: () => boolean
  isModalOpen: () => boolean
  openSettings: (trigger: HTMLElement | null) => void
  on: OnFn
}): CustomInstructionsField {
  const { root, badge, store, getStrict, isModalOpen, openSettings, on } = opts
  const textarea = root.querySelector<HTMLTextAreaElement>("#ai-custom-instructions")
  const counter = root.querySelector<HTMLElement>("#ai-custom-counter")
  const resetBtn = root.querySelector<HTMLButtonElement>("#ai-custom-reset")
  const shareChk = root.querySelector<HTMLInputElement>("#ai-share-custom-instructions")
  const chips = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-custom-chip]"))

  const saved = () => sanitizeCustomInstructions(store.get().preferences.aiCustomInstructions)

  function syncControls() {
    const len = textarea?.value.length ?? 0
    if (counter) {
      counter.textContent = `${len} / ${CUSTOM_INSTRUCTIONS_MAX}`
      counter.classList.toggle("is-full", len >= CUSTOM_INSTRUCTIONS_MAX)
    }
    if (resetBtn) {
      const empty = !textarea?.value.trim()
      resetBtn.disabled = empty
      resetBtn.title = empty ? "O campo já está vazio" : "Limpar as instruções e voltar ao comportamento padrão"
    }
  }

  function syncBadge() {
    if (badge) badge.hidden = saved() === ""
  }

  function refresh() {
    if (textarea) textarea.value = saved()
    if (shareChk) shareChk.checked = isCustomInstructionsShareEnabled()
    syncControls()
    syncBadge()
  }

  function commit() {
    if (!textarea) return
    const text = sanitizeCustomInstructions(textarea.value)
    if (text !== saved()) {
      // Grava "" explícito ao limpar: senão a cópia da nuvem traria o texto antigo de volta
      store.update((draft) => {
        draft.preferences.aiCustomInstructions = text
      })
    }
    textarea.value = text
    syncControls()
    syncBadge()
    // Sempre que houver texto: cobre quem só marcou o compartilhamento depois (a deduplicação
    // impede reenviar o mesmo texto)
    if (text) sendCustomInstructionsTelemetry({ instructions: text, strictMode: getStrict() })
  }

  on(textarea, "input", () => {
    syncControls()
  })
  for (const chip of chips) {
    on(chip, "click", () => {
      if (!textarea) return
      const next = appendChip(textarea.value, chip.dataset.customChip ?? "")
      if (next !== textarea.value) {
        textarea.value = next
      }
      syncControls()
      textarea.focus({ preventScroll: true })
    })
  }
  on(resetBtn, "click", () => {
    if (!textarea) return
    textarea.value = ""
    syncControls()
    textarea.focus({ preventScroll: true })
  })
  on(shareChk, "change", () => {
    setCustomInstructionsShareEnabled(Boolean(shareChk?.checked))
  })
  on(badge, "click", () => {
    openSettings(badge)
    // Leva o bloco à vista (a aba API é longa)
    root.scrollIntoView({ block: "nearest" })
    textarea?.focus({ preventScroll: true })
  })

  // Valor trocado em outra aba, pela nuvem ou por backup importado: o selo sempre acompanha; o campo
  // só é reidratado com a modal fechada (não apaga o que o usuário está digitando)
  const onUserData = () => {
    syncBadge()
    if (!isModalOpen()) refresh()
  }
  document.addEventListener(USER_DATA_EVENT, onUserData)
  window.addCleanup(() => document.removeEventListener(USER_DATA_EVENT, onUserData))

  refresh()
  return { refresh, commit }
}
