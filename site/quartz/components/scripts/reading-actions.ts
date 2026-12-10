// Ações compartilhadas entre a Barra de Leitura (FEAT-021) e o painel "Meu Acervo" (FEAT-022).
// Cada *.inline.ts é empacotado à parte: este módulo é copiado em cada pacote e NÃO guarda estado
// que precise ser comum aos dois. A conversa entre eles é por eventos no document e sessionStorage.
// ATENÇÃO (GOTCHAS): ao editar este arquivo com o iniciar.bat ligado, regrave os *.inline.ts que
// o importam (reading-toolbar e notes-panel) para o servidor recompilar.
import {
  isDeleted,
  newItemId,
  tombstoneItem,
  upsertItem,
  type UserData,
  type UserItem,
} from "./user-data-store"
import { shortReference } from "./reading-citation"
import { isReferenceSlug, normalizeReadingSlug } from "./reading-scope"

/** Leva um trecho ao Assistente IA: { quote, normTitle, slug, articleLabel?, articleId? }. */
export const AI_QUOTE_EVENT = "mprj:ai-quote-ask"
/** Painel → barra de leitura: rolar até o grifo { id } desta página e destacá-lo. */
export const READING_FOCUS_EVENT = "mprj:reading-focus"
/** Barra de leitura → painel: grifos desenhados { slug, ids } (ids na ordem do texto). */
export const READING_APPLIED_EVENT = "mprj:reading-applied"
/** Cabeçalho → painel: abrir/fechar o Meu Acervo. */
export const NOTES_TOGGLE_EVENT = "mprj:notes-toggle"
/** Qualquer um → painel: fechar o Meu Acervo (ex.: o chat abriu numa tela pequena). */
export const NOTES_CLOSE_EVENT = "mprj:notes-close"
/** Painel → chat: fechar o Assistente IA (tela pequena: um painel por vez). */
export const AI_CHAT_CLOSE_EVENT = "mprj:ai-chat-close"

export const MAX_QUOTE = 4000
export const MAX_NOTE = 20000

// ---------- Salto pendente (ir para um grifo de outra norma) ----------

export const PENDING_JUMP_KEY = "mprj_reading_jump_v1"
export const PENDING_JUMP_TTL_MS = 15_000

export function encodePendingJump(slug: string, id: string, now: number): string {
  return JSON.stringify({ slug: normalizeReadingSlug(slug), id, ts: now })
}

/**
 * Lê o salto gravado. Devolve o id do grifo só se o salto é para ESTA página e ainda é recente;
 * expirado, de outra página ou ilegível, devolve null (quem chama apaga a chave em todo caso).
 */
export function resolvePendingJump(raw: string | null | undefined, slug: string, now: number): string | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as { slug?: unknown; id?: unknown; ts?: unknown }
    if (typeof data.slug !== "string" || typeof data.id !== "string" || typeof data.ts !== "number") return null
    if (!data.id || data.slug !== normalizeReadingSlug(slug)) return null
    const age = now - data.ts
    if (!(age >= 0 && age <= PENDING_JUMP_TTL_MS)) return null
    return data.id
  } catch {
    return null
  }
}

export function savePendingJump(slug: string, id: string): void {
  try {
    sessionStorage.setItem(PENDING_JUMP_KEY, encodePendingJump(slug, id, Date.now()))
  } catch {
    // sem sessionStorage: a página abre, só não rola até o trecho
  }
}

/** Consome o salto: a chave some sempre, sirva ou não para esta página. */
export function takePendingJump(slug: string): string | null {
  try {
    const raw = sessionStorage.getItem(PENDING_JUMP_KEY)
    if (raw === null) return null
    sessionStorage.removeItem(PENDING_JUMP_KEY)
    return resolvePendingJump(raw, slug, Date.now())
  } catch {
    return null
  }
}

// ---------- Gravação (sempre sobre o rascunho do store) ----------

/** Nota de um grifo: texto vazio apaga a nota; grifo já removido não ganha nota. */
export function saveHighlightNote(draft: UserData, highlightId: string, noteText: string, now: string): void {
  const clean = noteText.slice(0, MAX_NOTE)
  const highlight = draft.highlights.find((h) => h.id === highlightId)
  if (!highlight || isDeleted(highlight)) return
  const existing = draft.notes.find((n) => n.highlightId === highlightId && !isDeleted(n))
  if (!clean.trim()) {
    if (existing) tombstoneItem(draft.notes, existing.id, now)
    return
  }
  const note: UserItem = {
    ...(existing ?? { id: newItemId() }),
    slug: String(highlight.slug ?? ""),
    normTitle: String(highlight.normTitle ?? ""),
    highlightId,
    quote: String(highlight.quote ?? "").slice(0, 300),
    text: clean,
  }
  if (typeof highlight.articleId === "string") note.articleId = highlight.articleId
  upsertItem(draft.notes, note, now)
}

