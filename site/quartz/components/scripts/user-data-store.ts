// Dados pessoais da wiki (schema v1, local-first): preferências e, no futuro, favoritos,
// marca-texto e notas. Lógica pura (sem DOM), testada em user-data-store.test.ts.
// A chave de API do Assistente IA NUNCA passa por aqui: o saneamento só copia campos conhecidos.

export const USER_DATA_KEY = "mprj_user_data_v1"
export const USER_DATA_EVENT = "mprj:user-data-change"
export const USER_DATA_VERSION = 1

export type UserTheme = "light" | "dark"
/** Quem causou a mudança: o usuário neste navegador, um backup importado ou a cópia da nuvem. */
export type UserDataSource = "local" | "import" | "cloud"

export type UserItemValue = string | number | boolean | null | string[]

export interface UserItem {
  id: string
  updatedAt?: string
  [field: string]: UserItemValue | undefined
}

export interface UserPreferences {
  theme?: UserTheme
}

export interface UserData {
  version: 1
  /** ISO-8601 da última alteração; "" enquanto nada foi alterado neste navegador. */
  updatedAt: string
  preferences: UserPreferences
  bookmarks: UserItem[]
  highlights: UserItem[]
  notes: UserItem[]
}

const LIST_FIELDS = ["bookmarks", "highlights", "notes"] as const
const MAX_ITEMS = 5000
const MAX_TEXT = 20000
const MAX_FIELDS = 40
// Defesa extra: nada com cara de credencial entra num item, venha de onde vier.
const FORBIDDEN_FIELD = /api.?key|token|secret|password|senha|credential/i

