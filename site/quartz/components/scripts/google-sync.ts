// Login com Google (GIS) + cópia privada dos dados pessoais no Google Drive (appDataFolder).
// Roda só no pacote do cabeçalho e se expõe em window.__mprjAuth (contrato em account-types.ts).
// - O script do Google só é carregado quando o usuário clica em Entrar ou já tem sessão salva.
// - O access_token vale ~1 h e fica em memória + numa chave própria (mprj_google_token_v1), para
//   F5 e abas novas não pedirem acesso de novo. Essa chave nunca entra nos dados pessoais, no
//   backup nem no arquivo do Drive; some no Sair, num 401 do Drive e na troca de conta.
// - Com AUTH_WORKER_URL definido (FEAT-035), o login usa o fluxo de código (initCodeClient) e um
//   Worker devolve, além do acesso, o refresh_token cifrado ("sealedRefresh"), guardado em outra
//   chave própria (mprj_google_refresh_v1). Vencido o acesso, ele é renovado por fetch ao Worker,
//   sem janela e sem clique. Com AUTH_WORKER_URL vazio vale o fluxo antigo (initTokenClient).
// - A janela do Google só abre por clique: Entrar, Sincronizar agora, Reconectar ou Apagar cópia
//   na nuvem. Sem acesso válido e sem renovação possível, os gatilhos automáticos viram "pendente".
// - Trabalho em andamento vive no escopo do módulo: navegar pelo site (SPA) não o interrompe.
import {
  AUTH_WORKER_URL,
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
import {
  REFRESH_KEY,
  TOKEN_KEY,
  TOKEN_MARGIN_MS,
  buildCachedToken,
  buildStoredRefresh,
  parseCachedToken,
  parseStoredRefresh,
  type StoredRefresh,
} from "./google-token-cache"
import {
  createSingleFlight,
  exchangeCode,
  refreshAccess,
  revokeRefresh,
  type WorkerFetch,
} from "./google-auth-worker"

const PROFILE_KEY = "mprj_google_profile_v1"
/** { lastSyncAt, syncedUpdatedAt }: sabe, após recarregar, se há alteração local ainda não enviada. */
const META_KEY = "mprj_google_sync_meta_v1"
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

interface CodeResponse {
  code?: string
  scope?: string
  error?: string
}

interface CodeClient {
  requestCode(): void
}

interface GisOauth2 {
  initTokenClient(config: {
    client_id: string
    scope: string
    callback: (resp: TokenResponse) => void
    error_callback?: (err: { type?: string }) => void
  }): TokenClient
  initCodeClient(config: {
    client_id: string
    scope: string
    ux_mode: "popup"
    select_account?: boolean
    hint?: string
    login_hint?: string
    callback: (resp: CodeResponse) => void
    error_callback?: (err: { type?: string }) => void
  }): CodeClient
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
  /** Worker de login configurado: fluxo de código + renovação sem janela (FEAT-035). */
  const workerOn = configured && AUTH_WORKER_URL.trim().length > 0
  const workerFetch: WorkerFetch = (url, init) => fetch(url, init)

  /**
   * Geração da sessão: sobe a cada Entrar e a cada Sair. Quem volta de um await (Worker) confere
   * se ela não mudou antes de gravar qualquer token, para um Sair no meio não ser desfeito.
   */
  let authGen = 0
  let pendingCode: { resolve: (c: string) => void; reject: (e: Error) => void; timer: number } | null = null
  /** sealedRefresh recebido durante o login, à espera de saber de qual conta ele é. */
  let loginSealed: string | null = null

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
  /** Login em andamento: o token só é guardado depois de saber de qual conta ele é. */
  let signingInNow = false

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

  // ----- Token: memória + cache de ~1 h (F5 e outras abas) -----

  const memoryTokenValid = () => token !== null && Date.now() < tokenExpiresAt

  /** Grava o token da memória no cache, marcado com a conta dona. Sem e-mail, não grava. */
  function persistToken(email: string | undefined) {
    if (!token || !email) return
    writeJson(local, TOKEN_KEY, { accessToken: token, expiresAt: tokenExpiresAt + TOKEN_MARGIN_MS, email })
  }

  /** Esquece o token na memória e no cache (Sair, 401 do Drive, troca de conta, vencido). */
  function forgetToken() {
    token = null
    tokenExpiresAt = 0
    writeJson(local, TOKEN_KEY, null)
  }

  /** Adota o token do cache se for desta conta e ainda valer; vencido, corrompido ou de outra conta é apagado. */
  function adoptCachedToken(): boolean {
    let raw: string | null = null
    try {
      raw = local().getItem(TOKEN_KEY)
    } catch {
      return false
    }
    if (raw === null) return false
    const cached = parseCachedToken(raw, auth.user?.email, Date.now())
    if (!cached) {
      writeJson(local, TOKEN_KEY, null)
      return false
    }
    token = cached.accessToken
    tokenExpiresAt = cached.expiresAt - TOKEN_MARGIN_MS
    return true
  }

  /** Há token utilizável sem abrir janela nenhuma (memória ou cache)? */
  const hasUsableToken = () => memoryTokenValid() || adoptCachedToken()

  // ----- Renovação persistente: sealedRefresh numa chave própria (só com o Worker ligado) -----

  /** Registro desta conta; corrompido ou de outra conta é apagado. Nunca fica em memória. */
  function readRefresh(): StoredRefresh | null {
    if (!workerOn) return null
    let raw: string | null = null
    try {
      raw = local().getItem(REFRESH_KEY)
    } catch {
      return null
    }
    if (raw === null) return null
    const stored = parseStoredRefresh(raw, auth.user?.email)
    if (!stored) writeJson(local, REFRESH_KEY, null)
    return stored
  }

  function persistRefresh(sealed: string | null | undefined, email: string | undefined) {
    const record = buildStoredRefresh(sealed, email)
    if (record) writeJson(local, REFRESH_KEY, record)
  }

  const forgetRefresh = () => writeJson(local, REFRESH_KEY, null)

  /** Dá para conseguir acesso sem janela: token válido ou renovação pelo Worker? */
  const hasSilentPath = () => hasUsableToken() || readRefresh() !== null

  function adoptGrant(accessToken: string, expiresIn: number) {
    const grant = buildCachedToken(accessToken, expiresIn, "", Date.now())
    token = grant.accessToken
    tokenExpiresAt = grant.expiresAt - TOKEN_MARGIN_MS
  }

  /**
   * Renova o acesso pelo Worker, sem janela. Uma chamada em voo por vez (as demais esperam a
   * mesma resposta). Revogado no Google: apaga tudo e pede clique (NeedsUserError → "pendente").
   * Falha passageira (rede/5xx): mantém o sealedRefresh e sobe como TypeError (→ "offline"),
   * sem tentar de novo sozinho.
   */
  const silentRefresh = createSingleFlight(async (): Promise<string> => {
    const gen = authGen
    const stored = readRefresh()
    if (!stored) throw new NeedsUserError("no-refresh")
    const result = await refreshAccess(workerFetch, AUTH_WORKER_URL, stored.sealedRefresh)
    // Saiu ou trocou de conta enquanto o Worker respondia: a resposta não vale mais
    if (gen !== authGen || auth.status !== "signed-in") throw new NeedsUserError("superseded")
    if (result.kind === "revoked") {
      forgetToken()
      forgetRefresh()
      throw new NeedsUserError("revoked")
    }
    if (result.kind === "transient") throw new TypeError("auth-worker-unavailable")
    adoptGrant(result.accessToken, result.expiresIn)
    persistToken(stored.email)
    if (result.sealedRefresh) persistRefresh(result.sealedRefresh, stored.email)
    return token!
  })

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
          const grant = buildCachedToken(resp.access_token, resp.expires_in, "", Date.now())
          token = grant.accessToken
          tokenExpiresAt = grant.expiresAt - TOKEN_MARGIN_MS
          // No login a conta ainda não é conhecida: signIn() grava depois de ler o perfil
          if (!signingInNow) persistToken(auth.user?.email)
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

  function settleCode(result: { code?: string; error?: Error }) {
    const p = pendingCode
    if (!p) return
    pendingCode = null
    window.clearTimeout(p.timer)
    if (result.code) p.resolve(result.code)
    else p.reject(result.error ?? new NeedsUserError("code"))
  }

  /**
   * Fluxo de código (só por clique): a janela do Google devolve um código de uso único, que o
   * Worker troca por tokens. Em pop-up o GIS já pede acesso offline (com tela de consentimento),
   * o que faz o Google emitir o refresh_token.
   */
  async function requestCode(): Promise<string> {
    const oauth2 = await loadGis()
    if (pendingCode) settleCode({ error: new NeedsUserError("superseded") })
    const knownEmail = auth.user?.email
    const client = oauth2.initCodeClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GOOGLE_SCOPES,
      ux_mode: "popup",
      select_account: !knownEmail,
      ...(knownEmail ? { hint: knownEmail, login_hint: knownEmail } : {}),
      callback: (resp) => {
        if (resp.error || !resp.code) {
          settleCode({ error: new NeedsUserError(resp.error || "no-code") })
          return
        }
        // Consentimento granular: o usuário pode ter desmarcado a pasta de dados do Drive
        if (typeof resp.scope === "string" && !resp.scope.split(/\s+/).includes(DRIVE_APPDATA_SCOPE)) {
          settleCode({ error: new NoDriveScopeError("no-drive-scope") })
          return
        }
        settleCode({ code: resp.code })
      },
      error_callback: (err) => settleCode({ error: new NeedsUserError(err?.type || "popup") }),
    })
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => settleCode({ error: new NeedsUserError("timeout") }), 180000)
      pendingCode = { resolve, reject, timer }
      client.requestCode()
    })
  }

  /**
   * Acesso pedido por clique (abre a janela do Google). Com o Worker: código → troca → tokens.
   * Fora do login a conta já é conhecida, então o acesso e o sealedRefresh são gravados na hora
   * (quem veio do fluxo antigo ou de um acesso revogado ganha a renovação persistente no
   * primeiro "Reconectar"). No login, signIn() grava depois de ler o perfil.
   */
  async function interactiveToken(): Promise<string> {
    if (!workerOn) return requestToken(true)
    const gen = authGen
    const code = await requestCode()
    const grant = await exchangeCode(workerFetch, AUTH_WORKER_URL, code)
    if (gen !== authGen) throw new NeedsUserError("superseded")
    adoptGrant(grant.accessToken, grant.expiresIn)
    if (signingInNow) loginSealed = grant.sealedRefresh
    else {
      const email = auth.user?.email
      persistToken(email)
      persistRefresh(grant.sealedRefresh, email)
    }
    return token!
  }

  /**
   * Token da memória ou do cache; vencido, renova pelo Worker sem janela (se houver sealedRefresh).
   * Só um clique (interactive) pode abrir a janela do Google.
   */
  async function ensureToken(interactive: boolean): Promise<string> {
    if (memoryTokenValid()) return token!
    token = null
    if (adoptCachedToken()) return token!
    if (readRefresh()) {
      try {
        return await silentRefresh()
      } catch (err) {
        // Falha passageira não abre janela; acesso revogado só segue para a janela se houve clique
        if (!interactive || !(err instanceof NeedsUserError)) throw err
      }
    }
    if (!interactive) throw new NeedsUserError("no-token")
    return interactiveToken()
  }

  // ----- Drive (appDataFolder) -----

  /**
   * fetch autenticado. Em 401 o token é esquecido (memória e cache) e pede-se acesso de novo uma
   * vez: primeiro pela renovação sem janela (Worker); a janela do Google só se veio de um clique.
   * Sem clique e sem renovação possível, vira "pendente" sem abrir janela nenhuma.
   */
  async function driveFetch(url: string, init: RequestInit, interactive: boolean): Promise<Response> {
    const call = async (t: string) =>
      fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t}` } })
    let res = await call(await ensureToken(interactive))
    if (res.status === 401) {
      forgetToken()
      res = await call(await ensureToken(interactive))
      if (res.status === 401) {
        forgetToken()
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
      // Sem acesso e sem renovação: os dados ficam aqui e sobem no próximo clique em Sincronizar/Reconectar
      if (!hasSilentPath()) {
        if (navigator.onLine === false) setState("offline")
        else setState("pending")
        return
      }
      void run(() => pushLocal(false))
    }, DEBOUNCE_MS)
  }

  // ----- API pública -----

  async function signIn(): Promise<void> {
    if (!configured) throw new Error("not-configured")
    // Troca de conta (ou novo login): o acesso antigo não vale para a conta que vai entrar
    const gen = ++authGen
    forgetToken()
    forgetRefresh()
    loginSealed = null
    signingInNow = true
    try {
      const t = await interactiveToken()
      const res = await fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${t}` } })
      if (!res.ok) throw new Error(`userinfo-${res.status}`)
      const info = (await res.json()) as { email?: string; name?: string; picture?: string }
      if (gen !== authGen) throw new NeedsUserError("superseded") // clicou em Sair no meio do login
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
      persistToken(user.email)
      persistRefresh(loginSealed, user.email)
      loginSealed = null
      setState("idle")
    } catch (err) {
      loginSealed = null
      // Se outro Entrar/Sair já assumiu, o que está guardado é dele: não apagar
      if (gen === authGen) {
        forgetToken()
        forgetRefresh()
      }
      if (err instanceof NeedsUserError) throw new Error("cancelled")
      if (err instanceof NoDriveScopeError) throw new Error("no-drive-scope")
      throw new Error(err instanceof TypeError || navigator.onLine === false ? "offline" : "failed")
    } finally {
      signingInNow = false
    }
    await run(() => fullSync(true))
  }

  async function signOut(): Promise<void> {
    cancelDebounce()
    authGen++ // respostas do Worker ainda em voo deixam de valer
    const revoked = token
    // Lido antes da limpeza: é o que o Worker precisa para revogar o refresh_token no Google
    const sealed = readRefresh()?.sealedRefresh ?? null
    forgetToken()
    forgetRefresh()
    loginSealed = null
    fileId = null
    firstSyncDone = false
    settleToken({ error: new NeedsUserError("signed-out") })
    settleCode({ error: new NeedsUserError("signed-out") })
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
    // Melhor esforço, sem esperar: offline ou com o Worker fora do ar, o Sair local já valeu
    if (sealed) void revokeRefresh(workerFetch, AUTH_WORKER_URL, sealed)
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
    if (isDirty() || !firstSyncDone) {
      // Sem acesso nem renovação: nada de janela do Google; espera o clique em Sincronizar/Reconectar
      if (hasSilentPath()) void run(() => pushLocal(false))
      else setState(isDirty() ? "pending" : "idle")
    } else setState("synced")
  })

  // Outra aba renovou o acesso, reconectou ou saiu: o token em memória acompanha, sem abrir janela.
  // O sealedRefresh não é copiado para a memória: é sempre lido da chave própria na hora de usar.
  window.addEventListener("storage", (e) => {
    if (e.key !== TOKEN_KEY && e.key !== REFRESH_KEY && e.key !== null) return // key null = localStorage.clear()
    if (auth.status !== "signed-in") return
    if (e.key !== REFRESH_KEY) {
      const cached = e.newValue === null ? null : parseCachedToken(e.newValue, auth.user?.email, Date.now())
      token = cached ? cached.accessToken : null
      tokenExpiresAt = cached ? cached.expiresAt - TOKEN_MARGIN_MS : 0
    }
    // Estava esperando um clique por falta de acesso: o acesso (ou a renovação) chegou pela outra aba
    if (auth.syncState === "pending" && hasSilentPath() && (isDirty() || !firstSyncDone)) {
      void run(() => pushLocal(false))
    }
  })

  // Voltou para a aba depois de um tempo: busca o que mudou em outro aparelho, se houver acesso
  // válido ou renovação sem janela (Worker). Sem isso, abrir a janela do Google aqui seria sem
  // clique (o navegador barra): fica "pendente".
  document.addEventListener("visibilitychange", () => {
    const decision = decideRefresh({
      signedIn: auth.status === "signed-in",
      visible: document.visibilityState === "visible",
      online: navigator.onLine !== false,
      busy: auth.syncState === "syncing" || debounceTimer !== null || cloudDeleted,
      tokenValid: auth.status === "signed-in" && hasSilentPath(),
      lastSyncAt: auth.lastSyncAt,
      now: Date.now(),
    })
    if (decision === "sync") void run(() => fullSync(false))
    else if (decision === "pending" && isDirty() && (auth.syncState === "synced" || auth.syncState === "idle")) {
      setState("pending") // só quando há algo daqui ainda não enviado
    }
  })

  window.__mprjAuth = auth

  // Sessão já conectada: com acesso válido no cache (ou renovação pelo Worker), busca o que mudou
  // em outro computador por fetch silencioso. Sem nenhum dos dois, nada de carregar o script do
  // Google nem abrir janela: fica conectado e calmo, esperando o clique. Visitante sem perfil
  // salvo: zero chamadas ao Google e ao Worker.
  if (savedUser) {
    if (hasSilentPath()) void run(() => fullSync(false))
    else if (isDirty()) auth.syncState = "pending"
  }

  return auth
}