/**
 * Nota sem grifo ("nota sobre a norma"). Com `id`, edita a existente (texto vazio apaga);
 * sem `id`, cria. Devolve o id da nota ou null se nada foi gravado.
 */
export function saveGeneralNote(
  draft: UserData,
  input: { id?: string; slug: string; normTitle: string },
  noteText: string,
  now: string,
): string | null {
  const clean = noteText.slice(0, MAX_NOTE)
  const existing = input.id ? draft.notes.find((n) => n.id === input.id && !isDeleted(n)) : undefined
  if (input.id && !existing) return null // apagada em outro aparelho: não recria
  if (!clean.trim()) {
    if (existing) tombstoneItem(draft.notes, existing.id, now)
    return null
  }
  const slug = normalizeReadingSlug(existing ? String(existing.slug ?? input.slug) : input.slug)
  if (!slug) return null
  const note: UserItem = {
    ...(existing ?? { id: newItemId() }),
    slug,
    normTitle: String(existing?.normTitle || input.normTitle),
    text: clean,
  }
  return upsertItem(draft.notes, note, now).id
}

/** Apaga o grifo e as notas ligadas a ele. */
export function removeHighlightIn(draft: UserData, id: string, now: string): void {
  tombstoneItem(draft.highlights, id, now)
  for (const note of draft.notes.filter((n) => n.highlightId === id && !isDeleted(n))) {
    tombstoneItem(draft.notes, note.id, now)
  }
}

export function removeNoteIn(draft: UserData, id: string, now: string): boolean {
  return tombstoneItem(draft.notes, id, now)
}

// ---------- DOM: título da norma, área de transferência, aviso discreto ----------

/** Referência curta da norma aberta (ex.: "Resolução GPGJ nº 2.814/2026" ou "CF/88"). */
export function currentNormTitle(slug: string): string {
  const isRef = isReferenceSlug(slug)
  const fromChat = document.getElementById("ai-chat-root")?.dataset.currentTitle?.trim()
  if (fromChat) return shortReference(fromChat, isRef)
  const h1 = document
    .querySelector(".mgp-norma-header h1.mgp-norma-title")
    ?.textContent?.replace(/\*+\s*$/, "")
    .trim()
  return shortReference(h1 || document.title, isRef)
}

/** Copia em HTML rico + texto puro (Word cola formatado; Bloco de Notas cola o texto). */
export async function copyRich(html: string, plain: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        }),
      ])
      return true
    }
  } catch {
    // cai para o texto simples
  }
  try {
    await navigator.clipboard.writeText(plain)
    return true
  } catch {
    return false
  }
}

function headerBottom(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--ds-header-height")
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : 54
}

let tip: HTMLElement | null = null
let tipTimer = 0

/** Aviso discreto (.ds-copiado-tip, role="status") acima do ponto indicado; some em 2 s. */
export function showTip(message: string, at: { x: number; y: number }): void {
  if (!tip || !tip.isConnected) {
    tip = document.createElement("div")
    tip.className = "ds-copiado-tip"
    tip.setAttribute("role", "status")
    document.body.appendChild(tip)
  }
  const node = tip
  node.textContent = message
  const half = 110 // margem para o aviso não sair pela lateral da tela
  const x = Math.min(Math.max(at.x, half), Math.max(half, window.innerWidth - half))
  node.style.left = `${Math.round(x)}px`
  node.style.top = `${Math.round(Math.max(at.y, headerBottom() + 34))}px`
  requestAnimationFrame(() => node.classList.add("visible"))
  window.clearTimeout(tipTimer)
  tipTimer = window.setTimeout(() => {
    node.classList.remove("visible")
    window.setTimeout(() => {
      if (!node.classList.contains("visible")) {
        node.remove()
        if (tip === node) tip = null
      }
    }, 220)
  }, 2000)
}

export function hideTip(): void {
  window.clearTimeout(tipTimer)
  tip?.remove()
  tip = null
}

export function centerTop(rect: DOMRect): { x: number; y: number } {
  return { x: rect.left + rect.width / 2, y: rect.top }
}

export interface AiQuoteDetail {
  quote: string
  normTitle: string
  slug: string
  articleLabel?: string
  articleId?: string
}

export function askAiAbout(detail: AiQuoteDetail): void {
  document.dispatchEvent(
    new CustomEvent(AI_QUOTE_EVENT, { detail: { ...detail, quote: detail.quote.slice(0, MAX_QUOTE) } }),
  )
}
