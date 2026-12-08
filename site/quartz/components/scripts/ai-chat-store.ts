// Repositório de conversas do Assistente IA (várias conversas independentes, salvas neste navegador).
// localStorage["mprj_ai_chats_v1"] = { v: 1, activeChatId, chats: [...] }.
// A conversa ativa também fica no sessionStorage: duas abas abertas não brigam pela mesma conversa.
// Privacidade: só perguntas, respostas e metadados de busca; a chave de API nunca passa por aqui.

import { newMessageId, nowBrasiliaIso } from "./ai-chat-feedback"

export const CHATS_KEY = "mprj_ai_chats_v1"
const ACTIVE_TAB_KEY = "mprj_ai_active_chat_v1"
export const CHATS_MAX = 30
const MESSAGES_MAX = 100
const TITLE_MAX = 48
export const DEFAULT_CHAT_TITLE = "Nova conversa"

export interface StoredChat<M> {
  id: string
  title: string
  /** true = renomeada pelo usuário (o título automático não muda mais). */
  titleCustom?: boolean
  createdAt: string
  updatedAt: string
  messages: M[]
}

export interface ChatStore<M> {
  v: 1
  activeChatId: string
  chats: StoredChat<M>[]
}

type BaseMsg = { role: string; content: string; loading?: boolean }

const ts = (iso: string) => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

function newChat<M>(): StoredChat<M> {
  const now = nowBrasiliaIso()
  return { id: newMessageId(), title: DEFAULT_CHAT_TITLE, createdAt: now, updatedAt: now, messages: [] }
}

/** Título a partir da 1ª pergunta: espaços normalizados, cortado em 48 caracteres com "…". */
export function autoTitle(question: string): string {
  const clean = question.replace(/\s+/g, " ").trim()
  if (!clean) return DEFAULT_CHAT_TITLE
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean
}

function isChatLike(c: any): boolean {
  return c && typeof c.id === "string" && Array.isArray(c.messages)
}

/**
 * Lê o repositório. Na primeira vez, migra o histórico antigo (sessionStorage, conversa única).
 * `sanitize` limpa as mensagens de cada conversa (remove "carregando", marca pergunta sem resposta etc.).
 */
export function loadStore<M extends BaseMsg>(
  sanitize: (raw: any[]) => M[],
  legacyHistoryKey: string,
): ChatStore<M> {
  let store: ChatStore<M> | null = null
  try {
    const raw = localStorage.getItem(CHATS_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    if (parsed && Array.isArray(parsed.chats)) {
      const chats: StoredChat<M>[] = parsed.chats.filter(isChatLike).map((c: any) => ({
        id: c.id,
        title: typeof c.title === "string" && c.title ? c.title : DEFAULT_CHAT_TITLE,
        ...(c.titleCustom ? { titleCustom: true } : {}),
        createdAt: typeof c.createdAt === "string" ? c.createdAt : nowBrasiliaIso(),
        updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : nowBrasiliaIso(),
        messages: sanitize(c.messages),
      }))
      store = { v: 1, activeChatId: String(parsed.activeChatId || ""), chats }
    }
  } catch {
    store = null
  }

  if (!store) store = { v: 1, activeChatId: "", chats: [] }

  // Migração transparente do histórico antigo (uma conversa só, no sessionStorage desta aba).
  // Vale também quando o repositório novo já existe (ex.: outra aba aberta antes da atualização).
  try {
    const legacy = sessionStorage.getItem(legacyHistoryKey)
    if (legacy !== null) {
      const parsed = JSON.parse(legacy)
      const messages = Array.isArray(parsed) ? sanitize(parsed) : []
      if (messages.length > 0) {
        const chat = newChat<M>()
        chat.messages = messages
        const firstQuestion = messages.find((m) => m.role === "user")
        if (firstQuestion) chat.title = autoTitle(firstQuestion.content)
        store.chats.push(chat)
        store.activeChatId = chat.id
        sessionStorage.setItem(ACTIVE_TAB_KEY, chat.id)
      }
      // Só apaga o histórico antigo depois que a conversa migrada foi gravada (sem risco de perder mensagens)
      localStorage.setItem(CHATS_KEY, JSON.stringify(store))
      sessionStorage.removeItem(legacyHistoryKey)
    }
  } catch {
    // storage bloqueado ou cheio: o histórico antigo fica onde está e tenta de novo na próxima carga
  }

  if (store.chats.length === 0) {
    const chat = newChat<M>()
    store.chats.push(chat)
    store.activeChatId = chat.id
  }

  // A aba atual tem preferência (cada aba continua na conversa em que estava)
  let tabActive = ""
  try {
    tabActive = sessionStorage.getItem(ACTIVE_TAB_KEY) || ""
  } catch {
    tabActive = ""
  }
  const exists = (id: string) => store!.chats.some((c) => c.id === id)
  if (tabActive && exists(tabActive)) store.activeChatId = tabActive
  else if (!exists(store.activeChatId)) store.activeChatId = mostRecent(store.chats).id
  return store
}

function mostRecent<M>(chats: StoredChat<M>[]): StoredChat<M> {
  return chats.reduce((a, b) => (ts(b.updatedAt) > ts(a.updatedAt) ? b : a))
}

/** Remove a conversa mais antiga (por atualização) que não seja a ativa nem a protegida. */
function dropOldest<M>(store: ChatStore<M>, protectedId?: string): boolean {
  const candidates = store.chats.filter((c) => c.id !== store.activeChatId && c.id !== protectedId)
  if (candidates.length === 0) return false
  const oldest = candidates.reduce((a, b) => (ts(b.updatedAt) < ts(a.updatedAt) ? b : a))
  store.chats = store.chats.filter((c) => c !== oldest)
  return true
}

function isQuotaError(err: unknown): boolean {
  const e = err as { name?: string; code?: number } | null
  return Boolean(e && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22))
}

