// Cabeçalho global (FEAT-013): Filtrar, Configurações e Entrar. O tema fica em
// top-header-theme.inline.ts (roda antes do DOM). Modal do Filtro e popover de Entrar moram no
// <body>, fora da barra, e são recriados sob demanda (o micromorph remove nós extras do <body>).
import { closeFilter, isFilterOpen, syncFilterBadge, toggleFilter } from "./acervo-filter-ui"
import { setupGlobalFilter } from "./acervo-filter-apply"
import { installGoogleAuth } from "./google-sync"
import { formatSyncTime, syncStateLabel } from "./account-types"
import { fillAvatar, makeEl as el, signInErrorText } from "./account-ui"
import { USER_DATA_EVENT, browserUserDataStore, type UserDataSource, type UserTheme } from "./user-data-store"

// ---------- Login com Google + sincronização (motor em google-sync.ts) ----------
// Instalado uma vez por carregamento; o estado vive em window.__mprjAuth e sobrevive ao SPA.

const auth = installGoogleAuth()
const userStore = browserUserDataStore()

// Tema <-> dados pessoais. A chave `theme` continua sendo a fonte lida antes da pintura
// (top-header-theme.inline.ts); aqui ela é espelhada no store para ir junto na sincronização.
const currentTheme = (): UserTheme =>
  document.documentElement.getAttribute("saved-theme") === "dark" ? "dark" : "light"

document.addEventListener("themechange", (e) => {
  const theme = e.detail.theme === "dark" ? "dark" : "light"
  if (userStore.get().preferences.theme === theme) return // veio da nuvem/backup: já está gravado
  userStore.update((draft) => {
    draft.preferences.theme = theme
  })
})

document.addEventListener(USER_DATA_EVENT, (e) => {
  const source = (e as CustomEvent<{ source?: UserDataSource }>).detail?.source
  if (source === "local") return
  // Nuvem ou backup importado: aplica o tema na hora, se mudou
  const theme = userStore.get().preferences.theme
  if (!theme || theme === currentTheme()) return
  document.documentElement.setAttribute("saved-theme", theme)
  try {
    localStorage.setItem("theme", theme)
  } catch {
    // Sem storage: o tema vale só nesta página
  }
  const event: CustomEventMap["themechange"] = new CustomEvent("themechange", { detail: { theme } })
  document.dispatchEvent(event)
})

// ---------- Popover "Entrar" / conta ----------

const POPOVER_ID = "mgp-auth-popover"
let popoverTrigger: HTMLElement | null = null
/** Mensagem do último clique em Entrar (cancelado, sem internet...). Some ao reabrir. */
let signInMessage = ""
let signingIn = false

function button(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const btn = el("button", cls, text)
  btn.type = "button"
  btn.addEventListener("click", onClick)
  return btn
}

function startSignIn() {
  if (signingIn) return
  signingIn = true
  signInMessage = ""
  renderPopover()
  auth
    .signIn()
    .catch((err: unknown) => {
      signInMessage = signInErrorText(err instanceof Error ? err.message : "")
    })
    .finally(() => {
      signingIn = false
      renderPopover()
    })
}

function renderSignedOut(pop: HTMLElement) {
  const title = el("h2", "mgp-auth-title", "Entrar com sua conta Google")
  title.id = "mgp-auth-title"
  const text = el(
    "p",
    "mgp-auth-text",
    "Suas preferências e, em breve, favoritos e anotações ficam sincronizados entre seus dispositivos.",
  )
  const note = el(
    "p",
    "mgp-auth-note",
    "Os dados ficam em uma pasta oculta do seu próprio Google Drive. Sem entrar, tudo continua salvo só neste navegador.",
  )
  const btn = button("mgp-btn-primary mgp-auth-google", signingIn ? "Abrindo o Google…" : "Entrar com Google", () => {
    if (!auth.configured || signingIn) return
    startSignIn()
  })
  if (!auth.configured) {
    btn.setAttribute("aria-disabled", "true")
    btn.title = "Falta configurar o login com Google neste site"
  } else if (signingIn) {
    btn.setAttribute("aria-disabled", "true")
    btn.title = "Conclua o login na janela do Google"
  }
  const status = el("p", "mgp-auth-status-msg", auth.configured ? signInMessage : signInErrorText("not-configured"))
  status.setAttribute("role", "status")
  status.hidden = !status.textContent
  pop.replaceChildren(title, text, note, btn, status)
}

