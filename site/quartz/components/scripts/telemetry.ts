// Telemetria anônima (FEAT-007): feedback 👍/👎 do Assistente IA e contagem de termos da busca Ctrl+K,
// enviados ao Web App do Google Apps Script que grava na planilha.
// Privacidade/LGPD: nenhum envio leva chave de API, IP, e-mail, login, userAgent ou id de sessão.
// Módulo puro: nada toca no DOM ao ser importado (testável em Node).

export const TELEMETRY_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxBQR7j7uyq3_K1vDkCLER_19VbHNqwt5Zh5tW9f3-SpXGRK8e0F0FvRD4uArZfaXnl/exec"

export const SEARCH_TELEMETRY_KEY = "mprj_search_telemetry_enabled"

const SEARCH_TERM_MIN = 2
const SEARCH_TERM_MAX = 60
export const REDACTED = "[REMOVIDO]"

interface PiiPattern {
  re: RegExp
  /** O 1º grupo é só a fronteira antes do dado (preservada ao substituir). */
  hasPrefix?: boolean
}

// Ordem importa no redactPII: os mais específicos antes; telefone por último (é o mais guloso).
const PII_PATTERNS: PiiPattern[] = [
  { re: /\b\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/ }, // numeração CNJ
  { re: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/ }, // CNPJ
  { re: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/ }, // CPF
  { re: /\b\d{4}\.\d{8}\b/ }, // MPRJ / MGP
  { re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i }, // e-mail
  { re: /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z_-]{20,})\b/ }, // chaves de API
  // Telefone: a fronteira é um grupo (e não \b nem lookbehind) para que "(" e "+" entrem no trecho
  // removido; lookbehind quebraria o script inteiro em Safari anterior ao 16.4.
  {
    re: /(^|[^\dA-Za-z+(])((?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?9?\d{4}-?\d{4})(?!\d)/,
    hasPrefix: true,
  },
]

/** true se o texto contém algum padrão de dado pessoal ou sensível. */
export function containsPII(text: string): boolean {
  return PII_PATTERNS.some(({ re }) => re.test(text))
}

/** Normaliza o termo da busca; devolve "" (descartar) se curto/longo demais ou com dado pessoal. */
export function sanitizeSearchTerm(raw: string): string {
  const spaced = (raw ?? "").trim().replace(/\s+/g, " ")
  if (spaced.length < SEARCH_TERM_MIN || spaced.length > SEARCH_TERM_MAX) return ""
  // Checa antes das minúsculas: o padrão de chave de API depende da caixa ("AIza…").
  if (containsPII(spaced)) return ""
  return spaced.toLowerCase()
}

/** Troca cada dado pessoal/sensível por [REMOVIDO], preservando o restante do texto. */
export function redactPII(text: string): string {
  let out = text ?? ""
  for (const { re, hasPrefix } of PII_PATTERNS) {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")
    out = hasPrefix
      ? out.replace(global, (_m, prefix: string) => `${prefix}${REDACTED}`)
      : out.replace(global, REDACTED)
  }
  return out
}

// ---------- Preferência (opt-out) ----------

/** Ativo por padrão; "0" = o usuário desligou na aba Conta e Dados. */
export function isSearchTelemetryEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return true
    return localStorage.getItem(SEARCH_TELEMETRY_KEY) !== "0"
  } catch {
    return true // storage bloqueado: vale o padrão
  }
}

export function setSearchTelemetryEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(SEARCH_TELEMETRY_KEY, enabled ? "1" : "0")
  } catch {
    // storage bloqueado: a preferência vale só nesta página
  }
}

// ---------- Modo desenvolvedor (abas *_Dev da planilha) ----------
// Liga sozinho em localhost ou quando a conta Google conectada é a do desenvolvedor. A conta é
// reconhecida só pelo SHA-256 do e-mail: o e-mail nunca fica no código e nada além de `dev: true`
// vai no envio (nem e-mail, nem hash).

/** SHA-256 (hex minúsculo) do e-mail do desenvolvedor, já em minúsculas e sem espaços nas pontas. */
export const DEV_EMAIL_SHA256 = "98cfe503e9b65542f942e49a4ab4130083cbd7b22a5ba8e6e70e8f65dc575dd2"

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])
const GOOGLE_PROFILE_KEY = "mprj_google_profile_v1"

/** Cache em memória: e-mail normalizado → hash (evita recalcular a cada envio). */
const emailHashCache = new Map<string, Promise<string>>()

