// Login com Google (GIS) + cópia privada dos dados pessoais no Google Drive (appDataFolder).
// Roda só no pacote do cabeçalho e se expõe em window.__mprjAuth (contrato em account-types.ts).
// - O script do Google só é carregado quando o usuário clica em Entrar ou já tem sessão salva.
// - O access_token fica EXCLUSIVAMENTE em memória; em localStorage vai só o perfil para exibição.
// - Trabalho em andamento vive no escopo do módulo: navegar pelo site (SPA) não o interrompe.
import {
  DRIVE_APPDATA_SCOPE,
  DRIVE_FILE_NAME,
  GIS_SCRIPT_URL,
  GOOGLE_CLIENT_ID,
  GOOGLE_SCOPES,
} from "./google-config"
import { AUTH_EVENT, type MprjAuth, type MprjAuthUser, type SyncState } from "./account-types"
import {
  USER_DATA_EVENT,
  browserUserDataStore,
  sanitizeUserData,
  serializeUserData,
  type UserData,
  type UserDataSource,
} from "./user-data-store"
import { decideRefresh, planSync } from "./sync-plan"

const PROFILE_KEY = "mprj_google_profile_v1"
/** { lastSyncAt, syncedUpdatedAt }: sabe, após recarregar, se há alteração local ainda não enviada. */
const META_KEY = "mprj_google_sync_meta_v1"
/** sessionStorage: a busca silenciosa ao abrir é tentada uma única vez por aba. */
const PULL_FLAG = "mprj_google_pull_tried_v1"
const DEBOUNCE_MS = 2500
const DRIVE_API = "https://www.googleapis.com/drive/v3/files"
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files"
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"

// ---------- Tipos mínimos do GIS ----------

interface TokenResponse {
  access_token?: string
  expires_in?: number | string
  error?: string
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string; hint?: string }): void
}

interface GisOauth2 {
  initTokenClient(config: {
    client_id: string
    scope: string
    callback: (resp: TokenResponse) => void
    error_callback?: (err: { type?: string }) => void
  }): TokenClient
  revoke(token: string, done?: () => void): void
  hasGrantedAllScopes(resp: TokenResponse, ...scopes: string[]): boolean
}

const gisOauth2 = (): GisOauth2 | undefined =>
  (window as unknown as { google?: { accounts?: { oauth2?: GisOauth2 } } }).google?.accounts?.oauth2

/** O acesso precisa de um clique do usuário (renovação silenciosa bloqueada ou negada). */
class NeedsUserError extends Error {}
/** O usuário entrou, mas não autorizou a pasta de dados do Drive. */
class NoDriveScopeError extends Error {}

// ---------- Armazenamento pequeno e tolerante a falhas ----------

function readJson<T>(storage: () => Storage, key: string): T | null {
  try {
    const text = storage().getItem(key)
    return text ? (JSON.parse(text) as T) : null
  } catch {
    return null
  }
}

function writeJson(storage: () => Storage, key: string, value: unknown | null) {
  try {
    if (value === null) storage().removeItem(key)
    else storage().setItem(key, JSON.stringify(value))
  } catch {
    // Sem storage: vale só nesta página
  }
}

const local = () => window.localStorage
const session = () => window.sessionStorage

interface SavedProfile {
  email?: string
  name?: string
  picture?: string
  connected?: boolean
}

interface SyncMeta {
  lastSyncAt?: string
  syncedUpdatedAt?: string
}

function readProfile(): MprjAuthUser | null {
  const p = readJson<SavedProfile>(local, PROFILE_KEY)
  if (!p || p.connected !== true) return null
  const email = typeof p.email === "string" ? p.email : undefined
  const name = typeof p.name === "string" && p.name ? p.name : (email ?? "Conta Google")
  const picture = typeof p.picture === "string" && /^https:\/\//.test(p.picture) ? p.picture : undefined
  return { name, email, picture }
}

// ---------- Motor ----------