function renderSignedIn(pop: HTMLElement) {
  const user = auth.user
  const head = el("div", "mgp-auth-account")
  const avatar = el("span", "mgp-auth-avatar mgp-auth-avatar--lg")
  avatar.setAttribute("aria-hidden", "true")
  fillAvatar(avatar, user)
  const who = el("div", "mgp-auth-who")
  const name = el("h2", "mgp-auth-title", user?.name ?? "Conta Google")
  name.id = "mgp-auth-title"
  who.append(name)
  if (user?.email) who.append(el("p", "mgp-auth-email", user.email))
  head.append(avatar, who)

  const state = el("p", "mgp-auth-sync")
  state.setAttribute("role", "status")
  const dot = el("span", "mgp-auth-dot")
  dot.dataset.state = auth.syncState
  dot.setAttribute("aria-hidden", "true")
  const when = formatSyncTime(auth.lastSyncAt)
  const label = el("span", "mgp-auth-sync-label", syncStateLabel(auth.syncState))
  state.append(dot, label)
  if (when) state.append(el("span", "mgp-auth-sync-when", `Última sincronização: ${when}`))

  const nodes: HTMLElement[] = [head, state]
  const detail =
    auth.lastError ??
    (auth.syncState === "pending"
      ? "O acesso ao Google expirou. Clique em Reconectar para salvar suas alterações na nuvem."
      : auth.syncState === "offline"
        ? "Suas alterações ficam salvas neste navegador e sobem quando a internet voltar."
        : "")
  if (detail) nodes.push(el("p", "mgp-auth-note", detail))

  const busy = auth.syncState === "syncing"
  const syncBtn = button(
    "mgp-btn-secondary",
    auth.syncState === "pending" ? "Reconectar" : "Sincronizar agora",
    () => {
      if (auth.syncState !== "syncing") void auth.syncNow()
    },
  )
  if (busy) {
    syncBtn.setAttribute("aria-disabled", "true")
    syncBtn.title = "Sincronização em andamento"
  }
  const dataBtn = button("mgp-btn-tertiary", "Conta e dados", () => {
    const trigger = popoverTrigger
    closePopover(false)
    document.dispatchEvent(new CustomEvent("mprj:open-settings", { detail: { trigger, tab: "conta" } }))
  })
  const outBtn = button("mgp-btn-tertiary mgp-auth-signout", "Sair", () => {
    void auth.signOut()
  })
  outBtn.title = "Desconecta a conta. Os dados deste navegador não são apagados."
  const actions = el("div", "mgp-auth-actions")
  actions.append(syncBtn, dataBtn, outBtn)
  nodes.push(actions)
  pop.replaceChildren(...nodes)
}

function renderPopover() {
  const pop = document.getElementById(POPOVER_ID)
  if (!pop) return
  const hadFocus = pop.contains(document.activeElement)
  if (auth.status === "signed-in" && auth.user) renderSignedIn(pop)
  else renderSignedOut(pop)
  if (hadFocus && !pop.hidden) pop.focus({ preventScroll: true })
  if (!pop.hidden && popoverTrigger?.isConnected) positionPopover(pop, popoverTrigger)
}

function buildPopover(): HTMLElement {
  const pop = document.createElement("div")
  pop.id = POPOVER_ID
  pop.className = "mgp-auth-popover"
  pop.setAttribute("role", "dialog")
  pop.setAttribute("aria-labelledby", "mgp-auth-title")
  pop.hidden = true

  pop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      closePopover(true)
    }
  })
  return pop
}

function getPopover(): HTMLElement {
  const existing = document.getElementById(POPOVER_ID)
  if (existing) return existing
  const pop = buildPopover()
  document.body.appendChild(pop)
  return pop
}

function positionPopover(pop: HTMLElement, trigger: HTMLElement) {
  const r = trigger.getBoundingClientRect()
  const margin = 8
  // Abaixo da borda do cabeçalho (o botão termina antes dela)
  const headerBottom = trigger.closest(".mgp-top-header")?.getBoundingClientRect().bottom ?? r.bottom
  pop.style.top = `${Math.round(Math.max(r.bottom, headerBottom) + 6)}px`
  const width = pop.offsetWidth
  const right = Math.min(window.innerWidth - margin, r.right)
  pop.style.left = `${Math.max(margin, Math.round(right - width))}px`
}

function onOutsidePointer(e: PointerEvent) {
  const pop = document.getElementById(POPOVER_ID)
  const t = e.target as Node
  if (!pop || pop.hidden) return
  if (pop.contains(t) || popoverTrigger?.contains(t)) return
  closePopover(false)
}

function onViewportChange() {
  const pop = document.getElementById(POPOVER_ID)
  if (pop && !pop.hidden && popoverTrigger?.isConnected) positionPopover(pop, popoverTrigger)
}

function openPopover(trigger: HTMLElement) {
  const pop = getPopover()
  popoverTrigger = trigger
  if (!signingIn) signInMessage = ""
  renderPopover()
  // Clicou em Entrar: já vai buscando o script do Google, para o login abrir sem demora
  if (auth.status === "signed-out") auth.prepare()
  pop.hidden = false
  positionPopover(pop, trigger)
  trigger.setAttribute("aria-expanded", "true")
  pop.setAttribute("tabindex", "-1")
  pop.focus({ preventScroll: true })
  document.addEventListener("pointerdown", onOutsidePointer, true)
  window.addEventListener("resize", onViewportChange)
}

