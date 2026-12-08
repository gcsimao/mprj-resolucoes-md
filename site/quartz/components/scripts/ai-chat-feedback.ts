// Feedback 👍/👎 das respostas do Assistente IA (base do FEAT-007).
// Privacidade: o payload é montado por lista branca de campos a partir dos metadados da resposta.
// A chave de API do usuário NUNCA entra aqui (não existe em TurnMeta e campos com "key" são descartados).

/** Endpoint público (ex.: Web App do Google Apps Script). Vazio = grava só neste navegador. */
export const FEEDBACK_ENDPOINT_URL = ""

export const FEEDBACK_LOG_KEY = "mprj_ai_feedback_log"
const FEEDBACK_LOG_MAX = 200

export const FEEDBACK_REASONS = [
  "Não encontrou a norma certa",
  "Citou norma revogada/desatualizada",
  "Explicação confusa ou incompleta",
  "Outro",
] as const

export interface TurnMeta {
  question: string
  expansions: { trigger: string; targets: string[] }[]
  retrievedSlugs: { primary: string[]; related: string[] }
  provider: string
  model: string
  pageSlug: string
}

export type FeedbackRating = "up" | "down"

export interface FeedbackPayload {
  /** Id único da resposta avaliada: o registro guarda 1 entrada por resposta (sem duplicatas). */
  messageId: string
  timestamp: string
  /** null = o usuário desmarcou a avaliação (o registro local apaga a entrada). */
  rating: FeedbackRating | null
  reason: string
  comment: string
  question: string
  expansions: { trigger: string; targets: string[] }[]
  retrievedSlugs: { primary: string[]; related: string[] }
  provider: string
  model: string
  pageSlug: string
}

export type FeedbackDelivery = "remote" | "local" | "local-fallback"

/** Data/hora atual em ISO 8601 no fuso de Brasília (UTC-3), ex.: 2026-12-08T14:05:09-03:00. */
export function nowBrasiliaIso(): string {
  const shifted = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return shifted.toISOString().replace(/\.\d{3}Z$/, "-03:00")
}

const COMMENT_MAX_CHARS = 1000

/** Id curto e único por resposta (aleatório; não identifica o usuário). */
export function newMessageId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  } catch {
    // contexto sem crypto.randomUUID (ex.: http não local): cai no gerador abaixo
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function buildFeedbackPayload(
  messageId: string,
  meta: TurnMeta | undefined,
  rating: FeedbackRating | null,
  reason = "",
  comment = "",
): FeedbackPayload {
  const payload: FeedbackPayload = {
    messageId,
    timestamp: nowBrasiliaIso(),
    rating,
    reason: rating === "down" ? reason : "",
    comment: rating === "down" ? comment.trim().slice(0, COMMENT_MAX_CHARS) : "",
    question: meta?.question ?? "",
    expansions: (meta?.expansions ?? []).map((e) => ({ trigger: e.trigger, targets: [...e.targets] })),
    retrievedSlugs: {
      primary: [...(meta?.retrievedSlugs.primary ?? [])],
      related: [...(meta?.retrievedSlugs.related ?? [])],
    },
    provider: meta?.provider ?? "",
    model: meta?.model ?? "",
    pageSlug: meta?.pageSlug ?? "",
  }
  // Defesa extra: nenhum campo cujo nome lembre credencial sai daqui.
  for (const k of Object.keys(payload)) {
    if (/key|token|secret|senha|password/i.test(k)) delete (payload as any)[k]
  }
  return payload
}

/** Grava 1 entrada por messageId: substitui a anterior da mesma resposta, ou apaga se rating = null. */
function upsertLocalLog(payload: FeedbackPayload): void {
  try {
    const raw = localStorage.getItem(FEEDBACK_LOG_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    const list = (Array.isArray(parsed) ? parsed : []).filter(
      (entry: any) => entry?.messageId !== payload.messageId,
    )
    if (payload.rating !== null) list.push(payload)
    localStorage.setItem(FEEDBACK_LOG_KEY, JSON.stringify(list.slice(-FEEDBACK_LOG_MAX)))
  } catch {
    // Cota cheia ou storage bloqueado: feedback é opcional, segue sem erro.
  }
}

/** Apaga o registro local de feedback (usado por "Limpar conversa" e "Esquecer chave"). */
export function clearFeedbackLog(): void {
  try {
    localStorage.removeItem(FEEDBACK_LOG_KEY)
  } catch {
    // storage bloqueado: nada a apagar
  }
}

/** Apaga do registro local o feedback destas respostas (usado ao excluir conversas). */
export function removeFeedbackFor(messageIds: string[]): void {
  if (messageIds.length === 0) return
  try {
    const raw = localStorage.getItem(FEEDBACK_LOG_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const drop = new Set(messageIds)
    const kept = parsed.filter((entry: any) => !drop.has(entry?.messageId))
    if (kept.length === 0) localStorage.removeItem(FEEDBACK_LOG_KEY)
    else localStorage.setItem(FEEDBACK_LOG_KEY, JSON.stringify(kept))
  } catch {
    // storage bloqueado: nada a apagar
  }
}

export async function submitFeedback(payload: FeedbackPayload): Promise<FeedbackDelivery> {
  if (!FEEDBACK_ENDPOINT_URL) {
    upsertLocalLog(payload)
    return "local"
  }
  try {
    // text/plain + no-cors: aceito pelo Apps Script sem preflight (resposta opaca).
    await fetch(FEEDBACK_ENDPOINT_URL, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    })
    return "remote"
  } catch {
    upsertLocalLog(payload)
    return "local-fallback"
  }
}
