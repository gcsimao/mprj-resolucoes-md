// Painel "Meu Acervo" (FEAT-022): modelo puro (sem DOM), testado em notes-model.test.ts.
// Junta grifos e notas em "entradas" (um cartão cada), filtra, agrupa e cuida dos favoritos e
// de suas pastas. Nada aqui grava sozinho: as funções de escrita recebem o rascunho do store.
import {
  HIGHLIGHT_COLORS,
  activeItems,
  bookmarkId,
  cleanFolderName,
  isDeleted,
  timeOf,
  tombstoneItem,
  upsertItem,
  type HighlightColor,
  type UserData,
  type UserItem,
} from "./user-data-store"
import { articleLabelFromAnchorId, articleLabelFromText } from "./reading-citation"
import { isReadingSlug, normalizeReadingSlug } from "./reading-scope"

const text = (v: unknown): string => (typeof v === "string" ? v : "")

/** Comparação de busca: sem acento e sem diferença de maiúsculas. */
export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

// ---------- Notas e grifos ----------

export interface NoteEntry {
  /** Id do grifo (kind "highlight") ou da nota (kind "general"). */
  key: string
  kind: "highlight" | "general"
  slug: string
  normTitle: string
  highlightId?: string
  noteId?: string
  color?: HighlightColor
  quote: string
  note: string
  articleId?: string
  articleLabel?: string
  createdAt: string
  updatedAt: string
}

function labelOf(articleId: string, quote: string): string | undefined {
  return articleLabelFromAnchorId(articleId) ?? articleLabelFromText(quote) ?? undefined
}

/**
 * Um cartão por grifo vivo (com a nota ligada a ele, se houver) e um por nota sem grifo: a
 * "nota sobre a norma" e também a nota cujo grifo não existe mais neste aparelho (nada some).
 * Nota ligada a grifo vivo NUNCA vira cartão próprio: não há contagem em dobro.
 */
export function buildEntries(data: UserData): NoteEntry[] {
  const highlights = activeItems(data.highlights)
  const notes = activeItems(data.notes)
  const liveIds = new Set(highlights.map((h) => h.id))
  const noteByHighlight = new Map<string, UserItem>()
  for (const n of notes) {
    const hid = text(n.highlightId)
    if (!hid || !liveIds.has(hid)) continue
    const seen = noteByHighlight.get(hid)
    if (!seen || timeOf(n.updatedAt) > timeOf(seen.updatedAt)) noteByHighlight.set(hid, n)
  }
  const out: NoteEntry[] = []
  for (const h of highlights) {
    const note = noteByHighlight.get(h.id)
    const quote = text(h.quote)
    const articleId = text(h.articleId)
    const entry: NoteEntry = {
      key: h.id,
      kind: "highlight",
      slug: text(h.slug),
      normTitle: text(h.normTitle),
      highlightId: h.id,
      color: HIGHLIGHT_COLORS.includes(h.color as HighlightColor) ? (h.color as HighlightColor) : "yellow",
      quote,
      note: text(note?.text),
      createdAt: text(h.createdAt),
      updatedAt: text(note?.updatedAt) > text(h.updatedAt) ? text(note?.updatedAt) : text(h.updatedAt),
    }
    if (note) entry.noteId = note.id
    if (articleId) entry.articleId = articleId
    const label = labelOf(articleId, quote)
    if (label) entry.articleLabel = label
    out.push(entry)
  }
  for (const n of notes) {
    const hid = text(n.highlightId)
    if (hid && liveIds.has(hid)) continue
    const quote = text(n.quote)
    const articleId = text(n.articleId)
    const entry: NoteEntry = {
      key: n.id,
      kind: "general",
      slug: text(n.slug),
      normTitle: text(n.normTitle),
      noteId: n.id,
      quote,
      note: text(n.text),
      createdAt: text(n.createdAt),
      updatedAt: text(n.updatedAt),
    }
    if (articleId) entry.articleId = articleId
    const label = quote ? labelOf(articleId, quote) : undefined
    if (label) entry.articleLabel = label
    out.push(entry)
  }
  return out
}

/** Quantos cartões a página tem em "Nesta página" (é o número do contador do cabeçalho). */
export function countPageEntries(data: UserData, slug: string): number {
  const s = normalizeReadingSlug(slug)
  if (!s) return 0
  return buildEntries(data).filter((e) => e.slug === s).length
}

export type ColorFilter = "all" | HighlightColor | "noted"
export const COLOR_FILTERS: readonly ColorFilter[] = ["all", "yellow", "green", "blue", "noted"]

export interface NotesFilter {
  scope: "page" | "all"
  slug: string
  query: string
  color: ColorFilter
}

export function filterEntries(entries: NoteEntry[], filter: NotesFilter): NoteEntry[] {
  const q = fold(filter.query)
  const slug = normalizeReadingSlug(filter.slug)
  return entries.filter((e) => {
    if (filter.scope === "page" && e.slug !== slug) return false
    if (filter.color === "noted") {
      if (!e.note.trim()) return false
    } else if (filter.color !== "all") {
      if (e.kind !== "highlight" || e.color !== filter.color) return false
    }
    if (!q) return true
    return fold(`${e.quote} ${e.note} ${e.normTitle} ${e.articleLabel ?? ""}`).includes(q)
  })
}