interface AuthLike {
  status?: string
  user?: { email?: unknown } | null
}

function currentHostname(): string {
  try {
    return typeof window === "undefined" ? "" : window.location.hostname
  } catch {
    return ""
  }
}

/** E-mail da conta Google conectada (motor do cabeçalho ou perfil salvo); "" se deslogado. */
function signedInEmail(): string {
  try {
    if (typeof window === "undefined") return ""
    const auth = (window as unknown as { __mprjAuth?: AuthLike }).__mprjAuth
    if (auth) {
      if (auth.status === "signed-out") return ""
      if (typeof auth.user?.email === "string") return auth.user.email
    }
    if (typeof localStorage === "undefined") return ""
    const raw = localStorage.getItem(GOOGLE_PROFILE_KEY)
    if (!raw) return ""
    const profile = JSON.parse(raw) as { connected?: unknown; email?: unknown } | null
    return profile && profile.connected === true && typeof profile.email === "string" ? profile.email : ""
  } catch {
    return ""
  }
}

/** SHA-256 em hex minúsculo; "" se o WebCrypto não estiver disponível ou falhar. */
export async function sha256Hex(input: string): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return ""
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(input))
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
  } catch {
    return ""
  }
}

function hashEmail(normalized: string): Promise<string> {
  let cached = emailHashCache.get(normalized)
  if (!cached) {
    cached = sha256Hex(normalized).catch(() => "")
    emailHashCache.set(normalized, cached)
  }
  return cached
}

/**
 * true em localhost/127.0.0.1/::1 ou quando o e-mail conectado bate com DEV_EMAIL_SHA256.
 * Sem argumentos, lê o endereço da página e a sessão Google (em Node: false).
 * `expectedHash` só existe para os testes.
 */
export async function resolveDevTelemetry(
  hostname?: string,
  email?: string | null,
  expectedHash: string = DEV_EMAIL_SHA256,
): Promise<boolean> {
  try {
    const host = (hostname ?? currentHostname()).toLowerCase()
    if (LOCAL_HOSTS.has(host)) return true
    const normalized = (email === undefined ? signedInEmail() : (email ?? "")).trim().toLowerCase()
    if (!normalized) return false
    const expected = expectedHash.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(expected)) return false // hash não configurado
    const hash = await hashEmail(normalized)
    return hash === expected
  } catch {
    return false
  }
}

// Estado em cache para leitura síncrona (interface); o envio sempre recalcula com resolveDevTelemetry.
const AUTH_CHANGE_EVENT = "mprj:auth-change" // = AUTH_EVENT de account-types.ts
let devTelemetryCache = false
let devWatchInstalled = false

/** Recalcula o cache; devolve o valor atual. */
export async function refreshDevTelemetry(): Promise<boolean> {
  devTelemetryCache = await resolveDevTelemetry()
  return devTelemetryCache
}

/** Escuta login/logout (uma vez por carregamento; o evento vive no document, não por página). */
function watchDevTelemetry(): void {
  if (devWatchInstalled || typeof document === "undefined") return
  devWatchInstalled = true
  document.addEventListener(AUTH_CHANGE_EVENT, () => void refreshDevTelemetry())
  void refreshDevTelemetry()
}

/** Leitura síncrona do modo dev (último valor calculado; em localhost já é true). Não bloqueia. */
export function isDevTelemetry(): boolean {
  watchDevTelemetry()
  return devTelemetryCache || LOCAL_HOSTS.has(currentHostname().toLowerCase())
}

// ---------- Envio ----------

/** Versão aguardável do envio (usada pelos testes); falhas nunca sobem. */
export async function sendTelemetryAsync(payload: Record<string, unknown>): Promise<void> {
  try {
    if (typeof fetch !== "function") return
    watchDevTelemetry()
    // Aguarda a checagem antes do fetch: até o 1º evento após abrir a página ou logar sai certo
    let body = payload
    if (payload.dev === undefined) {
      devTelemetryCache = await resolveDevTelemetry()
      body = { ...payload, dev: devTelemetryCache }
    }
    await fetch(TELEMETRY_ENDPOINT, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
      keepalive: true,
    })
  } catch {
    // sem rede ou fetch indisponível: a busca e o chat seguem normalmente
  }
}

/**
 * Fire-and-forget: text/plain + no-cors evita o preflight do Apps Script. Injeta `dev` (abas *_Dev
 * da planilha) quando o payload não o traz.
 */
export function sendTelemetry(payload: Record<string, unknown>): void {
  void sendTelemetryAsync(payload)
}

