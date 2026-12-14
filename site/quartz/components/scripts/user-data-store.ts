// Dados pessoais da wiki (schema v1, local-first): preferências, marca-texto (highlights), notas
// e favoritos (bookmarks). Lógica pura (sem DOM), testada em user-data-store.test.ts.
// Exclusão de item de lista = "tombstone" (o item fica só com id/slug/datas + deletedAt), para
// que um grifo apagado num computador não ressuscite ao sincronizar com outro.
// A chave de API do Assistente IA NUNCA passa por aqui: o saneamento só copia campos conhecidos.

import { isReadingSlug, normalizeReadingSlug } from "./reading-scope"
import { sanitizeCustomInstructions } from "./telemetry"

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

export type HighlightColor = "yellow" | "green" | "blue"
export const HIGHLIGHT_COLORS: readonly HighlightColor[] = ["yellow", "green", "blue"]

/** Grifo: ancorado pelo próprio texto (quote) + vizinhança (prefix/suffix), nunca por posição. */
export interface HighlightItem extends UserItem {
  slug: string
  normTitle: string
  quote: string
  prefix: string
  suffix: string
  articleId?: string
  color: HighlightColor
  createdAt: string
  updatedAt: string
  deletedAt?: string
}

/** Nota pessoal: ligada a um grifo (highlightId) ou nota geral da norma (sem highlightId). */
export interface NoteItem extends UserItem {
  slug: string
  normTitle: string
  highlightId?: string
  articleId?: string
  quote?: string
  text: string
  createdAt: string
  updatedAt: string
  deletedAt?: string
}

/**
 * Favorito: no máximo um por norma. O id é sempre "bm:<slug>" (ver bookmarkId), para que dois
 * aparelhos que favoritam a mesma norma caiam no mesmo registro ao sincronizar.
 */
export interface BookmarkItem extends UserItem {
  slug: string
  normTitle: string
  colecao?: string
  /** Dossiê/pasta; ausente = "Sem pasta". A pasta só existe enquanto algum favorito a usa. */
  folder?: string
  createdAt: string
  updatedAt: string
  deletedAt?: string
}

export const MAX_FOLDER_NAME = 80

export function bookmarkId(slug: string): string {
  return `bm:${normalizeReadingSlug(slug)}`
}

/** Nome de pasta: sem espaços nas pontas, espaços internos colapsados, até 80 caracteres. */
export function cleanFolderName(raw: unknown): string {
  if (typeof raw !== "string") return ""
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_FOLDER_NAME).trim()
}