/**
 * Ordem dentro de uma norma: notas gerais primeiro; depois os grifos na ordem do texto (quando a
 * página informa a posição de cada um) ou, sem isso, do mais antigo para o mais novo.
 */
export function sortEntries(entries: NoteEntry[], order?: Map<string, number>): NoteEntry[] {
  const rank = (e: NoteEntry): number => {
    if (e.kind === "general") return -1
    const pos = order?.get(e.key)
    return pos === undefined ? Number.MAX_SAFE_INTEGER : pos
  }
  return [...entries].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    if (ra !== rb) return ra - rb
    return timeOf(a.createdAt) - timeOf(b.createdAt) || (a.key < b.key ? -1 : 1)
  })
}

export interface NoteGroup {
  slug: string
  normTitle: string
  entries: NoteEntry[]
}

/**
 * Agrupa por norma (título em ordem alfabética). `first` é a norma atual: seus itens seguem a
 * ordem do texto (`order`) e, com `pin`, o grupo vai para o topo. Em "Todo o acervo" o painel usa
 * `pin = false`: a lista não se reordena a cada norma aberta (só o título dela ganha destaque).
 */
export function groupByNorm(
  entries: NoteEntry[],
  first = "",
  order?: Map<string, number>,
  pin = true,
): NoteGroup[] {
  const bySlug = new Map<string, NoteGroup>()
  for (const e of entries) {
    let group = bySlug.get(e.slug)
    if (!group) {
      group = { slug: e.slug, normTitle: e.normTitle, entries: [] }
      bySlug.set(e.slug, group)
    }
    if (!group.normTitle && e.normTitle) group.normTitle = e.normTitle
    group.entries.push(e)
  }
  const groups = [...bySlug.values()]
  for (const g of groups) g.entries = sortEntries(g.entries, g.slug === first ? order : undefined)
  return groups.sort((a, b) => {
    if (pin && a.slug === first) return -1
    if (pin && b.slug === first) return 1
    return (a.normTitle || a.slug).localeCompare(b.normTitle || b.slug, "pt-BR", { numeric: true })
  })
}

// ---------- Favoritos ----------

export interface BookmarkEntry {
  id: string
  slug: string
  normTitle: string
  colecao: string
  /** "" = Sem pasta. */
  folder: string
  updatedAt: string
}

/** Pastas são comparadas sem diferença de maiúsculas ("Infância" = "infância"). */
export function folderKey(name: string): string {
  return cleanFolderName(name).toLocaleLowerCase("pt-BR")
}

export function collectionLabel(colecao: string): string {
  switch (colecao) {
    case "resolucoes":
      return "GPGJ"
    case "conjuntas":
      return "Conjunta"
    case "cnmp":
      return "CNMP"
    case "referencia-base":
      return "Lei"
    default:
      return ""
  }
}

export function listBookmarks(data: UserData): BookmarkEntry[] {
  return activeItems(data.bookmarks)
    .filter((b) => isReadingSlug(text(b.slug)))
    .map((b) => ({
      id: b.id,
      slug: text(b.slug),
      normTitle: text(b.normTitle) || text(b.slug),
      colecao: text(b.colecao) || text(b.slug).split("/")[0],
      folder: cleanFolderName(b.folder),
      updatedAt: text(b.updatedAt),
    }))
}

export function findBookmark(data: UserData, slug: string): BookmarkEntry | undefined {
  const id = bookmarkId(slug)
  return listBookmarks(data).find((b) => b.id === id)
}

/** Nomes de pasta em uso (grafia do favorito alterado por último), em ordem alfabética. */
export function listFolders(data: UserData): string[] {
  const byKey = new Map<string, { name: string; at: number }>()
  for (const b of listBookmarks(data)) {
    if (!b.folder) continue
    const key = folderKey(b.folder)
    const at = timeOf(b.updatedAt)
    const seen = byKey.get(key)
    if (!seen || at > seen.at) byKey.set(key, { name: b.folder, at })
  }
  return [...byKey.values()].map((f) => f.name).sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }))
}

/** Pasta já existente com o mesmo nome (sem olhar maiúsculas) cede a sua grafia. */
function canonicalFolder(data: UserData, name: string): string {
  const clean = cleanFolderName(name)
  if (!clean) return ""
  const key = folderKey(clean)
  return listFolders(data).find((f) => folderKey(f) === key) ?? clean
}

