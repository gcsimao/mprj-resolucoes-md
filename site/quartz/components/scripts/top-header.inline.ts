// Cabeçalho global (FEAT-013): Filtrar, Configurações e Entrar. O tema fica em
// top-header-theme.inline.ts (roda antes do DOM). Modal do Filtro e popover de Entrar moram no
// <body>, fora da barra, e são recriados sob demanda (o micromorph remove nós extras do <body>).
import { closeFilter, isFilterOpen, syncFilterBadge, toggleFilter } from "./acervo-filter-ui"
import { setupGlobalFilter } from "./acervo-filter-apply"

// ---------- Hook de login (OAuth Google entra depois, sem refatorar o cabeçalho) ----------

type AuthStatus = "signed-out" | "signed-in"

interface MprjAuthUser {
  name: string
  email?: string
  picture?: string
}

interface MprjAuth {
  status: AuthStatus
  user: MprjAuthUser | null
  /** Ainda sem provedor configurado: rejeita com "not-configured". */
  signIn(): Promise<void>
  signOut(): Promise<void>
  /** Avisa mudanças de sessão; devolve a função para cancelar. */
  onChange(cb: (auth: MprjAuth) => void): () => void
}

declare global {
  interface Window {
    __mprjAuth?: MprjAuth
  }
}

if (!window.__mprjAuth) {
  const listeners = new Set<(auth: MprjAuth) => void>()
  const auth: MprjAuth = {
    status: "signed-out",
    user: null,
    signIn: () => Promise.reject(new Error("not-configured")),
    signOut: async () => {
      auth.status = "signed-out"
      auth.user = null
      listeners.forEach((cb) => cb(auth))
      document.dispatchEvent(new CustomEvent("mprj:auth-change", { detail: { status: auth.status } }))
    },
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }
  window.__mprjAuth = auth
}

// ---------- Popover "Entrar" ----------

const POPOVER_ID = "mgp-auth-popover"
let popoverTrigger: HTMLElement | null = null

function buildPopover(): HTMLElement {
  const pop = document.createElement("div")
  pop.id = POPOVER_ID
  pop.className = "mgp-auth-popover"
  pop.setAttribute("role", "dialog")
  pop.setAttribute("aria-labelledby", "mgp-auth-title")
  pop.hidden = true

  const title = document.createElement("h2")
  title.id = "mgp-auth-title"
  title.className = "mgp-auth-title"
  title.textContent = "Você não está conectado"

  const text = document.createElement("p")
  text.className = "mgp-auth-text"
  text.textContent =
    "Ao entrar com sua conta Google, suas configurações, favoritos e anotações serão sincronizados entre dispositivos."

  const note = document.createElement("p")
  note.className = "mgp-auth-note"
  note.textContent = "Por enquanto, tudo fica salvo só neste navegador."

  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = "mgp-btn-secondary mgp-auth-google"
  btn.setAttribute("aria-disabled", "true")
  btn.title = "O login com Google ainda não está disponível"
  btn.textContent = "Conectar com Google (em breve)"
  btn.addEventListener("click", (e) => e.preventDefault())

  pop.append(title, text, note, btn)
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

function syncAuthLabel() {
  const auth = window.__mprjAuth
  const signedIn = auth?.status === "signed-in" && !!auth.user
  for (const label of document.querySelectorAll<HTMLElement>(".mgp-auth-label")) {
    label.textContent = signedIn ? auth!.user!.name : "Entrar"
  }
}

// ---------- Ligação por página (SPA) ----------

document.addEventListener("nav", () => {
  // Troca de página: nada de modal/popover aberto (e o micromorph já os retira do <body>)
  if (isFilterOpen()) closeFilter(false)
  closePopover(false)
  syncFilterBadge()
  syncAuthLabel()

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
  const onAuthChange = () => syncAuthLabel()

  filterBtn?.addEventListener("click", onFilter)
  settingsBtn?.addEventListener("click", onSettings)
  authBtn?.addEventListener("click", onAuth)
  document.addEventListener("mprj:auth-change", onAuthChange)
  window.addCleanup(() => {
    filterBtn?.removeEventListener("click", onFilter)
    settingsBtn?.removeEventListener("click", onSettings)
    authBtn?.removeEventListener("click", onAuth)
    document.removeEventListener("mprj:auth-change", onAuthChange)
  })

  // Filtro Global do Acervo (FEAT-014): faixa, menu, página e índices
  const onFilterChange = () => syncFilterBadge()
  document.addEventListener("mprj:filter-change", onFilterChange)
  window.addCleanup(() => document.removeEventListener("mprj:filter-change", onFilterChange))
  setupGlobalFilter()
})