export interface UserPreferences {
  theme?: UserTheme
  /** Assistente IA: true = Modo estrito (somente acervo); ausente/false = Consultora Jurídica */
  aiStrictMode?: boolean
  /**
   * Assistente IA: instruções personalizadas (até 600 caracteres). "" = o usuário limpou de
   * propósito (vazio explícito, para a cópia antiga da nuvem não trazer o texto de volta).
   */
  aiCustomInstructions?: string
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
const MAX_QUOTE = 4000
const MAX_CONTEXT = 64
/** Tombstones mais velhos que isto são expurgados ao juntar (ver ADR-013). */
export const TOMBSTONE_TTL_MS = 180 * 24 * 60 * 60 * 1000
// Defesa extra: nada com cara de credencial entra num item, venha de onde vier.
const FORBIDDEN_FIELD = /api.?key|token|secret|sealed|refresh|password|senha|credential/i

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
    if (field === "updatedAt" || field === "createdAt" || field === "deletedAt") {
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

const str = (v: UserItemValue | undefined, max: number): string =>
  typeof v === "string" ? v.slice(0, max) : ""

export function isDeleted(item: UserItem): boolean {
  return typeof item.deletedAt === "string" && item.deletedAt !== ""
}

/** Carimbo que decide quem vence no merge: a última alteração (ou a exclusão, se for mais nova). */
function stampOf(item: UserItem): number {
  return Math.max(timeOf(item.updatedAt), timeOf(item.deletedAt))
}

/** Tombstone normalizado: só identificação e datas (o conteúdo apagado não fica guardado). */
function cleanTombstone(item: UserItem): UserItem {
  const deletedAt = str(item.deletedAt, 40)
  const out: UserItem = { id: item.id, updatedAt: str(item.updatedAt, 40) || deletedAt, deletedAt }
  const slug = str(item.slug, 300)
  if (slug) out.slug = slug
  const createdAt = str(item.createdAt, 40)
  if (createdAt) out.createdAt = createdAt
  return out
}

function copyDates(from: UserItem, to: UserItem) {
  const createdAt = str(from.createdAt, 40)
  const updatedAt = str(from.updatedAt, 40)
  if (createdAt) to.createdAt = createdAt
  if (updatedAt) to.updatedAt = updatedAt
}

/** Grifo: lista de campos permitidos por nome. Tombstone sobrevive mesmo sem quote/cor. */
function cleanHighlight(item: UserItem): UserItem | null {
  if (isDeleted(item)) return cleanTombstone(item)
  const slug = str(item.slug, 300).trim()
  const quote = str(item.quote, MAX_QUOTE)
  if (!slug || !quote.trim()) return null
  const color = HIGHLIGHT_COLORS.includes(item.color as HighlightColor) ? (item.color as HighlightColor) : "yellow"
  const out: UserItem = {
    id: item.id,
    slug,
    normTitle: str(item.normTitle, 300),
    quote,
    prefix: str(item.prefix, MAX_CONTEXT),
    suffix: str(item.suffix, MAX_CONTEXT),
    color,
  }
  const articleId = str(item.articleId, 80)
  if (articleId) out.articleId = articleId
  copyDates(item, out)
  return out
}

/** Nota: lista de campos permitidos por nome. Sem texto e sem deletedAt, não é nota. */
function cleanNote(item: UserItem): UserItem | null {
  if (isDeleted(item)) return cleanTombstone(item)
  const text = str(item.text, MAX_TEXT)
  if (!text.trim()) return null
  const out: UserItem = { id: item.id }
  const optional: [string, number][] = [
    ["slug", 300],
    ["normTitle", 300],
    ["highlightId", 200],
    ["articleId", 80],
    ["quote", MAX_QUOTE],
  ]
  for (const [field, max] of optional) {
    const value = str(item[field], max)
    if (value) out[field] = value
  }
  out.text = text
  copyDates(item, out)
  return out
}

/**
 * Favorito: campos permitidos por nome. O slug precisa ser de norma/lei e o id é SEMPRE refeito
 * a partir dele, inclusive em tombstones (registro antigo ou de outro aparelho com id diferente
 * é normalizado, e o cleanList junta os repetidos pelo carimbo mais novo).
 */
function cleanBookmark(item: UserItem): UserItem | null {
  const slug = normalizeReadingSlug(str(item.slug, 300))
  if (!isReadingSlug(slug)) return null
  const id = bookmarkId(slug)
  if (isDeleted(item)) return cleanTombstone({ ...item, id, slug })
  const out: UserItem = {
    id,
    slug,
    normTitle: str(item.normTitle, 300).replace(/\s+/g, " ").trim(),
    colecao: slug.split("/")[0],
  }
  const folder = cleanFolderName(item.folder)
  if (folder) out.folder = folder
  copyDates(item, out)
  return out
}

type ListField = (typeof LIST_FIELDS)[number]

const ITEM_CLEANERS: Record<ListField, (item: UserItem) => UserItem | null> = {
  bookmarks: cleanBookmark,
  highlights: cleanHighlight,
  notes: cleanNote,
}

/** Mesmo id: vence o carimbo maior; no empate vence a exclusão e, depois, o que veio por último. */
function newerOf(current: UserItem, incoming: UserItem, incomingWinsTie: boolean): UserItem {
  const a = stampOf(current)
  const b = stampOf(incoming)
  if (b !== a) return b > a ? incoming : current
  if (isDeleted(current) !== isDeleted(incoming)) return isDeleted(incoming) ? incoming : current
  return incomingWinsTie ? incoming : current
}

/** Teto de itens: saem primeiro os tombstones mais antigos; itens vivos só em último caso. */
function capItems(items: UserItem[]): UserItem[] {
  if (items.length <= MAX_ITEMS) return items
  const dead = items.filter(isDeleted).sort((x, y) => stampOf(y) - stampOf(x))
  const live = items.filter((i) => !isDeleted(i))
  const keepDead = new Set(dead.slice(0, Math.max(0, MAX_ITEMS - live.length)))
  return items.filter((i) => !isDeleted(i) || keepDead.has(i)).slice(0, MAX_ITEMS)
}

function cleanList(raw: unknown, field: ListField): UserItem[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, UserItem>()
  for (const entry of raw.slice(0, MAX_ITEMS * 2)) {
    const base = cleanItem(entry)
    const item = base ? ITEM_CLEANERS[field](base) : null
    if (!item) continue
    const seen = byId.get(item.id)
    byId.set(item.id, seen ? newerOf(seen, item, true) : item)
  }
  return capItems([...byId.values()])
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
    const strict = raw.preferences.aiStrictMode
    if (typeof strict === "boolean") data.preferences.aiStrictMode = strict
    const custom = raw.preferences.aiCustomInstructions
    if (typeof custom === "string") data.preferences.aiCustomInstructions = sanitizeCustomInstructions(custom)
  }
  for (const field of LIST_FIELDS) data[field] = cleanList(raw[field], field)
  return data
}

export function parseUserData(text: string): UserData | null {
  try {
    return sanitizeUserData(JSON.parse(text))
  } catch {
    return null
  }
}

/** Vazio = sem preferências e sem itens vivos (tombstones não contam como dado do usuário). */
export function isEmptyUserData(data: UserData): boolean {
  return (
    // Instrução limpa ("") é só marca de exclusão, não dado do usuário
    Object.entries(data.preferences).every(([k, v]) => k === "aiCustomInstructions" && v === "") &&
    LIST_FIELDS.every((field) => data[field].every(isDeleted))
  )
}

function mergeLists(local: UserItem[], remote: UserItem[], remoteDocNewer: boolean, now: number): UserItem[] {
  const out = new Map<string, UserItem>()
  for (const item of local) out.set(item.id, item)
  for (const item of remote) {
    const mine = out.get(item.id)
    out.set(item.id, mine ? newerOf(mine, item, remoteDocNewer) : item)
  }
  // Expurgo: exclusão antiga o bastante para todos os aparelhos já a terem recebido
  const alive = [...out.values()].filter((i) => !isDeleted(i) || now - stampOf(i) < TOMBSTONE_TTL_MS)
  return capItems(alive)
}

/**
 * Junta os dados deste navegador com os da nuvem (ou de um backup) sem perder nada: preferências
 * do lado mais novo vencem (as do outro lado preenchem o que faltar); listas são unidas por id e,
 * no mesmo id, vence o item de maior updatedAt, inclusive quando ele é uma exclusão (deletedAt):
 * o apagado não ressuscita. Um lado vazio nunca apaga o outro.
 */
export function mergeUserData(local: UserData, remote: UserData, now: number = Date.now()): UserData {
  const lt = timeOf(local.updatedAt)
  const rt = timeOf(remote.updatedAt)
  const remoteNewer = rt > lt
  const merged = emptyUserData()
  merged.updatedAt = remoteNewer ? remote.updatedAt : local.updatedAt
  merged.preferences = remoteNewer
    ? { ...local.preferences, ...remote.preferences }
    : { ...remote.preferences, ...local.preferences }
  for (const field of LIST_FIELDS) {
    merged[field] = mergeLists(local[field], remote[field], remoteNewer, now)
  }
  dropOrphanNotes(merged)
  return merged
}

/**
 * Nota ligada a um grifo apagado é apagada junto (ex.: um aparelho removeu o grifo e outro,
 * sem saber, editou a nota depois). Sem isso ela ficaria guardada para sempre, sem aparecer.
 */
function dropOrphanNotes(data: UserData) {
  const deletedAtById = new Map<string, string>()
  for (const h of data.highlights) if (isDeleted(h)) deletedAtById.set(h.id, String(h.deletedAt))
  if (deletedAtById.size === 0) return
  data.notes = data.notes.map((note) => {
    const gone = typeof note.highlightId === "string" ? deletedAtById.get(note.highlightId) : undefined
    if (!gone || isDeleted(note)) return note
    const when = timeOf(note.updatedAt) > timeOf(gone) ? String(note.updatedAt) : gone
    const tomb: UserItem = { id: note.id, updatedAt: when, deletedAt: when }
    if (typeof note.slug === "string") tomb.slug = note.slug
    if (typeof note.createdAt === "string") tomb.createdAt = note.createdAt
    return tomb
  })
}

// ---------- Itens de lista: criar/alterar/apagar sempre carimbando o próprio item ----------

export function activeItems<T extends UserItem>(list: T[]): T[] {
  return list.filter((i) => !isDeleted(i))
}

export function newItemId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/** Insere ou troca o item pelo id, carimbando updatedAt (e createdAt, se for novo). */
export function upsertItem(list: UserItem[], item: UserItem, now: string): UserItem {
  const index = list.findIndex((i) => i.id === item.id)
  const previous = index >= 0 ? list[index] : undefined
  const next: UserItem = { ...item, createdAt: item.createdAt ?? previous?.createdAt ?? now, updatedAt: now }
  delete next.deletedAt
  if (index >= 0) list[index] = next
  else list.push(next)
  return next
}

/** Apaga deixando o tombstone. Devolve false se o id não existe ou já estava apagado. */
export function tombstoneItem(list: UserItem[], id: string, now: string): boolean {
  const index = list.findIndex((i) => i.id === id)
  if (index < 0 || isDeleted(list[index])) return false
  const old = list[index]
  const tomb: UserItem = { id, updatedAt: now, deletedAt: now }
  if (typeof old.slug === "string") tomb.slug = old.slug
  if (typeof old.createdAt === "string") tomb.createdAt = old.createdAt
  list[index] = tomb
  return true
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
