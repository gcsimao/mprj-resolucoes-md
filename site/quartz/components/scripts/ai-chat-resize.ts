// Painel lateral redimensionável do Assistente IA (desktop ≥ 1024px) e adaptação da wiki ao espaço que sobra.
// A largura fica em --ai-panel-width no <html> (sobrevive à navegação SPA; o micromorph reescreve só o <body>).
// Classes no <html>: ai-compact-right (sem "Nesta página") e ai-compact-left (sem o menu da esquerda).
// Docks simétricos (FEAT-022): à esquerda o painel "Meu Acervo" (html.mgp-notes-open, largura fixa)
// e à direita este painel. syncCompactClasses() decide, só pelo que está no <html> e na janela:
// (a) se o Meu Acervo cabe acoplado ou abre sobreposto (html.mgp-notes-overlay) e (b) quais colunas
// da wiki somem. Não guarda estado de módulo: o pacote do Meu Acervo importa a mesma função.

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export const PANEL_WIDTH_KEY = "mprj_ai_panel_width"
export const PANEL_DEFAULT = 400
const PANEL_MIN = 340
const PANEL_MAX = 760
const DESKTOP_MIN = 1024
// Colunas em custom.scss (--ds-shell-col-*): 250 (esq.) + 245 (dir.) + 2 gaps de 20 + padding 2×16.
// 3 colunas = 567 + centro confortável ~690 → abaixo de 1260 de sobra some "Nesta página".
// 2 colunas = 250 + 20 + 32 = 302 + centro ~620 → abaixo de 920 some o menu da esquerda.
const COMPACT_RIGHT_BELOW = 1260
const COMPACT_LEFT_BELOW = 920
const KEY_STEP = 16
/** Largura do Meu Acervo acoplado (igual a --mgp-notes-width em notes-panel.scss). */
export const NOTES_PANEL_WIDTH = 350
/** Abaixo disto de texto central, o Meu Acervo abre sobreposto em vez de empurrar a página. */
export const NOTES_MIN_CENTER = 560

const html = () => document.documentElement
/** Largura visível sem a barra de rolagem (o painel encosta nela, não na borda da janela). */
const viewportW = () => document.documentElement.clientWidth || window.innerWidth

export function maxPanelWidth(): number {
  return Math.max(PANEL_MIN, Math.min(PANEL_MAX, Math.round(window.innerWidth * 0.6)))
}

export function clampPanelWidth(w: number): number {
  if (!Number.isFinite(w)) return PANEL_DEFAULT
  return Math.round(Math.min(maxPanelWidth(), Math.max(PANEL_MIN, w)))
}

function savedWidth(): number {
  try {
    const raw = Number(localStorage.getItem(PANEL_WIDTH_KEY))
    return raw > 0 ? raw : PANEL_DEFAULT
  } catch {
    return PANEL_DEFAULT
  }
}

/** Largura preferida (salva), já limitada à janela atual. */
export function preferredPanelWidth(): number {
  return clampPanelWidth(savedWidth())
}

function applyWidth(w: number): void {
  html().style.setProperty("--ai-panel-width", `${w}px`)
}

function persistWidth(w: number): void {
  try {
    if (w === PANEL_DEFAULT) localStorage.removeItem(PANEL_WIDTH_KEY)
    else localStorage.setItem(PANEL_WIDTH_KEY, String(w))
  } catch {
    // storage bloqueado: a largura vale só nesta página
  }
}

/** Liga/desliga as colunas da wiki conforme o espaço restante ao lado do painel. */
export function syncCompactClasses(): void {
  syncCompactFor(preferredPanelWidth())
}

