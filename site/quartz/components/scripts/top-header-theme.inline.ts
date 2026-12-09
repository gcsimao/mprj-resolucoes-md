// Tema claro/escuro do cabeçalho global (FEAT-013). Roda antes do DOM (sem piscar).
// Mesma chave (`theme`) e mesmo evento (`themechange`) do Darkmode do Quartz, mas o padrão é
// SEMPRE o tema claro: não segue o tema do sistema operacional (decisão do usuário, 08/12/2026).
type Theme = "light" | "dark"

const readSavedTheme = (): Theme => {
  try {
    return localStorage.getItem("theme") === "dark" ? "dark" : "light"
  } catch {
    return "light"
  }
}

document.documentElement.setAttribute("saved-theme", readSavedTheme())

const headerTheme = (): Theme =>
  document.documentElement.getAttribute("saved-theme") === "dark" ? "dark" : "light"

/** Ícone (via CSS no <html>), title e aria-label do botão seguem o tema atual. */
const syncThemeButtons = () => {
  const dark = headerTheme() === "dark"
  const label = dark ? "Mudar para tema claro" : "Mudar para tema escuro"
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".mgp-theme-toggle")) {
    btn.title = label
    btn.setAttribute("aria-label", label)
    btn.setAttribute("aria-pressed", dark ? "true" : "false")
  }
}

const switchTheme = () => {
  const next: Theme = headerTheme() === "dark" ? "light" : "dark"
  document.documentElement.setAttribute("saved-theme", next)
  try {
    localStorage.setItem("theme", next)
  } catch {
    // Sem storage (modo privado restrito): o tema vale só nesta página
  }
  syncThemeButtons()
  const event: CustomEventMap["themechange"] = new CustomEvent("themechange", {
    detail: { theme: next },
  })
  document.dispatchEvent(event)
}

// O tema também pode mudar por fora do botão (backup importado ou cópia da nuvem). Registrado
// uma única vez no carregamento, fora do `nav`: não se duplica entre navegações do SPA.
document.addEventListener("themechange", syncThemeButtons)

document.addEventListener("nav", () => {
  // O micromorph recria o <body> (e o cabeçalho) a cada navegação: sincroniza já no nav.
  syncThemeButtons()
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".mgp-theme-toggle")) {
    btn.addEventListener("click", switchTheme)
    window.addCleanup(() => btn.removeEventListener("click", switchTheme))
  }
})

export {}
