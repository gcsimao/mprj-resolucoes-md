// Chave de API, modelo e limite de tokens guardados separadamente por provedor (gemini, openai,
// groq, custom), só neste navegador. Nada daqui entra no user-data-store (mprj_user_data_v1),
// no backup .json, no Google Drive nem na telemetria. Funções testáveis com armazenamento falso.

export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export interface AiStores {
  /** localStorage: fica entre sessões ("Lembrar chave neste navegador"). */
  local: KeyValueStore | null
  /** sessionStorage: só a aba atual. */
  session: KeyValueStore | null
}

export const PROVIDER_STORAGE_KEY = "mprj_ai_provider"

/** Chaves antigas (uma só para todos os provedores), migradas na primeira leitura. */
export const LEGACY_KEYS = {
  apiKey: "mprj_ai_api_key",
  remember: "mprj_ai_remember_key",
  maxTokens: "mprj_ai_max_tokens",
  model: "mprj_ai_model_select",
  modelCustom: "mprj_ai_model_custom",
} as const

export const providerKeys = (provider: string) => ({
  apiKey: `mprj_ai_api_key_${provider}`,
  remember: `mprj_ai_remember_key_${provider}`,
  model: `mprj_ai_model_${provider}`,
  modelCustom: `mprj_ai_model_custom_${provider}`,
  maxTokens: `mprj_ai_max_tokens_${provider}`,
})

function get(store: KeyValueStore | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null
  } catch {
    return null
  }
}

function set(store: KeyValueStore | null, key: string, value: string): void {
  try {
    store?.setItem(key, value)
  } catch {
    // armazenamento cheio ou bloqueado: vale só nesta página
  }
}

function remove(store: KeyValueStore | null, key: string): void {
  try {
    store?.removeItem(key)
  } catch {
    // ignora
  }
}

function safe(name: "localStorage" | "sessionStorage"): KeyValueStore | null {
  try {
    return typeof globalThis[name] === "undefined" ? null : globalThis[name]
  } catch {
    return null
  }
}

export function browserStores(): AiStores {
  return { local: safe("localStorage"), session: safe("sessionStorage") }
}

/**
 * Migração transparente: os dados antigos (chave única) passam para o provedor salvo hoje,
 * sem sobrescrever o que já existir por provedor, e as chaves antigas são apagadas.
 */
export function migrateLegacyAiStorage(stores: AiStores = browserStores()): void {
  const { local, session } = stores
  const legacyLocalKey = get(local, LEGACY_KEYS.apiKey)
  const legacySessionKey = get(session, LEGACY_KEYS.apiKey)
  const legacyRemember = get(local, LEGACY_KEYS.remember)
  const legacyMax = get(local, LEGACY_KEYS.maxTokens)
  const legacyModel = get(local, LEGACY_KEYS.model)
  const legacyModelCustom = get(local, LEGACY_KEYS.modelCustom)
  if (
    legacyLocalKey === null &&
    legacySessionKey === null &&
    legacyRemember === null &&
    legacyMax === null &&
    legacyModel === null &&
    legacyModelCustom === null
  ) {
    return
  }
  const provider = get(local, PROVIDER_STORAGE_KEY) || "gemini"
  const k = providerKeys(provider)
  const hasNewKey = Boolean(get(local, k.apiKey) || get(session, k.apiKey))
  if (!hasNewKey) {
    if (legacyLocalKey && legacyRemember === "1") {
      set(local, k.apiKey, legacyLocalKey)
      set(local, k.remember, "1")
    } else if (legacySessionKey || legacyLocalKey) {
      set(session, k.apiKey, (legacySessionKey || legacyLocalKey)!)
    }
  }
  if (legacyRemember === "1" && !hasNewKey) set(local, k.remember, "1")
  if (legacyMax !== null && get(local, k.maxTokens) === null) set(local, k.maxTokens, legacyMax)
  if (legacyModel !== null && get(local, k.model) === null) set(local, k.model, legacyModel)
  if (legacyModelCustom !== null && get(local, k.modelCustom) === null) set(local, k.modelCustom, legacyModelCustom)
  remove(local, LEGACY_KEYS.apiKey)
  remove(session, LEGACY_KEYS.apiKey)
  remove(local, LEGACY_KEYS.remember)
  remove(local, LEGACY_KEYS.maxTokens)
  remove(local, LEGACY_KEYS.model)
  remove(local, LEGACY_KEYS.modelCustom)
}

// ---------- Chave de API ----------

export function getSavedApiKey(provider: string, stores: AiStores = browserStores()): string {
  migrateLegacyAiStorage(stores)
  const k = providerKeys(provider).apiKey
  return get(stores.session, k) || get(stores.local, k) || ""
}

/** "Lembrar chave neste navegador" vale para cada provedor separadamente. */
export function isApiKeyRemembered(provider: string, stores: AiStores = browserStores()): boolean {
  migrateLegacyAiStorage(stores)
  return get(stores.local, providerKeys(provider).remember) === "1"
}

/** Lembrar = só localStorage; não lembrar = só sessionStorage (a cópia do outro lado é apagada). */
export function saveApiKey(provider: string, key: string, remember: boolean, stores: AiStores = browserStores()): void {
  migrateLegacyAiStorage(stores)
  const k = providerKeys(provider)
  const value = key.trim()
  if (remember) set(stores.local, k.remember, "1")
  else remove(stores.local, k.remember)
  if (!value) {
    remove(stores.local, k.apiKey)
    remove(stores.session, k.apiKey)
    return
  }
  if (remember) {
    set(stores.local, k.apiKey, value)
    remove(stores.session, k.apiKey)
  } else {
    set(stores.session, k.apiKey, value)
    remove(stores.local, k.apiKey)
  }
}

/** "Esquecer chave": apaga só a do provedor indicado, nos dois armazenamentos. */
export function forgetApiKey(provider: string, stores: AiStores = browserStores()): void {
  migrateLegacyAiStorage(stores)
  const k = providerKeys(provider)
  remove(stores.local, k.apiKey)
  remove(stores.session, k.apiKey)
  remove(stores.local, k.remember)
}

// ---------- Modelo ----------

export function getSavedModel(provider: string, stores: AiStores = browserStores()): string {
  migrateLegacyAiStorage(stores)
  return get(stores.local, providerKeys(provider).model) || ""
}

export function saveModel(provider: string, model: string, stores: AiStores = browserStores()): void {
  set(stores.local, providerKeys(provider).model, model)
}

export function getSavedModelCustom(provider: string, stores: AiStores = browserStores()): string {
  migrateLegacyAiStorage(stores)
  return get(stores.local, providerKeys(provider).modelCustom) || ""
}

export function saveModelCustom(provider: string, model: string, stores: AiStores = browserStores()): void {
  set(stores.local, providerKeys(provider).modelCustom, model.trim())
}

// ---------- Limite manual de tokens (texto cru; a validação fica em ai-chat-limits.ts) ----------

export function getSavedMaxTokensRaw(provider: string, stores: AiStores = browserStores()): string {
  migrateLegacyAiStorage(stores)
  return get(stores.local, providerKeys(provider).maxTokens) || ""
}

export function saveMaxTokensRaw(provider: string, value: string | null, stores: AiStores = browserStores()): void {
  const key = providerKeys(provider).maxTokens
  if (value === null || value === "") remove(stores.local, key)
  else set(stores.local, key, value)
}
