// Aba "Conta e Dados" da modal de Configurações: conta Google, backup (.json) e cópia na nuvem.
// O motor de login/sincronização roda no pacote do cabeçalho; aqui só se usa window.__mprjAuth
// e o store local. A chave de API do Assistente IA nunca entra no backup (ver user-data-store.ts).
import { AUTH_EVENT, formatSyncTime, syncStateLabel } from "./account-types"
import { fillAvatar, makeEl as el, signInErrorText } from "./account-ui"
import {
  browserUserDataStore,
  exportFileName,
  mergeUserData,
  parseUserData,
  serializeUserData,
} from "./user-data-store"
import { isSearchTelemetryEnabled, setSearchTelemetryEnabled } from "./telemetry"

type OnFn = (el: EventTarget | null, evt: string, fn: EventListenerOrEventListenerObject) => void

const MAX_BACKUP_BYTES = 5 * 1024 * 1024

// Estado transitório no módulo: sobrevive ao re-render e ao SPA
let signingIn = false
let accountMessage = ""
let confirmingDelete = false
let deleting = false

export function setupAccountSettings(root: HTMLElement, on: OnFn) {
  const accountBox = root.querySelector<HTMLElement>("#ai-account-box")
  const cloudBox = root.querySelector<HTMLElement>("#ai-account-cloud")
  const exportBtn = root.querySelector<HTMLButtonElement>("#ai-data-export")
  const importBtn = root.querySelector<HTMLButtonElement>("#ai-data-import")
  const fileInput = root.querySelector<HTMLInputElement>("#ai-data-file")
  const result = root.querySelector<HTMLElement>("#ai-data-result")
  if (!accountBox || !cloudBox) return

  const store = browserUserDataStore()
  let disposed = false
  window.addCleanup(() => {
    disposed = true
  })

  const button = (cls: string, text: string, onClick: () => void): HTMLButtonElement => {
    const btn = el("button", cls, text)
    btn.type = "button"
    btn.addEventListener("click", onClick)
    return btn
  }

  function showResult(text: string, ok: boolean) {
    if (!result) return
    result.textContent = text
    result.classList.toggle("ok", ok)
    result.classList.toggle("err", !ok)
    result.hidden = !text
  }

  // ---------- Conta Google ----------

  function renderAccount() {
    if (disposed || !accountBox) return
    const auth = window.__mprjAuth
    const nodes: HTMLElement[] = []

    if (!auth || auth.status !== "signed-in" || !auth.user) {
      nodes.push(
        el(
          "p",
          "ai-account-text",
          "Entre com sua conta Google para manter suas preferências e, em breve, favoritos e anotações sincronizados entre seus dispositivos.",
        ),
      )
      const configured = !!auth?.configured
      const btn = button("ai-btn-primary", signingIn ? "Abrindo o Google…" : "Entrar com Google", () => {
        if (!auth || !configured || signingIn) return
        signingIn = true
        accountMessage = ""
        renderAccount()
        auth
          .signIn()
          .catch((err: unknown) => {
            accountMessage = signInErrorText(err instanceof Error ? err.message : "")
          })
          .finally(() => {
            signingIn = false
            renderAccount()
          })
      })
      if (!configured) {
        btn.setAttribute("aria-disabled", "true")
        btn.title = "Falta configurar o login com Google neste site"
      } else if (signingIn) {
        btn.setAttribute("aria-disabled", "true")
        btn.title = "Conclua o login na janela do Google"
      }
      const row = el("div", "ai-account-actions")
      row.append(btn)
      nodes.push(row)
      const msg = el("p", "ai-account-msg", configured ? accountMessage : signInErrorText("not-configured"))
      msg.setAttribute("role", "status")
      msg.hidden = !msg.textContent
      nodes.push(msg)
    } else {
      const head = el("div", "ai-account-head")
      const avatar = el("span", "mgp-auth-avatar mgp-auth-avatar--lg")
      avatar.setAttribute("aria-hidden", "true")
      fillAvatar(avatar, auth.user)
      const who = el("div", "ai-account-who")
      who.append(el("strong", "ai-account-name", auth.user.name))
      if (auth.user.email) who.append(el("span", "ai-account-email", auth.user.email))
      head.append(avatar, who)

      const state = el("p", "ai-account-sync")
      state.setAttribute("role", "status")
      const dot = el("span", "mgp-auth-dot")
      dot.dataset.state = auth.syncState
      dot.setAttribute("aria-hidden", "true")
      state.append(dot, el("span", "ai-account-sync-label", syncStateLabel(auth.syncState)))
      const when = formatSyncTime(auth.lastSyncAt)
      if (when) state.append(el("span", "ai-account-sync-when", `Última sincronização: ${when}`))
      nodes.push(head, state)

      const detail =
        auth.lastError ??
        (auth.syncState === "pending"
          ? "O acesso ao Google expirou. Clique em Reconectar para salvar suas alterações na nuvem."
          : auth.syncState === "offline"
            ? "Suas alterações ficam salvas neste navegador e sobem quando a internet voltar."
            : "")
      if (detail) nodes.push(el("p", "ai-account-msg", detail))

      const syncBtn = button(
        "ai-btn-secondary",
        auth.syncState === "pending" ? "Reconectar" : "Sincronizar agora",
        () => {
          if (auth.syncState !== "syncing") void auth.syncNow()
        },
      )
      if (auth.syncState === "syncing") {
        syncBtn.setAttribute("aria-disabled", "true")
        syncBtn.title = "Sincronização em andamento"
      }
      const outBtn = button("ai-btn-secondary", "Sair", () => {
        confirmingDelete = false
        void auth.signOut()
      })
      outBtn.title = "Desconecta a conta. Os dados deste navegador não são apagados."
      const row = el("div", "ai-account-actions")
      row.append(syncBtn, outBtn)
      nodes.push(row)
    }
    const hadFocus = accountBox.contains(document.activeElement)
    accountBox.replaceChildren(...nodes)
    if (hadFocus) accountBox.querySelector<HTMLElement>("button")?.focus({ preventScroll: true })
    renderCloud()
  }

  // ---------- Apagar cópia na nuvem (confirmação inline, nunca confirm() nativo) ----------

  function renderCloud(focus?: "cancel" | "trigger") {
    if (disposed || !cloudBox) return
    const auth = window.__mprjAuth
    const signedIn = !!auth && auth.status === "signed-in"
    cloudBox.hidden = !signedIn
    if (!signedIn) {
      confirmingDelete = false
      cloudBox.replaceChildren()
      return
    }
    if (!confirmingDelete) {
      const trigger = button("ai-btn-danger ai-account-delete", "Apagar cópia na nuvem", () => {
        confirmingDelete = true
        renderCloud("cancel")
      })
      trigger.title = "Remove o arquivo da pasta oculta do seu Google Drive"
      cloudBox.replaceChildren(trigger)
      if (focus === "trigger") trigger.focus({ preventScroll: true })
      return
    }
    const box = el("div", "ai-account-confirm")
    const msg = el(
      "p",
      "ai-account-confirm-text",
      "Apagar a cópia salva no seu Google Drive? Os dados deste navegador continuam aqui.",
    )
    msg.setAttribute("role", "status")
    const row = el("div", "ai-account-confirm-actions")
    const yes = button("ai-btn-danger ai-account-destructive", deleting ? "Apagando…" : "Apagar cópia", () => {
      if (deleting || !auth) return
      deleting = true
      renderCloud()
      auth
        .deleteCloudCopy()
        .then(() => showResult("Cópia na nuvem apagada. Uma nova será criada na próxima alteração.", true))
        .catch(() => showResult("Não foi possível apagar a cópia na nuvem agora. Tente de novo.", false))
        .finally(() => {
          deleting = false
          confirmingDelete = false
          renderCloud("trigger")
        })
    })
    if (deleting) yes.setAttribute("aria-disabled", "true")
    const no = button("ai-btn-secondary", "Cancelar", () => {
      if (deleting) return
      confirmingDelete = false
      renderCloud("trigger")
    })
    row.append(yes, no)
    box.append(msg, row)
    cloudBox.replaceChildren(box)
    if (focus === "cancel") no.focus({ preventScroll: true })
  }

  // ---------- Backup ----------

  on(exportBtn, "click", () => {
    try {
      // octet-stream: o navegador nunca tenta pré-visualizar o JSON, sempre baixa
      const blob = new Blob([serializeUserData(store.get())], { type: "application/octet-stream" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = exportFileName()
      link.hidden = true
      // O roteador SPA (spa.inline.ts) escuta cliques em <a> na window e trataria o blob: como
      // navegação de página. data-router-ignore é o atributo que ele respeita; o stopPropagation
      // impede que o clique chegue até ele.
      link.dataset.routerIgnore = ""
      link.addEventListener("click", (e) => e.stopPropagation())
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      showResult(`Backup salvo como ${link.download}.`, true)
    } catch {
      showResult("Não foi possível gerar o backup neste navegador.", false)
    }
  })

  on(importBtn, "click", () => fileInput?.click())

  on(fileInput, "change", () => {
    const file = fileInput?.files?.[0]
    if (!file || !fileInput) return
    const finish = (text: string, ok: boolean) => {
      // Zera o campo: permite escolher o mesmo arquivo de novo sem recarregar a página
      fileInput.value = ""
      if (!disposed) showResult(text, ok)
    }
    if (file.size > MAX_BACKUP_BYTES) {
      finish("Arquivo grande demais para ser um backup desta wiki.", false)
      return
    }
    file
      .text()
      .then((text) => {
        const data = parseUserData(text)
        if (!data) {
          finish("Este arquivo não é um backup válido desta wiki (esperado: versão 1).", false)
          return
        }
        // Junta com o que já existe (item mais recente vence; o que foi apagado depois do backup
        // continua apagado). touch: carimba agora; o evento agenda o envio à nuvem.
        store.replace(mergeUserData(store.get(), data), { source: "import", touch: true })
        const synced = window.__mprjAuth?.status === "signed-in"
        finish(
          synced
            ? "Backup importado e juntado aos seus dados. A cópia na nuvem será atualizada."
            : "Backup importado e juntado aos seus dados.",
          true,
        )
      })
      .catch(() => finish("Não foi possível ler o arquivo.", false))
  })

  // ---------- Privacidade e Telemetria (opt-out da contagem anônima da busca) ----------

  const telemetryToggle = root.querySelector<HTMLInputElement>("#ai-search-telemetry")
  if (telemetryToggle) telemetryToggle.checked = isSearchTelemetryEnabled()
  on(telemetryToggle, "change", () => {
    if (telemetryToggle) setSearchTelemetryEnabled(telemetryToggle.checked)
  })

  on(document as unknown as EventTarget, AUTH_EVENT, () => renderAccount())
  renderAccount()
}
