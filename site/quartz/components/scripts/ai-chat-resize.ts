// Painel lateral redimensionável do Assistente IA (desktop ≥ 1024px) e adaptação da wiki ao espaço que sobra.
// A largura fica em --ai-panel-width no <html> (sobrevive à navegação SPA; o micromorph reescreve só o <body>).
// Classes no <html>: ai-compact-right (sem "Nesta página") e ai-compact-left (sem o menu da esquerda).
// Docks simétricos (FEAT-022): à esquerda o painel "Meu Acervo" (html.mgp-notes-open, largura fixa)
// e à direita este painel. syncCompactClasses() decide, só pelo que está no <html> e na janela:
// (a) se o Meu Acervo cabe acoplado ou abre sobreposto (html.mgp-notes-overlay) e (b) quais colunas
// da wiki somem. Não guarda estado de módulo: o pacote do Meu Acervo importa a mesma função.
// A conta e os limiares ficam em compact-layout.ts (função pura, testada); desde o FEAT-023 ela vale
// também sem painel nenhum aberto (só a largura da janela), acima de 800px.
import { DESKTOP_MIN, computeCompactState } from "./compact-layout"

export { NOTES_MIN_CENTER, NOTES_PANEL_WIDTH } from "./compact-layout"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

export const PANEL_WIDTH_KEY = "mprj_ai_panel_width"
export const PANEL_DEFAULT = 400
const PANEL_MIN = 340
const PANEL_MAX = 760
const KEY_STEP = 16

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

/** Largura só visual do drawer durante o arraste: o dock (--ds-dock-right-width) não muda. */
function applyPreview(w: number | null): void {
  if (w === null) html().style.removeProperty("--ai-preview-width")
  else html().style.setProperty("--ai-preview-width", `${w}px`)
}

function persistWidth(w: number): void {
  try {
    if (w === PANEL_DEFAULT) localStorage.removeItem(PANEL_WIDTH_KEY)
    else localStorage.setItem(PANEL_WIDTH_KEY, String(w))
  } catch {
    // storage bloqueado: a largura vale só nesta página
  }
}

function compactStateFor(notesOpen: boolean) {
  const root = html()
  return computeCompactState({
    viewport: viewportW(),
    innerWidth: window.innerWidth,
    chatOpen: root.classList.contains("ai-chat-open"),
    fullscreen: root.classList.contains("ai-chat-fullscreen"),
    notesOpen,
    panelWidth: preferredPanelWidth(),
  })
}

/** Liga/desliga as colunas da wiki conforme o espaço restante ao lado do painel. */
export function syncCompactClasses(): void {
  const root = html()
  const next = compactStateFor(root.classList.contains("mgp-notes-open"))
  root.classList.toggle("mgp-notes-overlay", next.notesOverlay)
  root.classList.toggle("ai-compact-right", next.compactRight)
  root.classList.toggle("ai-compact-left", next.compactLeft)
}

/** Se o Meu Acervo, ao abrir agora, ficaria sobreposto (gaveta) em vez de acoplado. Só lê. */
export function notesWouldOverlay(): boolean {
  return compactStateFor(true).notesOverlay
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
    // Ao soltar, tudo na mesma tarefa (um único quadro): largura final no token do dock, prévia
    // removida, grava e recalcula as colunas da wiki uma vez só
    if (moved) setWidth(viewportW() - pendingX, handle) // clique simples (ou duplo) não mexe na largura
    applyPreview(null)
    html().classList.remove("ai-resizing")
    if (!moved) refreshPanelLayout()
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
      // Durante o arraste só o drawer muda de largura, por cima da borda da página: o dock fica
      // congelado e as colunas da wiki só se ajustam ao soltar (sem reflow a cada pixel)
      const w = clampPanelWidth(viewportW() - pendingX)
      applyPreview(w)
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
    applyPreview(null)
    html().classList.remove("ai-resizing")
  })
}