/** Cria o favorito, revive um removido ou atualiza título/pasta. `folder` ausente mantém a pasta. */
export function setBookmark(
  draft: UserData,
  input: { slug: string; normTitle: string; folder?: string },
  now: string,
): boolean {
  const slug = normalizeReadingSlug(input.slug)
  if (!isReadingSlug(slug)) return false
  const id = bookmarkId(slug)
  const current = draft.bookmarks.find((b) => b.id === id)
  const alive = current && !isDeleted(current) ? current : undefined
  const folder = input.folder === undefined ? cleanFolderName(alive?.folder) : canonicalFolder(draft, input.folder)
  const item: UserItem = {
    id,
    slug,
    normTitle: input.normTitle.replace(/\s+/g, " ").trim().slice(0, 300) || text(alive?.normTitle),
    colecao: slug.split("/")[0],
  }
  if (folder) item.folder = folder
  if (alive?.createdAt) item.createdAt = alive.createdAt
  upsertItem(draft.bookmarks, item, now)
  return true
}

export function removeBookmark(draft: UserData, slug: string, now: string): boolean {
  return tombstoneItem(draft.bookmarks, bookmarkId(slug), now)
}

/** Move para a pasta (ou para "Sem pasta" com ""). Devolve false se o favorito não existe. */
export function moveBookmark(draft: UserData, slug: string, folder: string, now: string): boolean {
  const id = bookmarkId(slug)
  const current = draft.bookmarks.find((b) => b.id === id)
  if (!current || isDeleted(current)) return false
  const target = canonicalFolder(draft, folder)
  if (folderKey(text(current.folder)) === folderKey(target) && cleanFolderName(current.folder) === target) return true
  const next: UserItem = { ...current }
  if (target) next.folder = target
  else delete next.folder
  upsertItem(draft.bookmarks, next, now)
  return true
}

/** Renomeia a pasta em todos os favoritos dela. Devolve quantos mudaram. */
export function renameFolder(draft: UserData, from: string, to: string, now: string): number {
  const fromKey = folderKey(from)
  const target = cleanFolderName(to)
  if (!fromKey || !target) return 0
  // Renomear para o nome de outra pasta existente junta as duas (com a grafia que já existia lá)
  const other = listFolders(draft).find((f) => folderKey(f) === folderKey(target) && folderKey(f) !== fromKey)
  const finalName = other ?? target
  let changed = 0
  for (const b of [...draft.bookmarks]) {
    if (isDeleted(b) || folderKey(text(b.folder)) !== fromKey) continue
    if (text(b.folder) === finalName) continue
    upsertItem(draft.bookmarks, { ...b, folder: finalName }, now)
    changed++
  }
  return changed
}

/** "Excluir pasta": os favoritos continuam, só voltam para "Sem pasta". */
export function clearFolder(draft: UserData, name: string, now: string): number {
  const key = folderKey(name)
  if (!key) return 0
  let changed = 0
  for (const b of [...draft.bookmarks]) {
    if (isDeleted(b) || folderKey(text(b.folder)) !== key) continue
    const next: UserItem = { ...b }
    delete next.folder
    upsertItem(draft.bookmarks, next, now)
    changed++
  }
  return changed
}

/** Filtro de pasta: "*" = todas, "" = sem pasta, ou o nome de uma pasta. */
export const ALL_FOLDERS = "*"

export function filterBookmarks(list: BookmarkEntry[], query: string, folder: string): BookmarkEntry[] {
  const q = fold(query)
  const key = folder === ALL_FOLDERS ? null : folderKey(folder)
  return list.filter((b) => {
    if (key !== null && folderKey(b.folder) !== key) return false
    if (!q) return true
    return fold(`${b.normTitle} ${b.folder} ${collectionLabel(b.colecao)}`).includes(q)
  })
}

/** Filtro que continua válido depois de uma mudança nas pastas (nunca fica preso no vazio). */
export function validFolderFilter(data: UserData, folder: string): string {
  if (folder === ALL_FOLDERS) return ALL_FOLDERS
  const list = listBookmarks(data)
  if (folder === "") return list.some((b) => !b.folder) ? "" : ALL_FOLDERS
  const key = folderKey(folder)
  return listFolders(data).find((f) => folderKey(f) === key) ?? ALL_FOLDERS
}

export interface BookmarkGroup {
  /** "" = Sem pasta. */
  folder: string
  items: BookmarkEntry[]
}

/** Pastas em ordem alfabética e "Sem pasta" por último; dentro, título em ordem alfabética. */
export function groupBookmarks(list: BookmarkEntry[]): BookmarkGroup[] {
  const byKey = new Map<string, { group: BookmarkGroup; at: number }>()
  for (const b of list) {
    const key = folderKey(b.folder)
    const at = timeOf(b.updatedAt)
    let slot = byKey.get(key)
    if (!slot) {
      slot = { group: { folder: b.folder, items: [] }, at }
      byKey.set(key, slot)
    } else if (at > slot.at) {
      slot.at = at
      slot.group.folder = b.folder
    }
    slot.group.items.push(b)
  }
  const groups = [...byKey.values()].map((s) => s.group)
  for (const g of groups) {
    g.items.sort((a, b) => a.normTitle.localeCompare(b.normTitle, "pt-BR", { numeric: true }))
  }
  return groups.sort((a, b) => {
    if (!a.folder) return 1
    if (!b.folder) return -1
    return a.folder.localeCompare(b.folder, "pt-BR", { numeric: true })
  })
}