// ---------- Instruções personalizadas do Assistente IA ----------

export const CUSTOM_INSTRUCTIONS_MAX = 600
const CUSTOM_INSTRUCTIONS_MIN = 3
export const SHARE_CUSTOM_INSTRUCTIONS_KEY = "mprj_share_custom_instructions"
export const LAST_SENT_CUSTOM_INSTRUCTIONS_KEY = "mprj_last_sent_custom_instructions"

/** Texto do <textarea>: quebras \r\n viram \n, sem espaços nas pontas, até 600 caracteres. */
export function sanitizeCustomInstructions(raw: unknown): string {
  if (typeof raw !== "string") return ""
  return raw.replace(/\r\n?/g, "\n").trim().slice(0, CUSTOM_INSTRUCTIONS_MAX).trim()
}

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

/** Ativo por padrão; "0" = o usuário desmarcou o envio anônimo. */
export function isCustomInstructionsShareEnabled(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(SHARE_CUSTOM_INSTRUCTIONS_KEY) !== "0"
  } catch {
    return true
  }
}

export function setCustomInstructionsShareEnabled(
  enabled: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(SHARE_CUSTOM_INSTRUCTIONS_KEY, enabled ? "1" : "0")
  } catch {
    // storage bloqueado: vale só nesta página
  }
}

const dedupeKey = (text: string) => text.toLowerCase().replace(/\s+/g, " ")

export interface CustomInstructionsTelemetryDeps {
  send?: (payload: Record<string, unknown>) => void
  storage?: StorageLike | null
}

/**
 * Envia a instrução personalizada (anônima, sem dado pessoal) se o usuário permitir.
 * Devolve true quando disparou o envio.
 */
export function sendCustomInstructionsTelemetry(
  params: { instructions: string; strictMode: boolean },
  deps: CustomInstructionsTelemetryDeps = {},
): boolean {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage
  const send = deps.send ?? sendTelemetry
  if (!isCustomInstructionsShareEnabled(storage)) return false
  const instructions = redactPII(sanitizeCustomInstructions(params.instructions))
    .slice(0, CUSTOM_INSTRUCTIONS_MAX)
    .trim()
  if (instructions.length < CUSTOM_INSTRUCTIONS_MIN) return false
  const key = dedupeKey(instructions)
  try {
    if (storage?.getItem(LAST_SENT_CUSTOM_INSTRUCTIONS_KEY) === key) return false
  } catch {
    // storage bloqueado: segue sem deduplicação
  }
  send({ type: "custom_instructions", instructions, strictMode: Boolean(params.strictMode) })
  try {
    storage?.setItem(LAST_SENT_CUSTOM_INSTRUCTIONS_KEY, key)
  } catch {
    // storage bloqueado
  }
  return true
}

// ---------- Busca Ctrl+K: envio só quando a busca termina, sem duplicidade ----------
// Sem timer: o antigo envio após 1,5 s parado gravava termos pela metade de quem digita devagar
// ("mandado de" e depois "mandado de injuncao"). Agora o termo fica pendente e só sai no Enter,
// no clique num resultado/prévia ou ao fechar a busca.

export interface SearchTelemetryDeps {
  send: (payload: Record<string, unknown>) => void
  isEnabled: () => boolean
}

export interface SearchTelemetry {
  /** Resultados calculados: guarda o termo como pendente (não envia). */
  record(rawTerm: string, zeroResults: boolean): void
  /** A pessoa voltou a digitar ou limpou o campo: esquece o pendente (o termo já enviado fica). */
  clearPending(): void
  /** Fim da busca (Enter, clique, fechar): envia o pendente uma única vez. */
  flush(): void
  /** Abrir a busca ou trocar de página: esquece o pendente e o último termo enviado. */
  reset(): void
}

export function createSearchTelemetry(deps: SearchTelemetryDeps): SearchTelemetry {
  let pending: { term: string; zeroResults: boolean } | null = null
  let lastSentTerm = ""

  return {
    record(rawTerm, zeroResults) {
      const term = sanitizeSearchTerm(rawTerm)
      pending = term ? { term, zeroResults } : null
    },
    clearPending() {
      pending = null
    },
    flush() {
      const item = pending
      pending = null
      if (!item || item.term === lastSentTerm || !deps.isEnabled()) return
      lastSentTerm = item.term
      deps.send({ type: "search", term: item.term, zeroResults: item.zeroResults })
    },
    reset() {
      pending = null
      lastSentTerm = ""
    },
  }
}
