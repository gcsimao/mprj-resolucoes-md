const EYE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />' +
  '<circle cx="12" cy="12" r="3" />' +
  "</svg>"

function initCleanViewToggle() {
  const bar = document.getElementById("clean-view-bar") as HTMLElement | null
  const btn = document.getElementById("clean-view-btn") as HTMLButtonElement | null
  const hint = document.getElementById("clean-view-hint") as HTMLElement | null
  const article = document.querySelector("article") as HTMLElement | null

  if (!article) return

  // Nunca persiste em storage: toda abertura/retorno à página inicia no modo original (tachado)
  article.classList.remove("clean-view-unstrike")
  article.querySelectorAll(".clean-para-unstrike").forEach((el) => el.classList.remove("clean-para-unstrike"))
  article.querySelectorAll(".clean-para-eye-btn").forEach((el) => el.remove())

  const delNodes = Array.from(article.querySelectorAll("del"))
  if (delNodes.length === 0) {
    if (bar) bar.hidden = true
    return
  }

  const isRevoked = Boolean(article.querySelector(".res-status-revogada"))

  // 1) Normas totalmente revogadas: botão completo logo abaixo do callout, alinhado à direita
  if (isRevoked) {
    if (!bar || !btn) return

    const normaHeader = article.querySelector(".mgp-norma-header")
    const alertAfterHeader =
      normaHeader && normaHeader.nextElementSibling?.classList.contains("callout")
        ? normaHeader.nextElementSibling
        : null
    const anchor = alertAfterHeader || normaHeader || article.querySelector(".callout") || article.querySelector("ul")
    if (anchor && anchor.parentElement) {
      anchor.insertAdjacentElement("afterend", bar)
    }

    bar.hidden = false
    btn.setAttribute("aria-pressed", "false")
    btn.classList.remove("is-active")
    btn.title = "Visualização limpa (ler sem o risco de tachado)"
    if (hint) {
      hint.hidden = true
      hint.textContent = ""
    }

    let active = false
    const onClick = () => {
      active = !active
      btn.setAttribute("aria-pressed", String(active))
      btn.classList.toggle("is-active", active)
      article.classList.toggle("clean-view-unstrike", active)
      if (hint) {
        hint.hidden = !active
        hint.textContent = active ? "Tachado ocultado para leitura" : ""
      }
    }

    btn.addEventListener("click", onClick)
    window.addCleanup(() => {
      btn.removeEventListener("click", onClick)
      article.classList.remove("clean-view-unstrike")
    })
    return
  }

  // 2) Normas vigentes/alteradas (ou exauridas) com tachado parcial:
  //    sem botão no topo; apenas ícone discreto do olho ao final de cada parágrafo/item tachado
  if (bar) bar.hidden = true

  const struckBlocks = new Set<HTMLElement>()
  for (const delEl of delNodes) {
    // Ignora eventual tachado dentro do cabeçalho normativo ou callout de alerta
    if (delEl.closest(".mgp-norma-header, .callout")) continue
    const block = delEl.closest("p, li") as HTMLElement | null
    if (block && article.contains(block)) {
      struckBlocks.add(block)
    }
  }

  const cleanups: (() => void)[] = []
  for (const block of struckBlocks) {
    const eyeBtn = document.createElement("button")
    eyeBtn.type = "button"
    eyeBtn.className = "clean-para-eye-btn"
    eyeBtn.title = "Visualização limpa"
    eyeBtn.setAttribute("aria-label", "Visualização limpa deste parágrafo")
    eyeBtn.setAttribute("aria-pressed", "false")
    eyeBtn.innerHTML = EYE_SVG

    let paraClean = false
    const onParaClick = (ev: MouseEvent) => {
      ev.stopPropagation()
      paraClean = !paraClean
      block.classList.toggle("clean-para-unstrike", paraClean)
      eyeBtn.classList.toggle("is-active", paraClean)
      eyeBtn.setAttribute("aria-pressed", String(paraClean))
      eyeBtn.title = paraClean ? "Restaurar tachado" : "Visualização limpa"
    }

    eyeBtn.addEventListener("click", onParaClick)
    block.appendChild(eyeBtn)

    cleanups.push(() => {
      eyeBtn.removeEventListener("click", onParaClick)
      eyeBtn.remove()
      block.classList.remove("clean-para-unstrike")
    })
  }

  window.addCleanup(() => {
    for (const fn of cleanups) fn()
  })
}

document.addEventListener("nav", initCleanViewToggle)