function syncCompactFor(panelWidth: number): void {
  const root = html()
  const desktop = window.innerWidth >= DESKTOP_MIN
  const fullscreen = root.classList.contains("ai-chat-fullscreen")
  const chatDocked = root.classList.contains("ai-chat-open") && !fullscreen && desktop
  const notesOpen = root.classList.contains("mgp-notes-open")
  // O dock direito usa a largura recebida (igual ao token, mas atual a cada quadro do arraste)
  const afterChat = viewportW() - (chatDocked ? panelWidth : 0)
  // Tela cheia do chat: o Meu Acervo fica oculto pelo CSS e volta sozinho ao sair dela
  const notesDocked = notesOpen && desktop && !fullscreen && afterChat - NOTES_PANEL_WIDTH >= NOTES_MIN_CENTER
  root.classList.toggle("mgp-notes-overlay", notesOpen && !notesDocked)
  const remaining = afterChat - (notesDocked ? NOTES_PANEL_WIDTH : 0)
  const docked = chatDocked || notesDocked
  root.classList.toggle("ai-compact-right", docked && remaining < COMPACT_RIGHT_BELOW)
  root.classList.toggle("ai-compact-left", docked && remaining < COMPACT_LEFT_BELOW)
}

/** Aplica a largura salva (limitada à janela) e recalcula as colunas. */
export function refreshPanelLayout(): void {
  applyWidth(preferredPanelWidth())
  syncCompactClasses()
}

function setWidth(w: number, handle: HTMLElement | null): void {
  const clamped = clampPanelWidth(w)
  applyWidth(clamped)
  persistWidth(clamped)
  if (handle) {
    handle.setAttribute("aria-valuenow", String(clamped))
    handle.setAttribute("aria-valuemax", String(maxPanelWidth()))
  }
  syncCompactClasses()
}

export function bindResizeHandle(handle: HTMLElement | null, on: OnFn): void {
  refreshPanelLayout()
  if (handle) {
    handle.setAttribute("aria-valuemin", String(PANEL_MIN))
    handle.setAttribute("aria-valuemax", String(maxPanelWidth()))
    handle.setAttribute("aria-valuenow", String(preferredPanelWidth()))
  }

  let dragging = false
  let moved = false
  let startX = 0
  let frame = 0
  let pendingX = 0

  const endDrag = (e: Event) => {
    if (!dragging || !handle) return
    dragging = false
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    const pe = e as PointerEvent
    if (handle.hasPointerCapture?.(pe.pointerId)) handle.releasePointerCapture(pe.pointerId)
    html().classList.remove("ai-resizing")
    if (moved) setWidth(viewportW() - pendingX, handle) // clique simples (ou duplo) não mexe na largura
    else refreshPanelLayout()
  }

  on(handle, "pointerdown", (e: Event) => {
    const pe = e as PointerEvent
    if (!handle || pe.button !== 0 || window.innerWidth < DESKTOP_MIN) return
    pe.preventDefault()
    dragging = true
    moved = false
    startX = pe.clientX
    pendingX = pe.clientX
    handle.setPointerCapture(pe.pointerId)
    html().classList.add("ai-resizing")
  })
  on(handle, "pointermove", (e: Event) => {
    if (!dragging) return
    pendingX = (e as PointerEvent).clientX
    if (!moved && Math.abs(pendingX - startX) < 3) return
    moved = true
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      // Durante o arraste só a variável muda (sem gravar a cada pixel); as colunas acompanham ao vivo
      const w = clampPanelWidth(viewportW() - pendingX)
      applyWidth(w)
      syncCompactFor(w)
      handle?.setAttribute("aria-valuenow", String(w))
    })
  })
  on(handle, "pointerup", endDrag)
  on(handle, "pointercancel", endDrag)
  on(handle, "lostpointercapture", endDrag)

  on(handle, "dblclick", () => setWidth(PANEL_DEFAULT, handle))
  on(handle, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    const current = preferredPanelWidth()
    // A alça fica na borda esquerda: ← alarga o painel, → estreita
    if (ke.key === "ArrowLeft") setWidth(current + KEY_STEP, handle)
    else if (ke.key === "ArrowRight") setWidth(current - KEY_STEP, handle)
    else if (ke.key === "Home") setWidth(PANEL_DEFAULT, handle)
    else return
    ke.preventDefault()
  })

  let resizeFrame = 0
  on(window, "resize", () => {
    if (resizeFrame) return
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0
      refreshPanelLayout()
      handle?.setAttribute("aria-valuemax", String(maxPanelWidth()))
    })
  })
  window.addCleanup(() => {
    if (frame) cancelAnimationFrame(frame)
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    html().classList.remove("ai-resizing")
  })
}