export function installGoogleAuth(): MprjAuth {
  if (window.__mprjAuth) return window.__mprjAuth

  const store = browserUserDataStore()
  const listeners = new Set<(auth: MprjAuth) => void>()
  const configured = GOOGLE_CLIENT_ID.trim().length > 0

  let token: string | null = null
  let tokenExpiresAt = 0
  let tokenClient: TokenClient | null = null
  let gisLoading: Promise<GisOauth2> | null = null
  let pendingToken: { resolve: (t: string) => void; reject: (e: Error) => void; timer: number } | null = null
  let fileId: string | null = null
  let debounceTimer: number | null = null
  let queue: Promise<void> = Promise.resolve()
  let firstSyncDone = false
  /** O usuário apagou a cópia da nuvem: nada de recriá-la sozinho ao voltar para a aba. */
  let cloudDeleted = false

  const savedUser = configured ? readProfile() : null
  const meta: SyncMeta = readJson<SyncMeta>(local, META_KEY) ?? {}

  const auth: MprjAuth = {
    status: savedUser ? "signed-in" : "signed-out",
    user: savedUser,
    configured,
    syncState: savedUser ? "idle" : "signed-out",
    lastSyncAt: savedUser && typeof meta.lastSyncAt === "string" ? meta.lastSyncAt : null,
    lastError: null,
    prepare: () => {
      if (configured) void loadGis().catch(() => {})
    },
    signIn,
    signOut,
    syncNow,
    deleteCloudCopy,
    onChange: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }

  function notify() {
    listeners.forEach((cb) => {
      try {
        cb(auth)
      } catch {
        // um ouvinte com erro não derruba os outros
      }
    })
    document.dispatchEvent(
      new CustomEvent(AUTH_EVENT, { detail: { status: auth.status, syncState: auth.syncState } }),
    )
  }

  function setState(state: SyncState, error: string | null = null) {
    auth.syncState = state
    auth.lastError = error
    notify()
  }

  const isDirty = () => store.get().updatedAt !== (meta.syncedUpdatedAt ?? "")

  function markSynced(data: UserData) {
    meta.lastSyncAt = new Date().toISOString()
    meta.syncedUpdatedAt = data.updatedAt
    writeJson(local, META_KEY, meta)
    auth.lastSyncAt = meta.lastSyncAt
  }

  // ----- GIS sob demanda -----

  function loadGis(): Promise<GisOauth2> {
    const ready = gisOauth2()
    if (ready) return Promise.resolve(ready)
    if (gisLoading) return gisLoading
    gisLoading = new Promise<GisOauth2>((resolve, reject) => {
      const fail = () => {
        gisLoading = null
        reject(new TypeError("gis-load-failed"))
      }
      const done = () => {
        const api = gisOauth2()
        if (api) resolve(api)
        else fail()
      }
      let script = document.querySelector<HTMLScriptElement>("script[data-mprj-gis]")
      if (!script) {
        script = document.createElement("script")
        script.src = GIS_SCRIPT_URL
        script.async = true
        script.defer = true
        script.dataset.mprjGis = "1"
        // Sem isto o SPA remove do <head> tudo que não está marcado, na próxima navegação
        script.setAttribute("data-persist", "")
        document.head.appendChild(script)
      }
      script.addEventListener("load", done, { once: true })
      script.addEventListener(
        "error",
        () => {
          script?.remove()
          fail()
        },
        { once: true },
      )
    })
    return gisLoading
  }

  function settleToken(result: { token?: string; error?: Error }) {
    const p = pendingToken
    if (!p) return
    pendingToken = null
    window.clearTimeout(p.timer)
    if (result.token) p.resolve(result.token)
    else p.reject(result.error ?? new NeedsUserError("token"))
  }

  /**
   * interactive = veio de um clique: pode mostrar a janela do Google.
   * Sem clique, o pedido é "silencioso" (prompt vazio + hint): se o navegador barrar a janela ou
   * o Google exigir interação, falha com NeedsUserError e o estado vira "pendente".
   */
  async function requestToken(interactive: boolean): Promise<string> {
    const oauth2 = await loadGis()
    if (pendingToken) settleToken({ error: new NeedsUserError("superseded") })
    if (!tokenClient) {
      tokenClient = oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: GOOGLE_SCOPES,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            settleToken({ error: new NeedsUserError(resp.error || "no-token") })
            return
          }
          if (!oauth2.hasGrantedAllScopes(resp, DRIVE_APPDATA_SCOPE)) {
            settleToken({ error: new NoDriveScopeError("no-drive-scope") })
            return
          }
          token = resp.access_token
          const seconds = Number(resp.expires_in) || 3600
          tokenExpiresAt = Date.now() + Math.max(60, seconds - 90) * 1000
          settleToken({ token })
        },
        error_callback: (err) => settleToken({ error: new NeedsUserError(err?.type || "popup") }),
      })
    }
    const client = tokenClient
    const email = auth.user?.email
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(
        () => settleToken({ error: new NeedsUserError("timeout") }),
        interactive ? 180000 : 12000,
      )
      pendingToken = { resolve, reject, timer }
      client.requestAccessToken({
        prompt: interactive && !email ? "select_account" : "",
        ...(email ? { hint: email } : {}),
      })
    })
  }

  async function ensureToken(interactive: boolean): Promise<string> {
    if (token && Date.now() < tokenExpiresAt) return token
    token = null
    return requestToken(interactive)
  }

  // ----- Drive (appDataFolder) -----

  /** fetch autenticado; em 401 tenta UMA renovação silenciosa e repete; se falhar, pendente. */
  async function driveFetch(url: string, init: RequestInit, interactive: boolean): Promise<Response> {
    const call = async (t: string) =>
      fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t}` } })
    let res = await call(await ensureToken(interactive))
    if (res.status === 401) {
      token = null
      res = await call(await requestToken(false))
      if (res.status === 401) {
        token = null
        throw new NeedsUserError("unauthorized")
      }
    }
    return res
  }

  async function failIfBad(res: Response): Promise<Response> {
    if (res.ok) return res
    if (res.status === 403) throw new NoDriveScopeError(`drive-${res.status}`)
    throw new Error(`drive-${res.status}`)
  }

  async function listCloudFiles(interactive: boolean): Promise<string[]> {
    const params = new URLSearchParams({
      spaces: "appDataFolder",
      q: `name = '${DRIVE_FILE_NAME}' and trashed = false`,
      orderBy: "modifiedTime desc",
      fields: "files(id,modifiedTime)",
      pageSize: "50",
    })
    const res = await failIfBad(await driveFetch(`${DRIVE_API}?${params}`, {}, interactive))
    const body = (await res.json()) as { files?: { id?: string }[] }
    return (body.files ?? []).map((f) => f.id).filter((id): id is string => typeof id === "string")
  }

  async function downloadCloud(id: string, interactive: boolean): Promise<UserData | null> {
    const res = await driveFetch(`${DRIVE_API}/${encodeURIComponent(id)}?alt=media`, {}, interactive)
    if (res.status === 404) return null
    await failIfBad(res)
    try {
      return sanitizeUserData(await res.json())
    } catch {
      return null // arquivo corrompido: será regravado com o estado local
    }
  }

  function multipartBody(metadata: Record<string, unknown>, content: string) {
    const boundary = `mprj${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`
    return { body, contentType: `multipart/related; boundary=${boundary}` }
  }

  async function uploadCloud(data: UserData, interactive: boolean): Promise<void> {
    const content = serializeUserData(data)
    if (fileId) {
      const { body, contentType } = multipartBody({ name: DRIVE_FILE_NAME }, content)
      const res = await driveFetch(
        `${DRIVE_UPLOAD}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id`,
        { method: "PATCH", headers: { "Content-Type": contentType }, body },
        interactive,
      )
      if (res.status !== 404) {
        await failIfBad(res)
        return
      }
      fileId = null // apagado em outro dispositivo: recria abaixo
    }
    const { body, contentType } = multipartBody({ name: DRIVE_FILE_NAME, parents: ["appDataFolder"] }, content)
    const res = await failIfBad(
      await driveFetch(
        `${DRIVE_UPLOAD}?uploadType=multipart&fields=id`,
        { method: "POST", headers: { "Content-Type": contentType }, body },
        interactive,
      ),
    )
    const created = (await res.json()) as { id?: string }
    fileId = typeof created.id === "string" ? created.id : null
  }

  // ----- Sincronização -----

  /**
   * Cópia da nuvem. `relist` procura o arquivo pelo nome; sem ele reaproveita o id já conhecido
   * (uma chamada a menos por envio) e só procura de novo se o arquivo tiver sumido.
   */
  async function fetchRemote(interactive: boolean, relist: boolean): Promise<UserData | null> {
    if (relist || !fileId) {
      const ids = await listCloudFiles(interactive)
      fileId = ids[0] ?? null
      relist = true
    }
    if (!fileId) return null
    const remote = await downloadCloud(fileId, interactive)
    if (!remote && !relist) return fetchRemote(interactive, true)
    return remote
  }

  /**
   * Baixa, junta com o que há neste navegador e regrava só o lado que mudou. É o ÚNICO caminho
   * de envio (ADR-013): nenhuma gravação na nuvem acontece sem juntar antes, para não apagar
   * grifos/notas criados ou excluídos em outro aparelho. Sem If-Match: a janela de corrida entre
   * baixar e enviar é de ~1 s e se cura sozinha, porque o outro aparelho também junta ao enviar.
   */
  async function fullSync(interactive: boolean, relist = true): Promise<void> {
    cloudDeleted = false // envio pedido (alteração local ou "Sincronizar agora"): volta ao normal
    const remote = await fetchRemote(interactive, relist)
    const plan = planSync(store.get(), remote)
    let merged = plan.merged
    if (plan.applyLocal) merged = store.replace(merged, { source: "cloud" })
    if (plan.upload) await uploadCloud(merged, interactive)
    firstSyncDone = true
    markSynced(merged)
  }

  /** Envio após alteração local: mesma junção, reaproveitando o id do arquivo quando já conhecido. */
  const pushLocal = (interactive: boolean) => fullSync(interactive, !firstSyncDone)

  function describe(err: unknown): { state: SyncState; message: string | null } {
    if (err instanceof NeedsUserError) return { state: "pending", message: null }
    if (err instanceof NoDriveScopeError) {
      return {
        state: "error",
        message: "O Google não liberou a pasta de dados. Entre de novo e marque a permissão do Drive.",
      }
    }
    if (err instanceof TypeError || navigator.onLine === false) return { state: "offline", message: null }
    return { state: "error", message: "Não foi possível sincronizar agora. Tente de novo em instantes." }
  }

  /** Enfileira um trabalho de sincronização (um por vez) e traduz o resultado em estado. */
  function run(task: () => Promise<void>): Promise<void> {
    const next = queue.then(async () => {
      if (auth.status !== "signed-in") return
      if (navigator.onLine === false) {
        setState("offline")
        return
      }
      setState("syncing")
      try {
        await task()
        if (auth.status === "signed-in") setState(isDirty() ? "idle" : "synced")
      } catch (err) {
        if (auth.status !== "signed-in") return
        const { state, message } = describe(err)
        setState(state, message)
      }
    })
    queue = next.catch(() => {})
    return next
  }

  function cancelDebounce() {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    debounceTimer = null
  }

  function schedulePush() {
    if (auth.status !== "signed-in") return
    cancelDebounce()
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null
      void run(() => pushLocal(false))
    }, DEBOUNCE_MS)
  }

  // ----- API pública -----

  async function signIn(): Promise<void> {
    if (!configured) throw new Error("not-configured")
    try {
      const t = await requestToken(true)
      const res = await fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${t}` } })
      if (!res.ok) throw new Error(`userinfo-${res.status}`)
      const info = (await res.json()) as { email?: string; name?: string; picture?: string }
      const user: MprjAuthUser = {
        name: info.name || info.email || "Conta Google",
        email: info.email,
        picture: typeof info.picture === "string" && /^https:\/\//.test(info.picture) ? info.picture : undefined,
      }
      writeJson(local, PROFILE_KEY, { email: user.email, name: user.name, picture: user.picture, connected: true })
      auth.status = "signed-in"
      auth.user = user
      firstSyncDone = false
      fileId = null
      setState("idle")
    } catch (err) {
      token = null
      if (err instanceof NeedsUserError) throw new Error("cancelled")
      if (err instanceof NoDriveScopeError) throw new Error("no-drive-scope")
      throw new Error(err instanceof TypeError || navigator.onLine === false ? "offline" : "failed")
    }
    await run(() => fullSync(true))
  }

  async function signOut(): Promise<void> {
    cancelDebounce()
    const revoked = token
    token = null
    tokenExpiresAt = 0
    fileId = null
    firstSyncDone = false
    settleToken({ error: new NeedsUserError("signed-out") })
    writeJson(local, PROFILE_KEY, null)
    writeJson(local, META_KEY, null)
    meta.lastSyncAt = undefined
    meta.syncedUpdatedAt = undefined
    auth.status = "signed-out"
    auth.user = null
    auth.lastSyncAt = null
    setState("signed-out")
    if (revoked) {
      try {
        gisOauth2()?.revoke(revoked)
      } catch {
        // a sessão local já foi encerrada; a revogação é o melhor esforço
      }
    }
  }

  async function syncNow(): Promise<void> {
    if (auth.status !== "signed-in") return
    cancelDebounce()
    await run(() => fullSync(true))
  }

  async function deleteCloudCopy(): Promise<void> {
    if (auth.status !== "signed-in") return
    // Nada de upload automático depois de apagar: só na próxima alteração local ou "Sincronizar agora"
    cancelDebounce()
    await run(async () => {
      const ids = await listCloudFiles(true)
      for (const id of ids) {
        const res = await driveFetch(`${DRIVE_API}/${encodeURIComponent(id)}`, { method: "DELETE" }, true)
        if (!res.ok && res.status !== 404) await failIfBad(res)
      }
      cancelDebounce()
      fileId = null
      firstSyncDone = true // sem arquivo na nuvem, o próximo envio cria um novo (POST)
      cloudDeleted = true
      meta.syncedUpdatedAt = store.get().updatedAt
      meta.lastSyncAt = undefined
      writeJson(local, META_KEY, meta)
      auth.lastSyncAt = null
    })
    if (auth.syncState === "synced") setState("idle")
    else if (auth.syncState === "error" || auth.syncState === "pending" || auth.syncState === "offline") {
      throw new Error("delete-failed")
    }
  }

  // ----- Gatilhos -----

  document.addEventListener(USER_DATA_EVENT, (e) => {
    const source = (e as CustomEvent<{ source?: UserDataSource }>).detail?.source
    if (source === "cloud") return // acabou de vir da nuvem: não reenviar
    schedulePush()
  })

  window.addEventListener("offline", () => {
    if (auth.status === "signed-in") setState("offline")
  })

  window.addEventListener("online", () => {
    if (auth.status !== "signed-in" || auth.syncState !== "offline") return
    if (isDirty() || !firstSyncDone) void run(() => pushLocal(false))
    else setState(firstSyncDone ? "synced" : "idle")
  })

  // Voltou para a aba depois de um tempo: busca o que mudou em outro aparelho, mas só se o acesso
  // em memória ainda vale. Renovar aqui abriria a janela do Google sem clique (o navegador barra).
  document.addEventListener("visibilitychange", () => {
    const decision = decideRefresh({
      signedIn: auth.status === "signed-in",
      visible: document.visibilityState === "visible",
      online: navigator.onLine !== false,
      busy: auth.syncState === "syncing" || debounceTimer !== null || cloudDeleted,
      tokenValid: token !== null && Date.now() < tokenExpiresAt,
      lastSyncAt: auth.lastSyncAt,
      now: Date.now(),
    })
    if (decision === "sync") void run(() => fullSync(false))
    else if (decision === "pending" && isDirty() && (auth.syncState === "synced" || auth.syncState === "idle")) {
      setState("pending") // só quando há algo daqui ainda não enviado
    }
  })

  window.__mprjAuth = auth

  // Sessão já conectada: uma única busca silenciosa por aba, para trazer o que mudou em outro
  // computador. Visitante sem perfil salvo não chega aqui: zero chamadas ao Google.
  if (savedUser) {
    let alreadyTried = false
    try {
      alreadyTried = session().getItem(PULL_FLAG) === "1"
      session().setItem(PULL_FLAG, "1")
    } catch {
      alreadyTried = true
    }
    if (!alreadyTried) void run(() => fullSync(false))
    else if (isDirty()) auth.syncState = "pending"
  }

  return auth
}
