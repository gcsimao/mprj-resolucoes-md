// Estrela de favoritar nas páginas de norma e lei (FEAT-022). Injetada por script no cabeçalho
// da norma (.mgp-norma-header-top), sem mexer no HTML gerado pelo pipeline. Um clique alterna o
// favorito; quando favoritada, o chip ao lado escolhe a pasta (Dossiê) num popover leve.
// ATENÇÃO (GOTCHAS): ao editar com o iniciar.bat ligado, regrave o notes-panel.inline.ts.
import { computePosition, flip, offset, shift } from "@floating-ui/dom"
import { MAX_FOLDER_NAME, type UserDataStore } from "./user-data-store"
import { findBookmark, listFolders, moveBookmark, removeBookmark, setBookmark } from "./notes-model"
import { centerTop, currentNormTitle, showTip } from "./reading-actions"
import { button, el, headerHeight, icon } from "./reading-dom"
import { READING_ARTICLE_SELECTOR } from "./reading-scope"
import { folderPicker } from "./notes-panel-ui"

export interface StarHandle {
  /** Realinha a estrela com os dados (ex.: favorito removido pelo painel ou por outro aparelho). */
  sync(): void
  dispose(): void
}

export function mountStar(store: UserDataStore, slug: string): StarHandle | null {
  const header = document.querySelector<HTMLElement>(`${READING_ARTICLE_SELECTOR} .mgp-norma-header`)
  const top = header?.querySelector<HTMLElement>(".mgp-norma-header-top")
  if (!header || !top || top.querySelector(".mgp-star-wrap")) return null

  let popover: HTMLElement | null = null
  let disposed = false

  const wrap = el("span", "mgp-star-wrap")
  const star = button("mgp-btn-utility mgp-star-btn", "", () => toggle())
  star.appendChild(icon("star"))
  const chip = button("mgp-star-folder", "", () => (popover ? closePopover(true) : openPopover()))
  chip.setAttribute("aria-haspopup", "dialog")
  chip.setAttribute("aria-expanded", "false")
  chip.appendChild(icon("folder"))
  const chipName = el("span", "mgp-star-folder-name")
  chip.appendChild(chipName)
  chip.appendChild(icon("chevron"))
  wrap.append(star, chip)
  top.appendChild(wrap)

  const stamp = () => new Date().toISOString()

  function sync() {
    if (disposed) return
    const current = findBookmark(store.get(), slug)
    const on = !!current
    star.setAttribute("aria-pressed", on ? "true" : "false")
    const label = on ? "Remover dos favoritos" : "Adicionar aos favoritos"
    star.title = label
    star.setAttribute("aria-label", label)
    chip.hidden = !on
    chipName.textContent = current?.folder || "Sem pasta"
    const chipLabel = `Pasta do favorito: ${current?.folder || "Sem pasta"}. Trocar de pasta.`
    chip.title = "Escolher a pasta (Dossiê) deste favorito"
    chip.setAttribute("aria-label", chipLabel)
    if (!on) closePopover(false)
    else if (popover && !(document.activeElement instanceof HTMLInputElement && popover.contains(document.activeElement))) {
      renderPopover() // (com o nome da nova pasta sendo digitado, o redesenho espera)
    }
  }

  function toggle() {
    const now = stamp()
    const was = !!findBookmark(store.get(), slug)
    store.update((d) => {
      if (was) removeBookmark(d, slug, now)
      else setBookmark(d, { slug, normTitle: currentNormTitle(slug) }, now)
    })
    sync()
    showTip(was ? "Removida dos favoritos" : "Adicionada aos favoritos", centerTop(star.getBoundingClientRect()))
  }

  function renderPopover() {
    if (!popover) return
    const current = findBookmark(store.get(), slug)
    popover.replaceChildren()
    popover.appendChild(el("p", "mgp-star-popover-title", "Pasta (Dossiê)"))
    popover.appendChild(
      folderPicker({
        folders: listFolders(store.get()),
        current: current?.folder ?? "",
        maxLength: MAX_FOLDER_NAME,
        onPick: (folder) => {
          const now = stamp()
          store.update((d) => {
            moveBookmark(d, slug, folder, now)
          })
          closePopover(true)
          sync()
        },
        onCancel: () => closePopover(true),
      }),
    )
  }

  function position(focusWhenReady = false) {
    if (!popover) return
    const node = popover
    const top = headerHeight() + 8
    void computePosition(chip, node, {
      strategy: "fixed",
      placement: "bottom-end",
      middleware: [offset(6), flip({ padding: { top, bottom: 8 } }), shift({ padding: { top, left: 8, right: 8, bottom: 8 } })],
    }).then(({ x, y }) => {
      if (popover !== node) return
      node.style.left = `${Math.round(x)}px`
      node.style.top = `${Math.round(y)}px`
      node.classList.add("is-ready")
      // Só depois de visível o popover aceita foco (elemento com visibility: hidden não aceita)
      if (focusWhenReady) node.focus({ preventScroll: true })
    })
  }

  function openPopover() {
    if (popover || disposed) return
    popover = el("div", "mgp-star-popover")
    popover.setAttribute("role", "dialog")
    popover.setAttribute("aria-label", "Escolher a pasta do favorito")
    popover.tabIndex = -1
    document.body.appendChild(popover)
    chip.setAttribute("aria-expanded", "true")
    renderPopover()
    position(true)
  }

  function closePopover(returnFocus: boolean) {
    if (!popover) return
    popover.remove()
    popover = null
    chip.setAttribute("aria-expanded", "false")
    if (returnFocus && chip.isConnected && !chip.hidden) chip.focus({ preventScroll: true })
  }

  const onPointerDown = (e: Event) => {
    const target = e.target as Node | null
    if (popover && target && !popover.contains(target) && !chip.contains(target)) closePopover(false)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !popover) return
    // No campo "Nova pasta", Esc cancela só o campo (tratado pelo próprio seletor)
    if (e.target instanceof Element && e.target.classList.contains("mgp-folder-input")) return
    e.stopPropagation()
    e.preventDefault()
    closePopover(true)
  }
  let frame = 0
  const relayout = () => {
    if (!popover || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      position()
    })
  }
  // (position sem argumento: reposicionar não rouba o foco)
  document.addEventListener("pointerdown", onPointerDown, true)
  document.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("scroll", relayout, { passive: true, capture: true })
  window.addEventListener("resize", relayout)

  sync()

  return {
    sync,
    dispose() {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("scroll", relayout, { capture: true })
      window.removeEventListener("resize", relayout)
      closePopover(false)
      wrap.remove()
    },
  }
}