/**
 * Grava o repositório. Mantém até 30 conversas e 100 mensagens por conversa; se a cota estourar,
 * descarta a conversa mais antiga (nunca a ativa nem `protectedId`) e tenta de novo.
 * Devolve as conversas descartadas (para apagar também o feedback local delas).
 */
export function saveStore<M extends BaseMsg>(store: ChatStore<M>, protectedId?: string): StoredChat<M>[] {
  const before = [...store.chats]
  while (store.chats.length > CHATS_MAX && dropOldest(store, protectedId)) {
    // poda pelo limite de conversas
  }
  try {
    sessionStorage.setItem(ACTIVE_TAB_KEY, store.activeChatId)
  } catch {
    // ignora
  }
  for (;;) {
    const serializable = {
      v: 1,
      activeChatId: store.activeChatId,
      chats: store.chats.map((c) => ({
        ...c,
        messages: c.messages.filter((m) => !m.loading).slice(-MESSAGES_MAX),
      })),
    }
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(serializable))
      break
    } catch (err) {
      if (!isQuotaError(err) || !dropOldest(store, protectedId)) break // sem como liberar: segue sem gravar
    }
  }
  return before.filter((c) => !store.chats.includes(c))
}

export function getActiveChat<M>(store: ChatStore<M>): StoredChat<M> {
  return store.chats.find((c) => c.id === store.activeChatId) ?? store.chats[0]
}

export function findChat<M>(store: ChatStore<M>, id: string): StoredChat<M> | undefined {
  return store.chats.find((c) => c.id === id)
}

/** Cria e ativa uma conversa nova (se a ativa ainda está vazia, só a reaproveita). */
export function createChat<M>(store: ChatStore<M>): StoredChat<M> {
  const active = getActiveChat(store)
  if (active && active.messages.length === 0) return active
  const chat = newChat<M>()
  store.chats.push(chat)
  store.activeChatId = chat.id
  return chat
}

/** Exclui a conversa; se era a ativa, ativa a mais recente (ou cria uma vazia). */
export function deleteChat<M>(store: ChatStore<M>, id: string): StoredChat<M> | undefined {
  const target = findChat(store, id)
  if (!target) return undefined
  store.chats = store.chats.filter((c) => c.id !== id)
  if (store.chats.length === 0) store.chats.push(newChat<M>())
  if (store.activeChatId === id || !findChat(store, store.activeChatId)) {
    store.activeChatId = mostRecent(store.chats).id
  }
  return target
}

export function deleteAllChats<M>(store: ChatStore<M>): StoredChat<M>[] {
  const removed = store.chats
  const chat = newChat<M>()
  store.chats = [chat]
  store.activeChatId = chat.id
  return removed
}

export function renameChat<M>(store: ChatStore<M>, id: string, title: string): void {
  const chat = findChat(store, id)
  const clean = title.replace(/\s+/g, " ").trim().slice(0, 80)
  if (!chat || !clean) return
  chat.title = clean
  chat.titleCustom = true
}

/** Marca a conversa como atualizada e gera o título automático pela 1ª pergunta. */
export function touchChat<M extends BaseMsg>(chat: StoredChat<M>): void {
  chat.updatedAt = nowBrasiliaIso()
  if (!chat.titleCustom) {
    const first = chat.messages.find((m) => m.role === "user")
    chat.title = first ? autoTitle(first.content) : DEFAULT_CHAT_TITLE
  }
}

/** Ids das respostas de uma conversa (para apagar o feedback local junto). */
export function messageIdsOf<M>(chats: StoredChat<M>[]): string[] {
  const ids: string[] = []
  for (const c of chats) {
    for (const m of c.messages as any[]) if (m && typeof m.messageId === "string") ids.push(m.messageId)
  }
  return ids
}

const TZ = "America/Sao_Paulo"
const dayKey = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: TZ })

/** "hoje 14:05", "ontem 09:12" ou "08/12" (no fuso de Brasília). */
export function formatChatDate(iso: string): string {
  const t = ts(iso)
  if (!t) return ""
  const d = new Date(t)
  const now = new Date()
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const time = d.toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })
  if (dayKey(d) === dayKey(now)) return `hoje ${time}`
  if (dayKey(d) === dayKey(yesterday)) return `ontem ${time}`
  const sameYear =
    d.toLocaleDateString("pt-BR", { timeZone: TZ, year: "numeric" }) ===
    now.toLocaleDateString("pt-BR", { timeZone: TZ, year: "numeric" })
  return d.toLocaleDateString("pt-BR", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    ...(sameYear ? {} : { year: "2-digit" }),
  })
}

/** Ordena para a lista: mais recente primeiro. */
export function sortedChats<M>(store: ChatStore<M>): StoredChat<M>[] {
  return [...store.chats].sort((a, b) => ts(b.updatedAt) - ts(a.updatedAt))
}