/** Estado virgem: updatedAt vazio, para nunca vencer dados mais antigos que já estejam na nuvem. */
export function emptyUserData(): UserData {
  return { version: 1, updatedAt: "", preferences: {}, bookmarks: [], highlights: [], notes: [] }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** Milissegundos de um ISO-8601; 0 quando vazio ou inválido. */
export function timeOf(iso: unknown): number {
  if (typeof iso !== "string" || !iso) return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

function cleanIso(v: unknown): string {
  return timeOf(v) > 0 ? new Date(timeOf(v)).toISOString() : ""
}

function cleanItem(raw: unknown): UserItem | null {
  if (!isPlainObject(raw)) return null
  const id = typeof raw.id === "string" ? raw.id.trim().slice(0, 200) : ""
  if (!id) return null
  const item: UserItem = { id }
  let count = 0
  for (const [field, value] of Object.entries(raw)) {
    if (field === "id" || field === "__proto__" || field === "constructor") continue
    if (FORBIDDEN_FIELD.test(field) || count >= MAX_FIELDS) continue
    if (field === "updatedAt" || field === "createdAt") {
      const iso = cleanIso(value)
      if (iso) item[field] = iso
    } else if (typeof value === "string") {
      item[field] = value.slice(0, MAX_TEXT)
    } else if (typeof value === "number") {
      if (Number.isFinite(value)) item[field] = value
    } else if (typeof value === "boolean" || value === null) {
      item[field] = value
    } else if (Array.isArray(value)) {
      item[field] = value.filter((x): x is string => typeof x === "string").slice(0, 200)
    } else {
      continue
    }
    count++
  }
  return item
}

function cleanList(raw: unknown): UserItem[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, UserItem>()
  for (const entry of raw.slice(0, MAX_ITEMS)) {
    const item = cleanItem(entry)
    if (item) byId.set(item.id, item)
  }
  return [...byId.values()]
}

/**
 * Valida e copia só os campos conhecidos (lista de permitidos). Devolve null quando o conteúdo
 * não é um objeto de dados na versão 1. Qualquer campo extra (ex.: apiKey) é descartado.
 */
export function sanitizeUserData(raw: unknown): UserData | null {
  if (!isPlainObject(raw) || raw.version !== USER_DATA_VERSION) return null
  const data = emptyUserData()
  data.updatedAt = cleanIso(raw.updatedAt)
  if (isPlainObject(raw.preferences)) {
    const theme = raw.preferences.theme
    if (theme === "light" || theme === "dark") data.preferences.theme = theme
  }
  for (const field of LIST_FIELDS) data[field] = cleanList(raw[field])
  return data
}

export function parseUserData(text: string): UserData | null {
  try {
    return sanitizeUserData(JSON.parse(text))
  } catch {
    return null
  }
}

export function isEmptyUserData(data: UserData): boolean {
  return (
    Object.keys(data.preferences).length === 0 &&
    data.bookmarks.length === 0 &&
    data.highlights.length === 0 &&
    data.notes.length === 0
  )
}

function mergeLists(local: UserItem[], remote: UserItem[], remoteDocNewer: boolean): UserItem[] {
  const out = new Map<string, UserItem>()
  for (const item of local) out.set(item.id, item)
  for (const item of remote) {
    const mine = out.get(item.id)
    if (!mine) {
      out.set(item.id, item)
      continue
    }
    const a = timeOf(mine.updatedAt)
    const b = timeOf(item.updatedAt)
    if (b > a || (b === a && remoteDocNewer)) out.set(item.id, item)
  }
  return [...out.values()]
}

/**
 * Junta os dados deste navegador com os da nuvem sem perder nada: preferências do lado mais
 * novo vencem (as do outro lado preenchem o que faltar); listas são unidas por id e, no mesmo
 * id, vence o item mais novo. Um lado vazio nunca apaga o outro.
 */
export function mergeUserData(local: UserData, remote: UserData): UserData {
  const lt = timeOf(local.updatedAt)
  const rt = timeOf(remote.updatedAt)
  const remoteNewer = rt > lt
  const merged = emptyUserData()
  merged.updatedAt = remoteNewer ? remote.updatedAt : local.updatedAt
  merged.preferences = remoteNewer
    ? { ...local.preferences, ...remote.preferences }
    : { ...remote.preferences, ...local.preferences }
  for (const field of LIST_FIELDS) {
    merged[field] = mergeLists(local[field], remote[field], remoteNewer)
  }
  return merged
}

function canonical(data: UserData): string {
  const sortObj = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  const list = (items: UserItem[]) =>
    [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((i) => sortObj(i))
  return JSON.stringify({
    updatedAt: data.updatedAt,
    preferences: sortObj(data.preferences as Record<string, unknown>),
    bookmarks: list(data.bookmarks),
    highlights: list(data.highlights),
    notes: list(data.notes),
  })
}

export function sameUserData(a: UserData, b: UserData): boolean {
  return canonical(a) === canonical(b)
}

/** Texto do arquivo de backup/da nuvem: só o objeto saneado (sem chave de API por construção). */
export function serializeUserData(data: UserData): string {
  return JSON.stringify(sanitizeUserData(data) ?? emptyUserData(), null, 2)
}

/** mprj-wiki-dados-AAAA-MM-DD.json (data local do navegador). */
export function exportFileName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `mprj-wiki-dados-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`
}

// ---------- Store (localStorage) ----------

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface UserDataStore {
  get(): UserData
  /** Alteração feita pelo usuário: grava já, renova updatedAt e avisa (dispara a sincronização). */
  update(change: (draft: UserData) => void): UserData
  /**
   * Troca tudo (backup importado ou cópia da nuvem). `touch` carimba o instante atual, para o
   * backup importado prevalecer sobre a nuvem; dados vindos da nuvem mantêm o carimbo original.
   */
  replace(data: UserData, opts: { source: UserDataSource; touch?: boolean }): UserData
}

export function createUserDataStore(
  storage: StorageLike | null,
  emit: (data: UserData, source: UserDataSource) => void = () => {},
  now: () => string = () => new Date().toISOString(),
): UserDataStore {
  let memory = emptyUserData() // usado quando o storage falha (modo privado restrito)

  const read = (): UserData => {
    try {
      const text = storage?.getItem(USER_DATA_KEY)
      if (text) return parseUserData(text) ?? emptyUserData()
      return storage ? emptyUserData() : memory
    } catch {
      return memory
    }
  }

  const write = (data: UserData, source: UserDataSource): UserData => {
    const clean = sanitizeUserData(data) ?? emptyUserData()
    memory = clean
    try {
      storage?.setItem(USER_DATA_KEY, JSON.stringify(clean))
    } catch {
      // Sem storage: vale só nesta página
    }
    emit(clean, source)
    return clean
  }

  return {
    get: read,
    update(change) {
      const draft = read()
      change(draft)
      draft.updatedAt = now()
      return write(draft, "local")
    },
    replace(data, opts) {
      const next = sanitizeUserData(data) ?? emptyUserData()
      if (opts.touch) next.updatedAt = now()
      return write(next, opts.source)
    },
  }
}

/** Store do navegador. Não guarda estado próprio: cada pacote de script pode criar o seu. */
export function browserUserDataStore(): UserDataStore {
  let storage: StorageLike | null = null
  try {
    storage = window.localStorage
  } catch {
    storage = null
  }
  return createUserDataStore(storage, (_data, source) => {
    document.dispatchEvent(new CustomEvent(USER_DATA_EVENT, { detail: { source } }))
  })
}