function closePopover(restoreFocus: boolean) {
  const pop = document.getElementById(POPOVER_ID)
  if (pop) pop.hidden = true
  document.removeEventListener("pointerdown", onOutsidePointer, true)
  window.removeEventListener("resize", onViewportChange)
  for (const b of document.querySelectorAll(".mgp-auth-trigger")) b.setAttribute("aria-expanded", "false")
  if (restoreFocus && popoverTrigger?.isConnected) popoverTrigger.focus({ preventScroll: true })
  popoverTrigger = null
}

/** Botão do cabeçalho: "Entrar" ou avatar + pontinho de estado da nuvem. */
function syncAuthTrigger() {
  const signedIn = auth.status === "signed-in" && !!auth.user
  const stateText = syncStateLabel(auth.syncState)
  for (const btn of document.querySelectorAll<HTMLElement>(".mgp-auth-trigger")) {
    btn.classList.toggle("is-signed-in", signedIn)
    const avatar = btn.querySelector<HTMLElement>(".mgp-auth-avatar")
    const dot = btn.querySelector<HTMLElement>(".mgp-auth-dot")
    const label = btn.querySelector<HTMLElement>(".mgp-auth-label")
    if (label) label.textContent = "Entrar"
    if (avatar) {
      avatar.hidden = !signedIn
      if (signedIn) fillAvatar(avatar, auth.user)
      else {
        avatar.replaceChildren()
        delete avatar.dataset.avatarKey
      }
    }
    if (dot) {
      dot.hidden = !signedIn
      dot.dataset.state = auth.syncState
    }
    const title = signedIn ? `${auth.user!.name} · ${stateText}` : "Entrar com sua conta"
    btn.title = title
    if (signedIn) btn.setAttribute("aria-label", `Conta: ${title}`)
    else btn.removeAttribute("aria-label")
  }
}

// Uma vez por carregamento (o motor avisa por callback; não depende de nós do <body>)
auth.onChange(() => {
  syncAuthTrigger()
  renderPopover()
})

// ---------- Ligação por página (SPA) ----------

document.addEventListener("nav", () => {
  // Troca de página: nada de modal/popover aberto (e o micromorph já os retira do <body>)
  if (isFilterOpen()) closeFilter(false)
  closePopover(false)
  syncFilterBadge()
  syncAuthTrigger()

  const header = document.querySelector<HTMLElement>(".mgp-top-header")
  if (!header) return

  // Botão Início aceso só na Home
  const home = header.querySelector<HTMLElement>(".mgp-top-header-home")
  const isHome = (document.body.dataset.slug || "index") === "index"
  home?.classList.toggle("is-active", isHome)
  if (isHome) home?.setAttribute("aria-current", "page")
  else home?.removeAttribute("aria-current")
  const baseDir = header.dataset.baseUrl || "."

  const filterBtn = header.querySelector<HTMLButtonElement>(".mgp-filter-trigger")
  const settingsBtn = header.querySelector<HTMLButtonElement>(".mgp-settings-trigger")
  const authBtn = header.querySelector<HTMLButtonElement>(".mgp-auth-trigger")
  const notesBtn = header.querySelector<HTMLButtonElement>(".mgp-notes-trigger")

  const onFilter = () => toggleFilter(filterBtn, baseDir)
  const onSettings = () => {
    closePopover(false)
    document.dispatchEvent(new CustomEvent("mprj:open-settings", { detail: { trigger: settingsBtn } }))
  }
  const onAuth = () => {
    const pop = document.getElementById(POPOVER_ID)
    if (pop && !pop.hidden) closePopover(true)
    else if (authBtn) openPopover(authBtn)
  }

  // Meu Acervo (FEAT-022): o painel, o estado do botão e o contador são do notes-panel.inline.ts
  const onNotes = () => {
    closePopover(false)
    document.dispatchEvent(new CustomEvent("mprj:notes-toggle", { detail: { trigger: notesBtn } }))
  }

  notesBtn?.addEventListener("click", onNotes)
  filterBtn?.addEventListener("click", onFilter)
  settingsBtn?.addEventListener("click", onSettings)
  authBtn?.addEventListener("click", onAuth)
  window.addCleanup(() => {
    notesBtn?.removeEventListener("click", onNotes)
    filterBtn?.removeEventListener("click", onFilter)
    settingsBtn?.removeEventListener("click", onSettings)
    authBtn?.removeEventListener("click", onAuth)
  })

  // Filtro Global do Acervo (FEAT-014): faixa, menu, página e índices
  const onFilterChange = () => syncFilterBadge()
  document.addEventListener("mprj:filter-change", onFilterChange)
  window.addCleanup(() => document.removeEventListener("mprj:filter-change", onFilterChange))
  setupGlobalFilter()
})
