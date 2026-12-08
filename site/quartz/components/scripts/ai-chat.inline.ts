import { createSettingsModal } from "./ai-chat-settings"
import { FILTER_CHANGE_EVENT, getAcervoFilter } from "./acervo-filter-engine"
import { normalizeSlug } from "./acervo-filter"
import { loadSharedAiIndex } from "./ai-index-cache"
import {
  buildFeedbackPayload,
  clearFeedbackLog,
  FeedbackRating,
  newMessageId,
  removeFeedbackFor,
  submitFeedback,
  TurnMeta,
} from "./ai-chat-feedback"
import {
  createChat,
  deleteAllChats,
  deleteChat,
  findChat,
  getActiveChat,
  loadStore,
  messageIdsOf,
  renameChat,
  saveStore,
  sortedChats,
  StoredChat,
  touchChat,
  CHATS_KEY,
} from "./ai-chat-store"
import { aiIcon } from "./ai-chat-icons"
import { bindResizeHandle, refreshPanelLayout, syncCompactClasses } from "./ai-chat-resize"
import { createConversationList } from "./ai-chat-conversations"
import {
  bindMessageActions,
  buildAssistantActions,
  buildEditBox,
  buildFeedbackForm,
  buildUserActions,
  copyToClipboard,
  flashCopyResult,
} from "./ai-chat-message-actions"
import {
  type AiRefDiploma,
  type RefCitation,
  articleLabel,
  describeHeading,
  detectReferenceDiplomas,
  extractArticle,
  extractFrom,
  extractRefCitations,
  fetchRefBlocks,
  formatOutline,
  rankCitations,
  refDisplayName,
  stripReferenceNumbers,
} from "./ai-chat-referencia"

interface AiIndexItem {
  slug: string
  id?: string
  colecao: string
  tipo_ato?: string
  numero: string
  ano: number | null
  data_publicacao?: string
  titulo: string
  status: string
  area: string
  tema: string
  assunto: string
  ementa: string
  altera: string[]
  alterada_por: string[]
  revoga: string[]
  revogada_por: string[]
  excerto: string
}

interface AiSynonyms {
  acronyms: Record<string, string[]>
  phrases: Record<string, string[]>
}

interface AiIndexPayload {
  version: number
  collections: Record<string, string>
  total: number
  synonyms?: AiSynonyms
  items: AiIndexItem[]
  /** Legislação Estruturante (referencia-base/): só metadados + sumário; o texto vem sob demanda. */
  referencias?: AiRefDiploma[]
}

interface QueryExpansionInfo {
  trigger: string
  targets: string[]
}

interface ChatMessage {
  role: "user" | "assistant" | "system"
  content: string
  loading?: boolean
  sources?: { titulo: string; slug: string; status: string; tipo_ato?: string; colecao?: string }[]
  expansions?: QueryExpansionInfo[]
  /** Resultado do turno (ausente em históricos antigos = concluído). */
  status?: "done" | "error" | "aborted"
  /** Metadados do turno para feedback (nunca contém a chave de API). */
  meta?: TurnMeta
  /** Id único da resposta, usado pelo feedback para não duplicar entradas no registro. */
  messageId?: string
  /** Avaliação atual (ausente = sem avaliação). Pode ser trocada ou desmarcada a qualquer momento. */
  feedback?: { rating: FeedbackRating; reason?: string; comment?: string }
}

const ABORTED_TEXT = "Resposta interrompida."

function makeAbortError(): Error {
  const err = new Error(ABORTED_TEXT)
  err.name = "AbortError"
  return err
}

interface ModelOption {
  id: string
  label: string
}

interface ProviderPreset {
  label: string
  models: ModelOption[]
  keyUrl?: string
  keyLinkText?: string
  steps?: string[]
  defaultBaseUrl?: string
}

const PROVIDERS: Record<string, ProviderPreset> = {
  gemini: {
    label: "Google Gemini",
    models: [],
    keyUrl: "https://aistudio.google.com/apikey",
    keyLinkText: "Como gerar sua chave gratuita no Google AI Studio",
    steps: [
      "Entre com sua conta Google no link acima.",
      'Clique em "Create API key" (Criar chave de API).',
      "Copie a chave gerada e cole no campo abaixo para carregar automaticamente os modelos da sua conta.",
    ],
  },
  openai: {
    label: "OpenAI (ChatGPT API)",
    models: [
      { id: "gpt-4o-mini", label: "gpt-4o-mini — Rápido e econômico" },
      { id: "gpt-4.1-mini", label: "gpt-4.1-mini — Equilibrado" },
      { id: "gpt-4.1", label: "gpt-4.1 — Máxima capacidade" },
    ],
    keyUrl: "https://platform.openai.com/api-keys",
    keyLinkText: "Como gerar sua chave na OpenAI Platform",
    steps: [
      "Acesse platform.openai.com com sua conta OpenAI.",
      'Clique em "Create new secret key" e dê um nome à chave.',
      "Copie a chave exibida e cole no campo abaixo.",
    ],
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  groq: {
    label: "Groq",
    models: [
      { id: "llama-3.3-70b-versatile", label: "llama-3.3-70b-versatile — Llama 3.3 70B (Recomendado)" },
      { id: "openai/gpt-oss-20b", label: "openai/gpt-oss-20b — Leve e rápido" },
    ],
    keyUrl: "https://console.groq.com/keys",
    keyLinkText: "Como gerar sua chave gratuita no Groq Console",
    steps: [
      "Entre com Google ou GitHub no Groq Console.",
      'Clique em "Create API Key" e informe um nome.',
      "Copie a chave gerada e cole no campo abaixo.",
    ],
    defaultBaseUrl: "https://api.groq.com/openai/v1",
  },
  custom: {
    label: "OpenAI-Compatível / IA Local",
    models: [],
    steps: [
      "Informe a Base URL compatível com OpenAI (ex.: https://openrouter.ai/api/v1 ou http://localhost:11434/v1 para Ollama).",
      'Clique em "Carregar modelos da chave" ou digite manualmente o ID do modelo.',
      "Informe a API key (para Ollama local, pode deixar em branco ou digitar 'ollama').",
    ],
  },
}

const STORAGE_KEYS = {
  provider: "mprj_ai_provider",
  modelSelect: "mprj_ai_model_select",
  modelCustom: "mprj_ai_model_custom",
  baseUrl: "mprj_ai_base_url",
  remember: "mprj_ai_remember_key",
  apiKey: "mprj_ai_api_key",
  history: "mprj_ai_chat_history_v1",
  isOpen: "mprj_ai_chat_open_v1",
  /** Aviso pendente no botão flutuante ("ready" | "error"), mantido entre navegações SPA. */
  bgStatus: "mprj_ai_bg_status_v1",
  includeRevoked: "mprj_ai_include_revoked",
  useCurrentPage: "mprj_ai_use_current_page",
  restrictFilter: "mprj_ai_restrict_filter",
  modelsCache: "mprj_ai_models_cache_v1",
}

const PT_STOPWORDS = new Set([
  "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das",
  "em", "no", "na", "nos", "nas", "por", "pelo", "pela", "pelos", "pelas", "para",
  "com", "sem", "sob", "sobre", "entre", "ate", "apos", "ante", "contra", "desde",
  "que", "qual", "quais", "quem", "onde", "como", "quando", "porque", "se", "ou",
  "e", "mas", "nem", "tambem", "ja", "nao", "sim", "muito", "mais", "menos", "bem",
  "ser", "estar", "ter", "haver", "fazer", "pode", "podem", "deve", "devem", "ha",
  "foi", "sao", "era", "esta", "este", "isto", "esse", "essa", "isso",
  "aquele", "aquela", "aquilo", "meu", "minha", "seu", "sua", "nosso", "nossa",
  "art", "artigo", "resolucao", "resolucoes", "dispoe",
])

function getActOriginLabel(item: AiIndexItem): string {
  if (item.tipo_ato && item.tipo_ato.trim()) return item.tipo_ato.trim()
  if (item.colecao === "conjuntas") return "Resolução Conjunta GPGJ/CGMP"
  if (item.colecao === "cnmp") return "Resolução CNMP"
  return "Resolução GPGJ"
}

function formatPublicationDateBr(raw?: string | null): string {
  const s = (raw || "").trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s
  return ""
}

function formatNormRelations(item: AiIndexItem): string {
  const parts: string[] = []
  if (item.altera?.length) parts.push(`Altera: ${item.altera.join(", ")}`)
  if (item.alterada_por?.length) parts.push(`Alterada por: ${item.alterada_por.join(", ")}`)
  if (item.revoga?.length) parts.push(`Revoga: ${item.revoga.join(", ")}`)
  if (item.revogada_por?.length) parts.push(`Revogada por: ${item.revogada_por.join(", ")}`)
  return parts.join(" | ")
}

function buildNormMetadataLines(item: AiIndexItem): string {
  const originLabel = getActOriginLabel(item)
  const pubDateBr = formatPublicationDateBr(item.data_publicacao)
  const relations = formatNormRelations(item)
  const clf = [item.area, item.tema, item.assunto].filter(Boolean).join(" › ") || "-"
  const lines = [
    `### [${originLabel}] ${item.titulo}`,
    `- Coleção / Tipo do ato: ${originLabel} (coleção: ${item.colecao})`,
    `- Link interno: [${item.titulo}](${item.slug}.html)`,
    `- Status de vigência: ${item.status}`,
  ]
  if (pubDateBr) lines.push(`- Data de publicação: ${pubDateBr}`)
  if (relations) lines.push(`- Relações normativas: ${relations}`)
  lines.push(`- Classificação (Área › Tema › Assunto): ${clf}`)
  lines.push(`- Ementa: ${item.ementa}`)
  return lines.join("\n")
}

function getShortCollectionBadge(item: { tipo_ato?: string; colecao?: string }): string {
  const tipo = (item.tipo_ato || "").toLowerCase()
  if (item.colecao === "cnmp") {
    return tipo.includes("conjunt") ? "CNMP · Conjunta" : "CNMP"
  }
  if (item.colecao === "conjuntas") return "MPRJ · Conjunta"
  if (item.colecao === "referencia") return "Legislação"
  return "MPRJ · GPGJ"
}

function resolveRelatedItem(
  ref: string,
  srcCol: string,
  byId: Map<string, AiIndexItem>,
  gpgjByNum: Map<string, AiIndexItem>,
): AiIndexItem | undefined {
  const direct = byId.get(ref)
  if (direct) return direct
  if (srcCol === "gpgj") {
    return gpgjByNum.get(ref)
  }
  return undefined
}

let cachedIndex: AiIndexPayload | null = null
let indexLoadPromise: Promise<AiIndexPayload> | null = null

function resolveSiteUrl(baseDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "")
  if (!baseDir || baseDir === ".") {
    return `./${cleanRel}`
  }
  return `${baseDir.replace(/\/+$/, "")}/${cleanRel}`
}

function normalizeGeminiModelId(raw: string): string {
  return (raw || "").trim().replace(/^models\//i, "")
}

function normalizeText(str: string): string {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

function normalizePadded(str: string): string {
  const clean = normalizeText(str).replace(/[^a-z0-9]+/g, " ").trim()
  return clean ? ` ${clean} ` : " "
}

function tokenize(str: string, protectedKeys?: Set<string>): string[] {
  return normalizeText(str)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2 && (!PT_STOPWORDS.has(t) || Boolean(protectedKeys?.has(t))))
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function matchTokenInPadded(paddedField: string, tok: string): boolean {
  if (!tok) return false
  if (tok.length <= 3) {
    return paddedField.includes(` ${tok} `)
  }
  return paddedField.includes(` ${tok}`)
}

function matchPhraseInPadded(paddedField: string, phrase: string): boolean {
  if (!phrase) return false
  return paddedField.includes(` ${phrase} `)
}

interface PreparedDoc {
  item: AiIndexItem
  fields: {
    assunto: string
    titulo: string
    tema: string
    ementa: string
    area: string
    excerto: string
  }
  allPadded: string
}

interface PreparedPhraseTrigger {
  key: string
  regex: RegExp
  targets: string[]
  requiresUppercase: boolean
}

interface PreparedIndex {
  docs: PreparedDoc[]
  byId: Map<string, AiIndexItem>
  gpgjByNum: Map<string, AiIndexItem>
  acronymKeys: Set<string>
  acronyms: Record<string, string[]>
  phraseTriggers: PreparedPhraseTrigger[]
}

const preparedIndexCache = new WeakMap<AiIndexPayload, PreparedIndex>()

function getPreparedIndex(index: AiIndexPayload): PreparedIndex {
  const cached = preparedIndexCache.get(index)
  if (cached) return cached

  const byId = new Map<string, AiIndexItem>()
  const gpgjByNum = new Map<string, AiIndexItem>()
  const docs: PreparedDoc[] = []

  for (const item of index.items) {
    const stem = item.id || item.slug.split("/").pop() || item.slug
    byId.set(stem, item)
    if (item.colecao === "gpgj" && item.numero && !gpgjByNum.has(item.numero)) {
      gpgjByNum.set(item.numero, item)
    }

    const originLabel = getActOriginLabel(item)
    const assunto = normalizePadded(item.assunto)
    const titulo = normalizePadded(`${originLabel} ${item.titulo}`)
    const tema = normalizePadded(item.tema)
    const ementa = normalizePadded(item.ementa)
    const area = normalizePadded(item.area)
    const excerto = normalizePadded(item.excerto)
    const allPadded = `${assunto}${titulo}${tema}${ementa}${area}${excerto}`

    docs.push({
      item,
      fields: { assunto, titulo, tema, ementa, area, excerto },
      allPadded,
    })
  }

  const acronyms = index.synonyms?.acronyms ?? {}
  const phrases = index.synonyms?.phrases ?? {}
  const acronymKeys = new Set(Object.keys(acronyms))

  // Ordena gatilhos de frases do mais longo para o mais curto para priorizar expressões específicas
  const phraseTriggers: PreparedPhraseTrigger[] = Object.entries(phrases)
    .sort((a, b) => b[0].length - a[0].length)
    .map(([key, targets]) => {
      const words = key.split(" ").filter(Boolean)
      const pattern = words
        .map((w) => (w.length >= 4 && !w.endsWith("s") ? `${escapeRegExp(w)}s?` : escapeRegExp(w)))
        .join(" ")
      const requiresUppercase = words.length === 1 && (PT_STOPWORDS.has(key) || key === "cai")
      return {
        key,
        regex: new RegExp(`(?<= )(${pattern})(?= )`, "g"),
        targets,
        requiresUppercase,
      }
    })

  const prepared: PreparedIndex = {
    docs,
    byId,
    gpgjByNum,
    acronymKeys,
    acronyms,
    phraseTriggers,
  }
  preparedIndexCache.set(index, prepared)
  return prepared
}

interface ExpandedTarget {
  phrase: string
  tokens: string[]
  weightMultiplier: number
}

interface QueryConcept {
  trigger: string
  literalPhrase: string
  originalTokens: string[]
  targets: ExpandedTarget[]
}

interface ExpandedQuery {
  concepts: QueryConcept[]
  allOriginalTokens: string[]
  expansions: QueryExpansionInfo[]
}

function buildExpandedTargets(rawTargets: string[], protectedKeys: Set<string>): ExpandedTarget[] {
  return rawTargets
    .map((phrase, idx) => {
      const cleanPhrase = normalizeText(phrase).replace(/[^a-z0-9]+/g, " ").trim()
      const tokens = tokenize(cleanPhrase, protectedKeys)
      const weightMultiplier = idx === 0 ? 1.0 : idx === 1 ? 0.85 : 0.65
      return { phrase: cleanPhrase, tokens, weightMultiplier }
    })
    .filter((t) => t.phrase.length > 0)
}

function expandQuery(query: string, prepared: PreparedIndex): ExpandedQuery {
  const paddedQuery = normalizePadded(query)
  const allOriginalTokens = tokenize(query, prepared.acronymKeys)
  const concepts: QueryConcept[] = []
  const expansions: QueryExpansionInfo[] = []

  // 1. Detectar gatilhos de phrases (com suporte a plural simples s? em palavras >= 4 chars)
  const matchedSpans: { start: number; end: number }[] = []
  const absorbedTokenCounts = new Map<string, number>()

  for (const trig of prepared.phraseTriggers) {
    if (trig.requiresUppercase) {
      const upperRe = new RegExp(`\\b${escapeRegExp(trig.key.toUpperCase())}\\b`)
      if (!upperRe.test(query)) continue
    }

    trig.regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = trig.regex.exec(paddedQuery)) !== null) {
      const start = m.index
      const end = start + m[1].length
      const overlaps = matchedSpans.some((s) => !(end <= s.start || start >= s.end))
      if (overlaps) continue

      matchedSpans.push({ start, end })
      const matchedLiteral = m[1].trim()
      const litTokens = trig.requiresUppercase ? [] : tokenize(matchedLiteral, prepared.acronymKeys)
      for (const lt of litTokens) {
        absorbedTokenCounts.set(lt, (absorbedTokenCounts.get(lt) || 0) + 1)
      }

      const targets = buildExpandedTargets(trig.targets, prepared.acronymKeys)
      concepts.push({
        trigger: matchedLiteral,
        literalPhrase: matchedLiteral,
        originalTokens: litTokens,
        targets,
      })
      const displayTargets = trig.targets.filter((t) => t !== matchedLiteral)
      if (displayTargets.length > 0) {
        expansions.push({
          trigger: trig.requiresUppercase ? matchedLiteral.toUpperCase() : matchedLiteral,
          targets: displayTargets,
        })
      }
      break
    }
  }

  // 2. Processar tokens originais remanescentes (incluindo siglas em acronyms)
  const seenTokens = new Set<string>()
  for (const tok of allOriginalTokens) {
    const absorbed = absorbedTokenCounts.get(tok) || 0
    if (absorbed > 0) {
      absorbedTokenCounts.set(tok, absorbed - 1)
      continue
    }
    if (seenTokens.has(tok)) continue
    seenTokens.add(tok)

    const acroTargets = prepared.acronyms[tok]
    if (acroTargets && acroTargets.length > 0) {
      const targets = buildExpandedTargets(acroTargets, prepared.acronymKeys)
      concepts.push({
        trigger: tok.toUpperCase(),
        literalPhrase: tok,
        originalTokens: [tok],
        targets,
      })
      expansions.push({
        trigger: tok.toUpperCase(),
        targets: acroTargets,
      })
    } else {
      concepts.push({
        trigger: tok,
        literalPhrase: tok,
        originalTokens: [tok],
        targets: [],
      })
    }
  }

  return { concepts, allOriginalTokens, expansions }
}

function extractQueryNumbers(query: string): Set<string> {
  const nums = new Set<string>()
  const matches = query.matchAll(/\b(\d{1,2}\.\d{3}|\d{1,4})(?:\s*\/\s*\d{2,4})?\b/g)
  for (const m of matches) {
    const cleaned = m[1].replace(/\./g, "").replace(/^0+/, "")
    if (cleaned) {
      const n = parseInt(cleaned, 10)
      if (n >= 1 && n <= 9999 && !(n >= 1975 && n <= 2035)) {
        nums.add(String(n))
      }
    }
  }
  return nums
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function sanitizeHref(rawHref: string, baseDir: string): { href: string; external: boolean; slug?: string } | null {
  const trimmed = rawHref.trim()
  if (!trimmed) return null
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return null

  if (/^https:\/\//i.test(trimmed)) {
    return { href: trimmed, external: true }
  }

  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    /^(?:resolucoes|conjuntas|cnmp|referencia-base|areas|indice)\b/i.test(trimmed)
  ) {
    // Mantém a âncora de artigo (ex.: referencia-base/ref-cf-1988.html#art-5); descarta âncora estranha
    const hashAt = trimmed.indexOf("#")
    const rawHash = hashAt >= 0 ? trimmed.slice(hashAt) : ""
    const hash = /^#[a-z0-9-]+$/i.test(rawHash) ? rawHash : ""
    const cleanSlug = (hashAt >= 0 ? trimmed.slice(0, hashAt) : trimmed)
      .replace(/^(?:\.\.\/)+/, "")
      .replace(/^\.\//, "")
      .replace(/\.(?:md|html)$/i, "")
    if (!cleanSlug) return null
    const href = `${resolveSiteUrl(baseDir, `${cleanSlug}.html`)}${hash}`
    return { href, external: false, slug: cleanSlug }
  }

  return null
}

function formatSafeMarkdown(rawText: string, baseDir: string): string {
  let safe = escapeHtml(rawText)

  safe = safe.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const decodedUrl = rawUrl.replace(/&amp;/g, "&")
    const checked = sanitizeHref(decodedUrl, baseDir)
    if (!checked) return label
    if (checked.external) {
      return `<a href="${escapeHtml(checked.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    }
    return `<a href="${escapeHtml(checked.href)}" class="internal" data-slug="${escapeHtml(checked.slug ?? "")}">${label}</a>`
  })

  safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>")
  safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  safe = safe.replace(/\*([^*]+)\*/g, "<em>$1</em>")
  safe = safe.replace(/(^|\s)_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, "$1<em>$2</em>")

  const blocks = safe.split(/\n{2,}/)
  return blocks
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean)
      if (lines.length === 0) return ""
      if (lines.every((l) => /^[-*•]\s+/.test(l))) {
        const items = lines.map((l) => `<li>${l.replace(/^[-*•]\s+/, "")}</li>`).join("")
        return `<ul>${items}</ul>`
      }
      return `<p>${lines.join("<br>")}</p>`
    })
    .join("")
}

function extractApiErrorMessage(bodyText: string): string {
  const trimmed = (bodyText || "").trim()
  if (!trimmed) return "sem detalhes retornados pela API."
  try {
    const parsed = JSON.parse(trimmed)
    const msg =
      parsed?.error?.message ||
      parsed?.message ||
      parsed?.detail ||
      (Array.isArray(parsed) ? parsed[0]?.error?.message : "")
    if (msg && typeof msg === "string") {
      return msg.trim()
    }
  } catch {
    // Corpo não é JSON
  }
  return trimmed.slice(0, 260)
}

function mapApiError(status: number, bodyText: string): string {
  const detail = extractApiErrorMessage(bodyText)
  if (status === 401 || status === 403) {
    return `Erro ${status} (chave inválida ou sem permissão): ${detail}`
  }
  if (status === 404) {
    return `Erro 404 (modelo ou endpoint não encontrado): ${detail}`
  }
  if (status === 429) {
    return `Erro 429 (cota ou limite de requisições excedido): ${detail}`
  }
  return `Erro HTTP ${status}: ${detail}`
}

function parseGeminiVersionScore(id: string): number {
  const m = id.match(/^gemini-(\d+)(?:\.(\d+))?/i)
  if (!m) return 0
  return parseInt(m[1], 10) * 100 + parseInt(m[2] || "0", 10)
}

function pickBestDefaultModel(provider: string, models: ModelOption[]): string {
  if (models.length === 0) return ""
  if (provider === "gemini") {
    const flashCandidates = models.filter((m) => /flash/i.test(m.id))
    if (flashCandidates.length > 0) {
      // Prefere a versão mais recente de flash (estável antes de preview/exp, flash padrão antes de flash-lite)
      const ranked = [...flashCandidates].sort((a, b) => {
        const va = parseGeminiVersionScore(a.id)
        const vb = parseGeminiVersionScore(b.id)
        if (vb !== va) return vb - va
        const liteA = /lite/i.test(a.id) ? 1 : 0
        const liteB = /lite/i.test(b.id) ? 1 : 0
        if (liteA !== liteB) return liteA - liteB
        const expA = /(?:exp|preview|latest)/i.test(a.id) ? 1 : 0
        const expB = /(?:exp|preview|latest)/i.test(b.id) ? 1 : 0
        if (expA !== expB) return expA - expB
        return a.id.localeCompare(b.id)
      })
      return ranked[0].id
    }
  }
  return models[0].id
}

function getProviderBaseUrl(provider: string, customBaseUrl: string): string {
  if (provider === "openai") return "https://api.openai.com/v1"
  if (provider === "groq") return "https://api.groq.com/openai/v1"
  return (customBaseUrl || "").trim().replace(/\/+$/, "")
}

async function fetchModelsFromApi(
  provider: string,
  apiKey: string,
  customBaseUrl: string,
): Promise<ModelOption[]> {
  if (provider === "gemini") {
    if (!apiKey) {
      throw new Error("Cole sua chave do Google AI Studio antes de carregar os modelos.")
    }
    const url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100"
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
    })
    if (!resp.ok) {
      throw new Error(mapApiError(resp.status, await resp.text()))
    }
    const data = await resp.json()
    const rawModels: any[] = Array.isArray(data?.models) ? data.models : []
    const excludedRe = /(?:audio|tts|image|imagen|embedding|embed|aqa|veo|robotics|computer-use|transcribe|speech|live|native-audio)/i

    const filtered: ModelOption[] = rawModels
      .filter((m) => {
        const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : []
        if (!methods.includes("generateContent")) return false
        const id = normalizeGeminiModelId(String(m?.name || ""))
        if (!id.toLowerCase().startsWith("gemini-")) return false
        if (excludedRe.test(id)) return false
        return true
      })
      .map((m) => {
        const id = normalizeGeminiModelId(String(m.name))
        const displayName = typeof m.displayName === "string" ? m.displayName.trim() : ""
        return {
          id,
          label: displayName && displayName.toLowerCase() !== id.toLowerCase() ? `${displayName} (${id})` : id,
        }
      })

    // Ordena por versão decrescente (mais recentes primeiro) e flash antes de pro
    filtered.sort((a, b) => {
      const va = parseGeminiVersionScore(a.id)
      const vb = parseGeminiVersionScore(b.id)
      if (vb !== va) return vb - va
      const fa = /flash/i.test(a.id) ? 0 : 1
      const fb = /flash/i.test(b.id) ? 0 : 1
      if (fa !== fb) return fa - fb
      return a.id.localeCompare(b.id)
    })

    if (filtered.length === 0) {
      throw new Error("Nenhum modelo Gemini compatível com generateContent foi retornado para esta chave.")
    }
    return filtered
  }

  // OpenAI, Groq e OpenAI-Compatível (inclui Ollama /v1/models)
  const rootUrl = getProviderBaseUrl(provider, customBaseUrl)
  if (!rootUrl) {
    throw new Error("Informe a Base URL antes de carregar os modelos.")
  }
  if (!apiKey && provider !== "custom") {
    throw new Error(`Cole sua chave de API (${PROVIDERS[provider]?.label ?? provider}) antes de carregar os modelos.`)
  }

  const resp = await fetch(`${rootUrl}/models`, {
    method: "GET",
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
  })
  if (!resp.ok) {
    throw new Error(mapApiError(resp.status, await resp.text()))
  }
  const data = await resp.json()
  const rawList: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
  const excludedRe = /(?:embedding|embed|whisper|tts|dall-e|moderation|babbage|davinci|audio|realtime|transcribe|image|sora|guard|playai)/i

  const filtered: ModelOption[] = rawList
    .map((m) => String(m?.id || m?.name || "").trim())
    .filter((id) => id.length > 0 && !excludedRe.test(id))
    .map((id) => ({ id, label: id }))

  // Deduplica e ordena priorizando modelos de chat principais
  const seen = new Set<string>()
  const unique = filtered.filter((m) => {
    if (seen.has(m.id)) return false
    seen.add(m.id)
    return true
  })

  if (provider === "openai") {
    unique.sort((a, b) => {
      const chatA = /^(?:gpt-|o[1-9]|chatgpt-)/i.test(a.id) ? 0 : 1
      const chatB = /^(?:gpt-|o[1-9]|chatgpt-)/i.test(b.id) ? 0 : 1
      if (chatA !== chatB) return chatA - chatB
      return b.id.localeCompare(a.id)
    })
  } else {
    unique.sort((a, b) => a.id.localeCompare(b.id))
  }

  if (unique.length === 0) {
    throw new Error("Nenhum modelo de chat foi retornado pelo endpoint /models.")
  }
  return unique
}

const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000

function loadCachedModels(provider: string): ModelOption[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.modelsCache) || sessionStorage.getItem(STORAGE_KEYS.modelsCache)
    if (!raw) return null
    const all = JSON.parse(raw)
    const entry = all?.[provider]
    if (!entry) return null
    // Compatibilidade com formato antigo (array) e novo ({ updatedAt, models })
    if (Array.isArray(entry)) {
      return entry.length > 0 ? entry : null
    }
    if (Array.isArray(entry.models) && entry.models.length > 0) {
      if (typeof entry.updatedAt === "number" && Date.now() - entry.updatedAt > MODELS_CACHE_TTL_MS) {
        return null
      }
      return entry.models
    }
    return null
  } catch {
    return null
  }
}

function saveCachedModels(provider: string, models: ModelOption[]): void {
  const payloadEntry = { updatedAt: Date.now(), models }
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = store.getItem(STORAGE_KEYS.modelsCache)
      const all = raw ? JSON.parse(raw) : {}
      all[provider] = payloadEntry
      store.setItem(STORAGE_KEYS.modelsCache, JSON.stringify(all))
    } catch {
      // Ignora cota de storage
    }
  }
}

function clearCachedModels(provider?: string): void {
  for (const store of [sessionStorage, localStorage]) {
    try {
      if (!provider) {
        store.removeItem(STORAGE_KEYS.modelsCache)
        continue
      }
      const raw = store.getItem(STORAGE_KEYS.modelsCache)
      if (!raw) continue
      const all = JSON.parse(raw)
      delete all[provider]
      store.setItem(STORAGE_KEYS.modelsCache, JSON.stringify(all))
    } catch {
      // Ignora
    }
  }
}

async function loadAiIndex(baseDir: string, statusEl: HTMLElement | null): Promise<AiIndexPayload> {
  if (cachedIndex) return cachedIndex
  if (!indexLoadPromise) {
    if (statusEl) statusEl.textContent = "Carregando índice..."
    const url = resolveSiteUrl(baseDir, "static/ai-index.json")
    // Cache compartilhado com o Filtro do Acervo do cabeçalho (FEAT-013)
    indexLoadPromise = loadSharedAiIndex<AiIndexPayload>(url)
      .then((data) => {
        cachedIndex = data
        if (statusEl) statusEl.textContent = `${data.total} normas indexadas`
        return data
      })
      .catch((err) => {
        indexLoadPromise = null
        if (statusEl) statusEl.textContent = "Erro ao carregar índice"
        throw err
      })
  }
  return indexLoadPromise
}

const FIELD_KEYS = ["assunto", "titulo", "tema", "ementa", "area", "excerto"] as const
type SearchFieldKey = (typeof FIELD_KEYS)[number]

const LITERAL_WEIGHTS: Record<SearchFieldKey, number> = {
  assunto: 6.5,
  titulo: 6,
  tema: 6,
  ementa: 4.5,
  area: 3,
  excerto: 2,
}

const PHRASE_WEIGHTS: Record<SearchFieldKey, number> = {
  assunto: 9,
  titulo: 8.5,
  tema: 8.5,
  ementa: 8.5,
  area: 4,
  excerto: 5,
}

function scoreConceptOnDoc(concept: QueryConcept, doc: PreparedDoc): number {
  let conceptScore = 0
  let matchedLiteral = false
  let matchedExpanded = false

  for (const fieldKey of FIELD_KEYS) {
    const fieldPadded = doc.fields[fieldKey]
    let bestFieldScore = 0

    // 1. Match literal do conceito (preserva tokens originais)
    if (concept.originalTokens.length === 1) {
      if (matchTokenInPadded(fieldPadded, concept.originalTokens[0])) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, LITERAL_WEIGHTS[fieldKey])
      }
    } else if (concept.originalTokens.length > 1) {
      if (matchPhraseInPadded(fieldPadded, concept.literalPhrase)) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, PHRASE_WEIGHTS[fieldKey])
      } else if (concept.originalTokens.every((litTok) => matchTokenInPadded(fieldPadded, litTok))) {
        matchedLiteral = true
        bestFieldScore = Math.max(bestFieldScore, PHRASE_WEIGHTS[fieldKey] * 0.85)
      }
    }

    // 2. Match das frases expandidas (melhor match por campo, com decaimento de especificidade)
    for (const target of concept.targets) {
      const isDistinctExpansion = target.phrase !== concept.literalPhrase
      if (target.tokens.length === 1) {
        // Sinônimo de 1 palavra usa LITERAL_WEIGHTS (nunca supera o termo literal nem infla como frase multi-palavra)
        if (matchTokenInPadded(fieldPadded, target.tokens[0])) {
          if (isDistinctExpansion) matchedExpanded = true
          const sc = LITERAL_WEIGHTS[fieldKey] * 0.85 * target.weightMultiplier
          if (sc > bestFieldScore) bestFieldScore = sc
        }
      } else if (matchPhraseInPadded(fieldPadded, target.phrase)) {
        if (isDistinctExpansion) matchedExpanded = true
        const sc = PHRASE_WEIGHTS[fieldKey] * target.weightMultiplier
        if (sc > bestFieldScore) bestFieldScore = sc
      } else if (target.tokens.length >= 2) {
        // Fallback suave no mesmo campo (cobre plurais/preposições: "noticias de fato", "pecas de informacao")
        const allInField = target.tokens.every((pt) => matchTokenInPadded(fieldPadded, pt))
        if (allInField) {
          if (isDistinctExpansion) matchedExpanded = true
          const sc = PHRASE_WEIGHTS[fieldKey] * 0.65 * target.weightMultiplier
          if (sc > bestFieldScore) bestFieldScore = sc
        }
      }
    }

    conceptScore += bestFieldScore
  }

  // Bônus discreto de confirmação dupla quando a norma traz tanto a sigla/termo literal quanto a expansão
  if (matchedLiteral && matchedExpanded) {
    conceptScore += 2.0
  }

  // Fallback suave distribuído entre campos do mesmo documento quando nenhum campo isolado casou
  if (conceptScore === 0 && concept.targets.length > 0) {
    let bestCross = 0
    for (const target of concept.targets) {
      if (target.tokens.length >= 2 && target.tokens.every((pt) => matchTokenInPadded(doc.allPadded, pt))) {
        bestCross = Math.max(bestCross, 3.0 * target.weightMultiplier)
      }
    }
    conceptScore += bestCross
  }

  return conceptScore
}

function searchIndex(
  index: AiIndexPayload,
  query: string,
  includeRevoked: boolean,
  topK = 8,
  allowedSlugs: Set<string> | null = null,
): { primary: AiIndexItem[]; related: AiIndexItem[]; expansions: QueryExpansionInfo[] } {
  const prepared = getPreparedIndex(index)
  // FEAT-014: recorte do Filtro Global do Acervo (null = sem recorte)
  const inScope = (slug: string) => !allowedSlugs || allowedSlugs.has(normalizeSlug(slug))
  const qNorm = normalizeText(query)
  const { concepts, allOriginalTokens, expansions } = expandQuery(query, prepared)
  const qNumbers = extractQueryNumbers(query)
  const asksCnmp = /\bcnmp\b/.test(qNorm)
  const asksConjunta = /\bconjunta|\bcgmp\b/.test(qNorm)
  const asksGpgj = /\bgpgj\b/.test(qNorm)

  const scored: { item: AiIndexItem; score: number }[] = []

  for (const doc of prepared.docs) {
    const item = doc.item
    // O recorte vem ANTES de qualquer exceção (inclusive número exato citado na pergunta)
    if (!inScope(item.slug)) continue
    const isExactNum = Boolean(item.numero && qNumbers.has(item.numero))
    if (!includeRevoked && (item.status === "revogada" || item.status === "exaurida") && !isExactNum) {
      continue
    }

    let score = 0
    if (isExactNum) {
      score += 40
      if (asksCnmp && item.colecao === "cnmp") score += 25
      else if (asksConjunta && (item.colecao === "conjuntas" || (item.tipo_ato || "").toLowerCase().includes("conjunt"))) score += 25
      else if (asksGpgj && item.colecao === "gpgj") score += 25
    }

    if (concepts.length > 0) {
      let matchedConcepts = 0
      for (const concept of concepts) {
        const conceptScore = scoreConceptOnDoc(concept, doc)
        if (conceptScore > 0) {
          matchedConcepts++
          score += conceptScore
        }
      }
      if (matchedConcepts > 1) {
        score *= 1 + (matchedConcepts / concepts.length) * 0.75
      }
      // Bônus de fidelidade literal quando a consulta tem >= 2 termos originais e todos aparecem literalmente
      if (
        allOriginalTokens.length >= 2 &&
        allOriginalTokens.every((t) => matchTokenInPadded(doc.allPadded, t))
      ) {
        score += 6
      }
    }

    if (score > 0) {
      if (asksCnmp && item.colecao === "cnmp") score += 4
      if (asksConjunta && (item.colecao === "conjuntas" || (item.tipo_ato || "").toLowerCase().includes("conjunt"))) score += 4
      if (asksGpgj && item.colecao === "gpgj") score += 3
      if (item.status === "vigente" || item.status === "alterada") {
        score += 0.6
      }
      if (item.ano) {
        score += Math.max(0, (item.ano - 1975) / 500)
      }
      scored.push({ item, score })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  const primary = scored.slice(0, topK).map((s) => s.item)

  const seenSlugs = new Set(primary.map((i) => i.slug))
  const related: AiIndexItem[] = []
  // 1º laço: prioriza modificadoras e revogadoras posteriores (vigência) de todos os top resultados
  for (const item of primary) {
    for (const relRef of [...(item.alterada_por || []), ...(item.revogada_por || [])]) {
      const relItem = resolveRelatedItem(relRef, item.colecao, prepared.byId, prepared.gpgjByNum)
      if (relItem && inScope(relItem.slug) && !seenSlugs.has(relItem.slug)) {
        seenSlugs.add(relItem.slug)
        related.push(relItem)
      }
    }
  }
  // 2º laço: preenche vagas restantes com normas-mãe vigentes/alteradas referenciadas em `altera`
  for (const item of primary) {
    if (related.length >= 6) break
    for (const relRef of item.altera || []) {
      const relItem = resolveRelatedItem(relRef, item.colecao, prepared.byId, prepared.gpgjByNum)
      if (
        relItem &&
        inScope(relItem.slug) &&
        (relItem.status === "vigente" || relItem.status === "alterada") &&
        !seenSlugs.has(relItem.slug)
      ) {
        seenSlugs.add(relItem.slug)
        related.push(relItem)
        if (related.length >= 6) break
      }
    }
  }

  return { primary, related: related.slice(0, 6), expansions }
}

/** Texto integral da norma + links dela para artigos da referencia-base/ (apoio normativo sob demanda). */
async function fetchFullArticleText(
  baseDir: string,
  slug: string,
  maxChars = 4500,
  signal?: AbortSignal,
): Promise<{ text: string; citations: RefCitation[] }> {
  const candidates = [resolveSiteUrl(baseDir, `${slug}.html`), resolveSiteUrl(baseDir, slug)]
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { signal })
      if (!resp.ok) continue
      const html = await resp.text()
      const doc = new DOMParser().parseFromString(html, "text/html")
      const article = doc.querySelector("article")
      if (!article) continue
      const citations = extractRefCitations(article.innerHTML)
      const text = (article.textContent || "").replace(/\s+/g, " ").trim()
      if (text.length > maxChars) {
        return { text: text.slice(0, maxChars).trimEnd() + "… [texto truncado]", citations }
      }
      return { text, citations }
    } catch (err) {
      if (signal?.aborted) throw makeAbortError()
      continue
    }
  }
  return { text: "", citations: [] }
}

function getSavedApiKey(): string {
  return sessionStorage.getItem(STORAGE_KEYS.apiKey) || localStorage.getItem(STORAGE_KEYS.apiKey) || ""
}

function saveApiKey(key: string, remember: boolean): void {
  sessionStorage.setItem(STORAGE_KEYS.apiKey, key)
  if (remember) {
    localStorage.setItem(STORAGE_KEYS.remember, "1")
    localStorage.setItem(STORAGE_KEYS.apiKey, key)
  } else {
    localStorage.removeItem(STORAGE_KEYS.remember)
    localStorage.removeItem(STORAGE_KEYS.apiKey)
  }
}

function forgetApiKey(): void {
  sessionStorage.removeItem(STORAGE_KEYS.apiKey)
  localStorage.removeItem(STORAGE_KEYS.apiKey)
  localStorage.removeItem(STORAGE_KEYS.remember)
  clearCachedModels()
}

/**
 * Limpa as mensagens de uma conversa salva: remove "carregando" e lixo, garante messageId nas respostas
 * e marca pergunta sem resposta (navegação durante o envio) como interrompida, para permitir "Tentar de novo".
 */
function sanitizeMessages(raw: any[]): ChatMessage[] {
  if (!Array.isArray(raw)) return []
  const clean: ChatMessage[] = raw.filter(
    (m: any) =>
      m &&
      !m.loading &&
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" &&
      !m.content.includes("Pesquisando normas no acervo"),
  )
  for (const m of clean) {
    if (m.role === "assistant" && !m.messageId) m.messageId = newMessageId()
  }
  if (clean.length > 0 && clean[clean.length - 1].role === "user") {
    clean.push({ role: "assistant", content: ABORTED_TEXT, status: "aborted", messageId: newMessageId() })
  }
  return clean
}

function isNormativeSlug(rawSlug: string): boolean {
  const s = (rawSlug || "").replace(/^\/+|\/+$/g, "")
  if (
    !s ||
    s === "index" ||
    s === "indice" ||
    s === "404" ||
    s.startsWith("tags/") ||
    s.startsWith("areas/") ||
    s === "areas" ||
    s.endsWith("/index") ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    // Etapa 1 (FEAT-004): diplomas da Legislação Estruturante não entram no "Em tela" (texto longo, fora do ai-index)
    s.startsWith("referencia-base/") ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}$/.test(s)
  ) {
    return false
  }
  return true
}

function extractCurrentPageArticleText(maxChars = 14000): string {
  const article = document.querySelector("article")
  if (!article) return ""
  const text = (article.textContent || "").replace(/\s+/g, " ").trim()
  if (text.length > maxChars) {
    return text.slice(0, maxChars).trimEnd() + "… [texto truncado]"
  }
  return text
}

async function callLlmApi(params: {
  provider: string
  apiKey: string
  model: string
  baseUrl: string
  systemPrompt: string
  messages: { role: "user" | "assistant"; content: string }[]
  maxTokens?: number
  signal?: AbortSignal
}): Promise<string> {
  const { provider, apiKey, model, baseUrl, systemPrompt, messages, maxTokens = 1400, signal } = params

  if (provider === "gemini") {
    const modelId = normalizeGeminiModelId(model)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`
    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }))
    const resp = await fetch(url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens,
        },
      }),
    })
    if (!resp.ok) {
      throw new Error(mapApiError(resp.status, await resp.text()))
    }
    const data = await resp.json()
    const parts = data?.candidates?.[0]?.content?.parts
    const text = Array.isArray(parts) ? parts.map((p: any) => p.text || "").join("") : ""
    if (!text) throw new Error("A API do Gemini retornou uma resposta vazia.")
    return text
  }

  const rootUrl = getProviderBaseUrl(provider, baseUrl)
  if (!rootUrl) {
    throw new Error("Informe a Base URL do provedor OpenAI-Compatível.")
  }

  const resp = await fetch(`${rootUrl}/chat/completions`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: model.trim(),
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
    }),
  })
  if (!resp.ok) {
    throw new Error(mapApiError(resp.status, await resp.text()))
  }
  const data = await resp.json()
  const text = data?.choices?.[0]?.message?.content
  if (!text) throw new Error("A API retornou uma resposta vazia.")
  return String(text)
}

function looksLikePlausibleApiKey(provider: string, key: string): boolean {
  const k = key.trim()
  if (provider === "gemini") return k.startsWith("AIza") && k.length >= 30
  if (provider === "openai") return k.startsWith("sk-") && k.length >= 25
  if (provider === "groq") return k.startsWith("gsk_") && k.length >= 25
  return false
}

// ---- Resposta em andamento (escopo do módulo: sobrevive à navegação SPA) ----
// Só Parar, Excluir conversa (a que está respondendo) e Excluir todas abortam a resposta.
/** Conversa da resposta em andamento (uma por vez, presa à conversa de origem). */
let busyChatId: string | null = null
/** Turno em andamento (Parar = abort). */
let currentAbort: AbortController | null = null

/** Interface do chat montada na página atual (troca a cada `nav`). */
interface MountedChatUi {
  /** Grava a resposta na conversa certa (ainda com o turno marcado como em andamento). */
  deliverTurn(chatId: string, msg: ChatMessage): void
  /** Atualiza a tela depois que o turno saiu de "em andamento" (botão Enviar, botão flutuante). */
  afterTurn(): void
}
let mountedUi: MountedChatUi | null = null

function readPendingFab(): "ready" | "error" | null {
  try {
    const v = sessionStorage.getItem(STORAGE_KEYS.bgStatus)
    return v === "ready" || v === "error" ? v : null
  } catch {
    return null
  }
}

function writePendingFab(v: "ready" | "error" | null) {
  try {
    if (v) sessionStorage.setItem(STORAGE_KEYS.bgStatus, v)
    else sessionStorage.removeItem(STORAGE_KEYS.bgStatus)
  } catch {
    // storage bloqueado: o aviso vale só nesta página
  }
}

/**
 * Ao recarregar as conversas no meio de uma resposta, a pergunta sem resposta volta marcada como
 * "interrompida" (sanitizeMessages). Se ela é a da resposta em andamento, vira "carregando" de novo.
 */
function reviveBusyChat(store: { chats: StoredChat<ChatMessage>[] }): void {
  if (!busyChatId) return
  const chat = store.chats.find((c) => c.id === busyChatId)
  const msgs = chat?.messages
  if (!msgs || msgs.length < 2) return
  const last = msgs[msgs.length - 1]
  if (last.role === "assistant" && last.status === "aborted" && last.content === ABORTED_TEXT && msgs[msgs.length - 2].role === "user") {
    msgs[msgs.length - 1] = { role: "assistant", content: "", loading: true }
  }
}

/** Troca o "carregando" pela resposta; se a conversa foi editada no meio (sem pergunta pendente), descarta. */
function placeTurnResult(msgs: ChatMessage[], msg: ChatMessage): boolean {
  const last = msgs[msgs.length - 1]
  if (last?.role === "assistant" && last.loading) {
    msgs[msgs.length - 1] = msg
    return true
  }
  if (last?.role === "user") {
    msgs.push(msg)
    return true
  }
  return false
}

/** Nenhuma interface montada (entre duas páginas): grava direto no repositório do navegador. */
function deliverTurnWithoutUi(chatId: string, msg: ChatMessage): void {
  const store = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
  reviveBusyChat(store)
  const chat = findChat(store, chatId)
  if (chat && placeTurnResult(chat.messages, msg)) {
    touchChat(chat)
    saveStore(store, chatId)
  }
  if (msg.status === "done") writePendingFab("ready")
  else if (msg.status === "error") writePendingFab("error")
}

function initAiChat() {
  const root = document.getElementById("ai-chat-root")
  if (!root || root.dataset.aiBound === "1") return
  root.dataset.aiBound = "1"
  window.addCleanup(() => {
    delete root.dataset.aiBound
  })

  const baseDir = root.dataset.baseUrl || "."
  const currentSlug = (root.dataset.currentSlug || "").replace(/^\/+|\/+$/g, "")
  const currentTitle = (root.dataset.currentTitle || "").trim()
  const onNormativePage = isNormativeSlug(currentSlug)

  const fab = document.getElementById("ai-chat-fab") as HTMLButtonElement | null
  const backdrop = document.getElementById("ai-chat-backdrop") as HTMLElement | null
  const drawer = document.getElementById("ai-chat-drawer") as HTMLElement | null
  const closeBtn = document.getElementById("ai-chat-close") as HTMLButtonElement | null
  const toggleCfgBtn = document.getElementById("ai-chat-toggle-config") as HTMLButtonElement | null
  const newChatBtn = document.getElementById("ai-chat-new") as HTMLButtonElement | null
  const fullscreenBtn = document.getElementById("ai-chat-fullscreen") as HTMLButtonElement | null
  const convToggleBtn = document.getElementById("ai-chat-conv-toggle") as HTMLButtonElement | null
  const fsChip = document.getElementById("ai-fs-context-chip") as HTMLButtonElement | null
  const resizeHandle = document.getElementById("ai-resize-handle") as HTMLElement | null
  const convPanel = document.getElementById("ai-conv-panel") as HTMLElement | null
  const convList = document.getElementById("ai-conv-list") as HTMLElement | null
  const convFoot = document.getElementById("ai-conv-foot") as HTMLElement | null
  const convNewBtn = document.getElementById("ai-conv-new") as HTMLButtonElement | null
  const convScrim = document.getElementById("ai-conv-scrim") as HTMLElement | null
  const statusPill = document.getElementById("ai-chat-status-pill") as HTMLElement | null

  const settingsBackdrop = document.getElementById("ai-settings-modal") as HTMLElement | null
  const providerSel = document.getElementById("ai-provider") as HTMLSelectElement | null
  const baseUrlWrap = document.getElementById("ai-baseurl-wrap") as HTMLElement | null
  const baseUrlInput = document.getElementById("ai-base-url") as HTMLInputElement | null
  const modelSel = document.getElementById("ai-model-select") as HTMLSelectElement | null
  const loadModelsBtn = document.getElementById("ai-load-models-btn") as HTMLButtonElement | null
  const modelsHint = document.getElementById("ai-models-hint") as HTMLElement | null
  const modelCustomInput = document.getElementById("ai-model-custom") as HTMLInputElement | null
  const providerHelp = document.getElementById("ai-provider-help") as HTMLElement | null
  const apiKeyInput = document.getElementById("ai-api-key") as HTMLInputElement | null
  const keyVisBtn = document.getElementById("ai-key-visibility") as HTMLButtonElement | null
  const rememberChk = document.getElementById("ai-remember-key") as HTMLInputElement | null
  const testBtn = document.getElementById("ai-test-btn") as HTMLButtonElement | null
  const forgetBtn = document.getElementById("ai-forget-btn") as HTMLButtonElement | null
  const testResult = document.getElementById("ai-test-result") as HTMLElement | null

  const includeRevokedChk = document.getElementById("ai-include-revoked") as HTMLInputElement | null
  const currentCtxBar = document.getElementById("ai-current-context-bar") as HTMLElement | null
  const useCurrentPageChk = document.getElementById("ai-use-current-page") as HTMLInputElement | null
  const filterScopeRow = document.getElementById("ai-filter-scope") as HTMLElement | null
  const restrictFilterChk = document.getElementById("ai-restrict-filter") as HTMLInputElement | null
  const filterScopeChips = document.getElementById("ai-filter-scope-chips") as HTMLElement | null
  const currentOutBadge = document.getElementById("ai-current-out-of-filter") as HTMLElement | null
  const REVOKED_TITLE = includeRevokedChk?.closest("label")?.getAttribute("title") ?? ""
  /** Com filtro do acervo ativo e a opção marcada, a IA pesquisa só dentro do recorte. */
  const restrictToFilter = () => getAcervoFilter().isActive() && (restrictFilterChk ? restrictFilterChk.checked : true)
  /** Mostra/oculta a linha do recorte, os chips, o selo "fora do filtro" e trava o "Incluir revogadas". */
  const syncFilterScope = () => {
    const f = getAcervoFilter()
    const on = f.isActive()
    if (filterScopeRow) filterScopeRow.hidden = !on
    if (filterScopeChips) {
      filterScopeChips.replaceChildren(
        ...(on ? f.chips() : []).map((chip) => {
          const b = document.createElement("span")
          b.className = "ai-context-badge ai-filter-chip"
          b.textContent = chip.label
          return b
        }),
      )
    }
    const restricting = on && restrictToFilter()
    if (includeRevokedChk) {
      const controlled = restricting && f.hasStatusFilter()
      const label = includeRevokedChk.closest("label")
      includeRevokedChk.disabled = controlled
      includeRevokedChk.checked = controlled ? true : sessionStorage.getItem(STORAGE_KEYS.includeRevoked) === "1"
      label?.classList.toggle("is-disabled", controlled)
      if (controlled) label?.setAttribute("title", "Controlado pelo filtro do acervo")
      else if (REVOKED_TITLE) label?.setAttribute("title", REVOKED_TITLE)
      else label?.removeAttribute("title")
    }
    if (currentOutBadge) currentOutBadge.hidden = !(restricting && onNormativePage && f.matchesSlug(currentSlug) === false)
  }
  const currentPageTitleEl = document.getElementById("ai-current-page-title") as HTMLElement | null
  const indexStatusEl = document.getElementById("ai-index-status") as HTMLElement | null
  const messagesEl = document.getElementById("ai-chat-messages") as HTMLElement | null
  const form = document.getElementById("ai-chat-form") as HTMLFormElement | null
  const composerBox = document.getElementById("ai-composer-box") as HTMLElement | null
  const expandInputBtn = document.getElementById("ai-expand-input") as HTMLButtonElement | null
  const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement | null
  const sendBtn = document.getElementById("ai-chat-send") as HTMLButtonElement | null
  const stopBtn = document.getElementById("ai-chat-stop") as HTMLButtonElement | null

  if (!fab || !drawer || !providerSel || !modelSel || !modelCustomInput || !apiKeyInput || !messagesEl || !form || !input || !sendBtn) {
    return
  }

  const on = <K extends keyof HTMLElementEventMap>(
    el: EventTarget | null,
    evt: K | string,
    fn: EventListenerOrEventListenerObject,
  ) => {
    if (!el) return
    el.addEventListener(evt, fn)
    window.addCleanup(() => el.removeEventListener(evt, fn))
  }

  // Conversas salvas neste navegador; `history` é sempre o array de mensagens da conversa ativa
  const store = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
  reviveBusyChat(store) // resposta iniciada em outra página ainda em andamento: mostra "carregando"
  let history: ChatMessage[] = getActiveChat(store).messages
  let keyDebounceTimer: number | null = null
  /** Esta instância foi desmontada por navegação SPA: não redesenha mais nada (a resposta segue no módulo). */
  let disposed = false
  /** Interface desta página (registrada em `mountedUi` no fim da montagem). */
  let uiRef: MountedChatUi | null = null
  let editingIndex: number | null = null
  let feedbackFormIndex: number | null = null
  window.addCleanup(() => {
    disposed = true
    // Não aborta a resposta em andamento: ela termina e é entregue à página que estiver montada
    if (mountedUi && mountedUi === uiRef) mountedUi = null
    if (keyDebounceTimer !== null) {
      window.clearTimeout(keyDebounceTimer)
      keyDebounceTimer = null
    }
  })

  const settings = settingsBackdrop ? createSettingsModal(settingsBackdrop, on) : null
  function openSettings(trigger?: HTMLElement | null) {
    settings?.open(trigger ?? null)
  }

  // ---------- Conversas ----------
  const activeChat = () => getActiveChat(store)

  /** Grava o repositório; apaga o feedback local das conversas descartadas pelo limite ou pela cota. */
  function persist(chat?: StoredChat<ChatMessage>, touch = false) {
    if (chat && touch) touchChat(chat)
    const dropped = saveStore(store, busyChatId ?? undefined)
    if (dropped.length > 0) removeFeedbackFor(messageIdsOf(dropped))
  }

  /** Troca o array de mensagens da conversa ativa (Editar / Tentar de novo cortam o histórico). */
  function setHistory(next: ChatMessage[]) {
    history = next
    activeChat().messages = next
  }

  function resetTransientUi() {
    editingIndex = null
    feedbackFormIndex = null
  }

  function renderAll() {
    renderMessages()
    convUi?.render()
    updateComposerState()
  }

  function activateChat(id: string) {
    if (!findChat(store, id)) return
    store.activeChatId = id
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
    autoResizeInput()
  }

  function startNewChat() {
    createChat(store) // se a ativa ainda está vazia, reaproveita (não cria outra vazia)
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
    closeConvOverlay()
    input!.focus()
  }

  function removeChat(id: string) {
    if (busyChatId === id) currentAbort?.abort() // a resposta em andamento era desta conversa
    const removed = deleteChat(store, id)
    if (removed) removeFeedbackFor(messageIdsOf([removed])) // LGPD: o feedback local sai junto
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
  }

  function removeAllChats() {
    currentAbort?.abort()
    deleteAllChats(store)
    clearFeedbackLog() // LGPD: perguntas/comentários do feedback local saem junto com as conversas
    history = activeChat().messages
    resetTransientUi()
    persist()
    renderAll()
  }

  /** Outra aba gravou as conversas enquanto esta respondia (juntar antes de gravar). */
  let otherTabChanged = false

  /**
   * Recarrega as conversas gravadas por outra aba. `keep` (a conversa que esta aba acabou de responder)
   * prevalece sobre a cópia gravada. A edição/formulário só fecha se a conversa ativa mudou de fato.
   */
  function reloadFromStorage(keep?: StoredChat<ChatMessage>) {
    const before = activeChat()
    const beforeLen = before.messages.length
    const fresh = loadStore<ChatMessage>(sanitizeMessages, STORAGE_KEYS.history)
    reviveBusyChat(fresh)
    if (keep) {
      const pos = fresh.chats.findIndex((c) => c.id === keep.id)
      if (pos >= 0) fresh.chats[pos] = keep // excluída na outra aba: respeita a exclusão
    }
    store.chats = fresh.chats
    if (!findChat(store, store.activeChatId)) store.activeChatId = fresh.activeChatId
    history = activeChat().messages
    if (activeChat().id !== before.id || history.length !== beforeLen) resetTransientUi()
  }

  // ---------- Modo tela cheia e lista de conversas ----------
  const FULLSCREEN_KEY = "mprj_ai_fullscreen_v1"
  const CONV_COLLAPSED_KEY = "mprj_ai_conv_collapsed"
  const htmlEl = document.documentElement
  const isFullscreen = () => htmlEl.classList.contains("ai-chat-fullscreen")
  /** Na tela cheia larga a lista é coluna fixa (recolhível); no painel lateral e em telas estreitas, gaveta. */
  const convIsColumn = () => isFullscreen() && window.innerWidth >= 900
  let convOverlayOpen = false

  function convVisible(): boolean {
    return convIsColumn() ? !drawer!.classList.contains("is-conv-collapsed") : convOverlayOpen
  }

  function syncConvToggle() {
    const visible = convVisible()
    convToggleBtn?.setAttribute("aria-expanded", String(visible))
    const label = visible ? "Ocultar conversas" : "Mostrar conversas"
    convToggleBtn?.setAttribute("aria-label", label)
    if (convToggleBtn) convToggleBtn.title = label
  }

  function setConvVisible(open: boolean) {
    if (convIsColumn()) {
      drawer!.classList.toggle("is-conv-collapsed", !open)
      try {
        localStorage.setItem(CONV_COLLAPSED_KEY, open ? "0" : "1")
      } catch {
        // ignora
      }
    } else {
      convOverlayOpen = open
      drawer!.classList.toggle("is-conv-open", open)
    }
    if (!open && convUi?.cancelTransient()) convUi.render()
    syncConvToggle()
    if (open && !convIsColumn() && !convIsDocked()) {
      convList?.querySelector<HTMLButtonElement>('.ai-conv-item.is-active .ai-conv-open, .ai-conv-open')?.focus()
    }
  }

  /** Painel largo (≥ 620px, via @container): a lista fica acoplada ao lado do chat, sem película. */
  const convIsDocked = () => convOverlayOpen && !!convPanel && getComputedStyle(convPanel).position !== "absolute"

  /** Fecha a gaveta sobreposta (a lista acoplada ao lado do chat continua aberta). */
  function closeConvOverlay() {
    if (convOverlayOpen && !convIsDocked()) setConvVisible(false)
  }

  function setFullscreen(enabled: boolean) {
    htmlEl.classList.toggle("ai-chat-fullscreen", enabled)
    requestAnimationFrame(() => autoResizeInput()) // largura da caixa muda com a tela cheia
    try {
      sessionStorage.setItem(FULLSCREEN_KEY, enabled ? "1" : "0")
    } catch {
      // ignora
    }
    convOverlayOpen = false
    drawer!.classList.remove("is-conv-open")
    drawer!.setAttribute("aria-modal", String(enabled))
    if (fullscreenBtn) {
      const label = enabled ? "Voltar para o painel lateral" : "Expandir para tela cheia"
      fullscreenBtn.innerHTML = aiIcon(enabled ? "minimize" : "maximize", 16) // SVG estático
      fullscreenBtn.title = label
      fullscreenBtn.setAttribute("aria-label", label)
      fullscreenBtn.setAttribute("aria-pressed", String(enabled))
    }
    if (fsChip) fsChip.hidden = !enabled
    syncConvToggle()
    // Ao voltar ao painel, as colunas da wiki se ajustam na hora à largura restaurada
    syncCompactClasses()
  }

  const convUi = convList
    ? createConversationList(convList, convFoot, on, {
        list: () => sortedChats(store),
        activeId: () => store.activeChatId,
        busyId: () => busyChatId,
        onOpen(id) {
          if (id !== store.activeChatId) activateChat(id)
          closeConvOverlay()
          input!.focus()
        },
        onRename(id, title) {
          renameChat(store, id, title)
          persist()
        },
        onDelete: (id) => removeChat(id),
        onDeleteAll: () => removeAllChats(),
      })
    : null

  function getActiveModel(): string {
    if (modelSel!.value === "__custom__" || modelSel!.hidden) {
      return modelCustomInput!.value.trim()
    }
    return modelSel!.value
  }

  function setModelsHint(text: string, state: "default" | "synced" | "error" = "default") {
    if (!modelsHint) return
    modelsHint.textContent = text
    modelsHint.classList.remove("is-synced", "is-error")
    if (state === "synced") modelsHint.classList.add("is-synced")
    if (state === "error") modelsHint.classList.add("is-error")
  }

  function updateStatusBadge() {
    const hasKey = apiKeyInput!.value.trim().length > 0 || providerSel!.value === "custom"
    const model = getActiveModel()
    if (statusPill) {
      if (hasKey && model) {
        statusPill.textContent = `${PROVIDERS[providerSel!.value]?.label ?? "API"} · ${model}`
        statusPill.classList.add("is-ready")
      } else {
        statusPill.textContent = "Configure sua chave"
        statusPill.classList.remove("is-ready")
      }
    }
  }

  function populateModelSelect(
    providerKey: string,
    models: ModelOption[],
    options: { preferredId?: string; isSynced?: boolean } = {},
  ) {
    const { preferredId, isSynced = false } = options
    modelSel!.innerHTML = ""

    if (models.length === 0 && providerKey === "custom") {
      modelSel!.hidden = true
      modelCustomInput!.hidden = false
      setModelsHint(
        'Informe a Base URL e clique em "Carregar modelos da chave" ou digite o modelo manualmente.',
        "default",
      )
      updateStatusBadge()
      return
    }

    modelSel!.hidden = false
    if (models.length === 0) {
      const placeholder = document.createElement("option")
      placeholder.value = ""
      placeholder.textContent = "— Cole sua chave e clique em Carregar modelos —"
      modelSel!.appendChild(placeholder)
    }
    for (const m of models) {
      const opt = document.createElement("option")
      opt.value = m.id
      opt.textContent = m.label
      modelSel!.appendChild(opt)
    }

    const customOpt = document.createElement("option")
    customOpt.value = "__custom__"
    customOpt.textContent = "Outro modelo (digitar manualmente)"
    modelSel!.appendChild(customOpt)

    if (preferredId && Array.from(modelSel!.options).some((o) => o.value === preferredId)) {
      modelSel!.value = preferredId
    } else if (models.length > 0) {
      modelSel!.value = pickBestDefaultModel(providerKey, models)
    } else {
      modelSel!.value = ""
    }

    localStorage.setItem(STORAGE_KEYS.modelSelect, modelSel!.value)
    modelCustomInput!.hidden = modelSel!.value !== "__custom__"

    if (isSynced) {
      setModelsHint(
        `✓ ${models.length} modelos carregados diretamente da sua conta (${PROVIDERS[providerKey]?.label ?? providerKey}).`,
        "synced",
      )
    } else {
      setModelsHint(
        'Cole sua chave e clique em "Carregar modelos da chave" para listar os modelos disponíveis na sua conta.',
        "default",
      )
    }
    updateStatusBadge()
  }

  function renderProviderOptions(providerKey: string, preserveSaved = false) {
    const preset = PROVIDERS[providerKey] || PROVIDERS.gemini
    if (baseUrlWrap) baseUrlWrap.hidden = providerKey !== "custom"

    if (providerHelp) {
      const stepsHtml = (preset.steps || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("")
      const linkHtml = preset.keyUrl
        ? `<a href="${escapeHtml(preset.keyUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(preset.keyLinkText || "Gerar chave de API")} ↗</a>`
        : `<strong>Configuração avançada (OpenAI-Compatível)</strong>`
      providerHelp.innerHTML = `${linkHtml}<details><summary>Passo a passo rápido (3 passos)</summary><ol>${stepsHtml}</ol></details>`
    }

    const cached = loadCachedModels(providerKey)
    const savedModel = preserveSaved ? localStorage.getItem(STORAGE_KEYS.modelSelect) || "" : ""

    if (cached && cached.length > 0) {
      populateModelSelect(providerKey, cached, { preferredId: savedModel || undefined, isSynced: true })
    } else {
      populateModelSelect(providerKey, preset.models, { preferredId: savedModel || undefined, isSynced: false })
    }
  }

  async function syncModelsForCurrentProvider(silentIfMissingKey = false): Promise<ModelOption[] | null> {
    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if (silentIfMissingKey) {
      if (provider !== "custom" && !apiKey) return null
      if (provider === "custom" && !baseUrl) return null
    }

    if (loadModelsBtn) {
      loadModelsBtn.disabled = true
      loadModelsBtn.textContent = "Carregando..."
    }
    setModelsHint("Consultando modelos disponíveis na API...", "default")

    try {
      const fetched = await fetchModelsFromApi(provider, apiKey, baseUrl)
      saveCachedModels(provider, fetched)
      const currentChoice = modelSel!.value
      const keepCurrent =
        currentChoice !== "__custom__" && fetched.some((m) => m.id === currentChoice)
          ? currentChoice
          : pickBestDefaultModel(provider, fetched)
      populateModelSelect(provider, fetched, { preferredId: keepCurrent, isSynced: true })
      return fetched
    } catch (err: any) {
      setModelsHint(`Não foi possível listar modelos: ${err?.message || "erro de rede/CORS"}`, "error")
      return null
    } finally {
      if (loadModelsBtn) {
        loadModelsBtn.disabled = false
        loadModelsBtn.textContent = "Carregar modelos da chave"
      }
    }
  }

  function newMsgRow(role: ChatMessage["role"]): HTMLDivElement {
    const row = document.createElement("div")
    row.className = `ai-msg-row ai-msg-row-${role}`
    return row
  }

  function renderSources(msg: ChatMessage, bubble: HTMLElement) {
    if (!msg.sources || msg.sources.length === 0) return
    const srcBox = document.createElement("div")
    srcBox.className = "ai-msg-sources"
    let expHtml = ""
    if (msg.expansions && msg.expansions.length > 0) {
      const expLine = msg.expansions
        .map((e) => `${escapeHtml(e.trigger)} → ${escapeHtml(e.targets.join(", "))}`)
        .join(" · ")
      expHtml = `<div class="ai-msg-expansions"><span class="ai-expansions-label">Termos expandidos:</span> ${expLine}</div>`
    }
    const links = msg.sources
      .map((s) => {
        const href = resolveSiteUrl(baseDir, `${s.slug}.html`)
        const badge = getShortCollectionBadge(s)
        return `<span class="ai-source-badge">${escapeHtml(badge)}</span> <a href="${escapeHtml(href)}" class="internal" data-slug="${escapeHtml(s.slug)}">${escapeHtml(s.titulo)}</a> (${escapeHtml(s.status)})`
      })
      .join(" · ")
    srcBox.innerHTML = `${expHtml}<strong>Normas consultadas:</strong>${links}`
    bubble.appendChild(srcBox)
  }

  function renderMessages() {
    if (disposed) return
    messagesEl!.innerHTML = ""
    if (history.length === 0) {
      const welcome = document.createElement("div")
      welcome.className = "ai-msg ai-msg-system"
      welcome.innerHTML =
        "<p><strong>Olá!</strong> Faça uma pergunta em português sobre as Resoluções GPGJ, Resoluções Conjuntas do MPRJ e Atos do CNMP.</p>" +
        "<p>O assistente pesquisa localmente nos 3 acervos (priorizando normas vigentes e alteradas), verifica alterações/revogações posteriores e responde usando a chave de API configurada por você.</p>"
      messagesEl!.appendChild(welcome)
      return
    }

    const busy = currentAbort !== null
    history.forEach((msg, i) => {
      const row = newMsgRow(msg.role)

      if (msg.role === "user" && editingIndex === i) {
        row.classList.add("is-editing")
        row.appendChild(buildEditBox(msg.content, i))
        messagesEl!.appendChild(row)
        return
      }

      const bubble = document.createElement("div")
      bubble.className = `ai-msg ai-msg-${msg.role}`
      if (msg.status === "error") bubble.classList.add("is-error")
      if (msg.status === "aborted") bubble.classList.add("is-aborted")
      if (msg.loading) {
        bubble.innerHTML =
          '<span class="ai-loading-indicator">' +
          '<span class="ai-spinner" aria-hidden="true"></span>' +
          "<span>Pesquisando normas e consultando a IA</span>" +
          '<span class="ai-loading-dots" aria-hidden="true"><span></span><span></span><span></span></span>' +
          "</span>"
      } else {
        bubble.innerHTML = formatSafeMarkdown(msg.content, baseDir)
      }
      renderSources(msg, bubble)
      row.appendChild(bubble)

      if (msg.role === "user") {
        row.appendChild(buildUserActions(i, busy))
      } else if (msg.role === "assistant") {
        const canRetry = i > 0 && history[i - 1].role === "user"
        const formOpen = feedbackFormIndex === i
        const bar = buildAssistantActions(msg, i, busy, canRetry, formOpen)
        if (bar) row.appendChild(bar)
        if (formOpen) {
          row.appendChild(buildFeedbackForm(i))
        }
      }
      messagesEl!.appendChild(row)
    })

    if (editingIndex !== null) {
      const ta = messagesEl!.querySelector<HTMLTextAreaElement>(".ai-edit-textarea")
      if (ta) {
        ta.focus()
        ta.setSelectionRange(ta.value.length, ta.value.length)
      }
      return
    }
    if (feedbackFormIndex !== null) {
      messagesEl!.querySelector<HTMLElement>(".ai-feedback-form")?.scrollIntoView({ block: "nearest" })
      return
    }
    messagesEl!.scrollTop = messagesEl!.scrollHeight
  }

  // ---- Caixa de pergunta: cresce sozinha até ~6 linhas; "Expandir" só aparece quando o texto passa disso ----
  const COMPOSER_MAX_PX = 150
  const chatMain = drawer.querySelector<HTMLElement>(".ai-chat-main")
  const isComposerExpanded = () => Boolean(composerBox?.classList.contains("is-expanded"))

  function autoResizeInput() {
    if (!input) return
    if (isComposerExpanded()) {
      input.style.height = "" // no modo expandido a altura vem do CSS (~70% da área do chat)
      if (expandInputBtn) expandInputBtn.hidden = false
      return
    }
    input.style.height = "auto"
    const contentPx = input.scrollHeight
    input.style.height = `${Math.min(contentPx, COMPOSER_MAX_PX)}px`
    if (expandInputBtn) expandInputBtn.hidden = contentPx < COMPOSER_MAX_PX
  }

  function setComposerExpanded(expanded: boolean) {
    composerBox?.classList.toggle("is-expanded", expanded)
    chatMain?.classList.toggle("is-composer-expanded", expanded)
    if (expandInputBtn) {
      const label = expanded ? "Recolher caixa de texto" : "Expandir caixa de texto"
      expandInputBtn.setAttribute("aria-pressed", String(expanded))
      expandInputBtn.title = label
      expandInputBtn.setAttribute("aria-label", label)
      expandInputBtn.innerHTML = aiIcon(expanded ? "minimize" : "maximize", 15) // SVG estático
    }
    autoResizeInput()
  }

  /**
   * Durante o envio, "Enviar" dá lugar a "Parar" na conversa que está respondendo.
   * Nas outras conversas, Enviar fica desabilitado (uma resposta por vez) e o title explica o porquê.
   */
  function updateComposerState() {
    const busyHere = busyChatId !== null && busyChatId === store.activeChatId
    const busyElsewhere = busyChatId !== null && !busyHere
    sendBtn!.hidden = busyHere
    sendBtn!.disabled = busyChatId !== null
    if (busyElsewhere) {
      const other = findChat(store, busyChatId!)
      sendBtn!.title = `Aguarde a resposta na conversa “${other?.title ?? ""}” (ou clique em Parar lá)`
    } else {
      sendBtn!.removeAttribute("title")
    }
    if (stopBtn) {
      stopBtn.hidden = !busyHere
      stopBtn.classList.toggle("is-loading", busyHere)
    }
    form!.setAttribute("aria-busy", String(busyHere))
  }

  // ---- Indicador no botão flutuante (resposta em andamento / pronta / com erro com o painel fechado) ----
  type FabStatus = "idle" | "loading" | "ready" | "error"
  const fabIdleLabel = fab.getAttribute("aria-label") || "Abrir Assistente IA"
  const fabIdleTitle = fab.getAttribute("title") || ""
  const FAB_LABELS: Record<Exclude<FabStatus, "idle">, string> = {
    loading: "Assistente IA está respondendo...",
    ready: "Resposta pronta — clique para abrir o Assistente IA",
    error: "Erro ao responder — clique para tentar novamente",
  }
  /** Recalcula o estado do botão: gerando > aviso pendente > normal. Com o painel aberto, sempre normal. */
  function syncFabStatus() {
    const closed = drawer!.hidden
    const status: FabStatus = !closed ? "idle" : busyChatId !== null ? "loading" : readPendingFab() ?? "idle"
    fab!.dataset.bgStatus = status
    const label = status === "idle" ? fabIdleLabel : FAB_LABELS[status]
    fab!.setAttribute("aria-label", label)
    fab!.title = status === "idle" ? fabIdleTitle : label
  }

  function setDrawerOpen(open: boolean) {
    drawer!.hidden = !open
    if (backdrop) backdrop.hidden = !open
    document.documentElement.classList.toggle("ai-chat-open", open)
    fab!.setAttribute("aria-expanded", String(open))
    sessionStorage.setItem(STORAGE_KEYS.isOpen, open ? "1" : "0")
    if (open) writePendingFab(null) // abriu o painel: o aviso foi visto
    syncFabStatus()
    if (!open) {
      if (isFullscreen()) setFullscreen(false)
      if (convOverlayOpen) setConvVisible(false)
    }
    syncCompactClasses()
    if (open) {
      // Com o painel escondido a rolagem não tem efeito: ao mostrar, vai para a última mensagem
      if (editingIndex === null && feedbackFormIndex === null) {
        messagesEl!.scrollTop = messagesEl!.scrollHeight
        // de novo no próximo quadro: barras do painel (ex.: "Em tela") ainda podem mudar a altura
        requestAnimationFrame(() => {
          if (!disposed) messagesEl!.scrollTop = messagesEl!.scrollHeight
        })
      }
      void loadAiIndex(baseDir, indexStatusEl).catch(() => {})
      if (cachedIndex && indexStatusEl) {
        indexStatusEl.textContent = `${cachedIndex.total} normas indexadas`
      }
      // Se já existe chave salva mas os modelos ainda não estão no cache, sincroniza automaticamente
      if (!loadCachedModels(providerSel!.value) && getSavedApiKey()) {
        void syncModelsForCurrentProvider(true)
      }
    }
  }

  // Reidrata preferências salvas
  const savedProvider = localStorage.getItem(STORAGE_KEYS.provider) || "gemini"
  providerSel.value = PROVIDERS[savedProvider] ? savedProvider : "gemini"
  if (baseUrlInput) baseUrlInput.value = localStorage.getItem(STORAGE_KEYS.baseUrl) || ""
  modelCustomInput.value = localStorage.getItem(STORAGE_KEYS.modelCustom) || ""
  apiKeyInput.value = getSavedApiKey()
  if (rememberChk) rememberChk.checked = localStorage.getItem(STORAGE_KEYS.remember) === "1"
  if (includeRevokedChk) {
    includeRevokedChk.checked = sessionStorage.getItem(STORAGE_KEYS.includeRevoked) === "1"
  }
  if (currentCtxBar) {
    currentCtxBar.hidden = !onNormativePage
  }
  if (currentPageTitleEl && onNormativePage) {
    currentPageTitleEl.textContent = currentTitle || currentSlug
  }
  if (useCurrentPageChk) {
    const savedUse = sessionStorage.getItem(STORAGE_KEYS.useCurrentPage)
    useCurrentPageChk.checked = savedUse === null ? true : savedUse === "1"
  }
  if (restrictFilterChk) {
    const savedRestrict = sessionStorage.getItem(STORAGE_KEYS.restrictFilter)
    restrictFilterChk.checked = savedRestrict === null ? true : savedRestrict === "1"
  }
  syncFilterScope()

  renderProviderOptions(providerSel.value, true)
  try {
    drawer.classList.toggle("is-conv-collapsed", localStorage.getItem(CONV_COLLAPSED_KEY) === "1")
  } catch {
    // ignora
  }
  renderAll()
  autoResizeInput()

  // A classe do <html> sobrevive à navegação SPA; aqui só alinhamos o painel recém-desenhado a ela
  setDrawerOpen(sessionStorage.getItem(STORAGE_KEYS.isOpen) === "1")
  setFullscreen(!drawer.hidden && sessionStorage.getItem(FULLSCREEN_KEY) === "1")
  bindResizeHandle(resizeHandle, on)
  refreshPanelLayout()

  // Eventos de UI (registrados via window.addCleanup)
  on(fab, "click", () => setDrawerOpen(drawer.hidden))
  on(closeBtn, "click", () => setDrawerOpen(false))
  on(backdrop, "click", () => setDrawerOpen(false))
  // Esc em camadas: modal ⚙ (trata antes, na captura) → edição/formulário 👎/renomear (param a propagação)
  // → confirmação na lista → gaveta de conversas → tela cheia → fechar o painel
  on(document, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key !== "Escape" || drawer.hidden || settings?.isOpen()) return
    // Esc digitado em outro componente da página (ex.: busca Ctrl+K) é dele, não do painel
    const t = ke.target
    if (t instanceof Element && !drawer.contains(t) && t !== document.body && t !== document.documentElement) return
    // Caixa de pergunta expandida com foco: Esc só recolhe a caixa
    if (t === input && isComposerExpanded()) {
      setComposerExpanded(false)
      return
    }
    if (convUi?.cancelTransient()) {
      convUi.render()
      return
    }
    if (convOverlayOpen) {
      setConvVisible(false)
      convToggleBtn?.focus()
      return
    }
    if (isFullscreen()) {
      setFullscreen(false)
      fullscreenBtn?.focus()
      return
    }
    setDrawerOpen(false)
  })
  // Tela cheia é modal: Tab circula só dentro do painel (a página por trás fica escondida)
  on(window, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key !== "Tab" || !isFullscreen() || drawer.hidden || settings?.isOpen()) return
    const items = Array.from(
      drawer.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null)
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (ke.shiftKey && (active === first || !drawer.contains(active))) {
      ke.preventDefault()
      last.focus()
    } else if (!ke.shiftKey && (active === last || !drawer.contains(active))) {
      ke.preventDefault()
      first.focus()
    }
  })
  on(convToggleBtn, "click", () => setConvVisible(!convVisible()))
  on(convScrim, "click", () => setConvVisible(false))
  on(newChatBtn, "click", () => startNewChat())
  on(convNewBtn, "click", () => startNewChat())
  on(fullscreenBtn, "click", () => setFullscreen(!isFullscreen()))
  on(fsChip, "click", () => setFullscreen(false))
  // Link de norma dentro de uma resposta, na tela cheia: volta ao painel antes da navegação SPA seguir
  on(messagesEl, "click", (e: Event) => {
    if (!isFullscreen()) return
    const link = (e.target as HTMLElement | null)?.closest("a.internal")
    if (link) setFullscreen(false)
  })
  on(window, "resize", () => {
    syncConvToggle()
    autoResizeInput()
  })
  // Outra aba mexeu nas conversas: recarrega (se esta aba não estiver respondendo)
  on(window, "storage", (e: Event) => {
    const se = e as StorageEvent
    if (se.key !== CHATS_KEY) return
    // Respondendo: não troca o repositório no meio; junta tudo ao terminar (finally do runTurn)
    if (currentAbort) {
      otherTabChanged = true
      return
    }
    reloadFromStorage()
    renderAll()
  })
  on(toggleCfgBtn, "click", () => openSettings(toggleCfgBtn))
  on(statusPill, "click", () => openSettings(statusPill))
  // Botão de Configurações do cabeçalho global (FEAT-013): mesma modal, foco volta a quem abriu
  on(document as unknown as EventTarget, "mprj:open-settings", (e: Event) => {
    const trigger = (e as CustomEvent<{ trigger?: HTMLElement | null }>).detail?.trigger ?? null
    openSettings(trigger)
  })
  on(stopBtn, "click", () => {
    currentAbort?.abort()
  })

  on(providerSel, "change", () => {
    localStorage.setItem(STORAGE_KEYS.provider, providerSel.value)
    renderProviderOptions(providerSel.value, false)
    if (looksLikePlausibleApiKey(providerSel.value, apiKeyInput.value)) {
      void syncModelsForCurrentProvider(true)
    }
  })

  on(modelSel, "change", () => {
    localStorage.setItem(STORAGE_KEYS.modelSelect, modelSel.value)
    modelCustomInput.hidden = modelSel.value !== "__custom__"
    updateStatusBadge()
  })

  on(modelCustomInput, "input", () => {
    localStorage.setItem(STORAGE_KEYS.modelCustom, modelCustomInput.value.trim())
    updateStatusBadge()
  })

  on(baseUrlInput, "input", () => {
    if (baseUrlInput) localStorage.setItem(STORAGE_KEYS.baseUrl, baseUrlInput.value.trim())
  })

  on(loadModelsBtn, "click", () => {
    void syncModelsForCurrentProvider(false)
  })

  on(apiKeyInput, "input", () => {
    const val = apiKeyInput.value.trim()
    saveApiKey(val, Boolean(rememberChk?.checked))
    updateStatusBadge()

    if (keyDebounceTimer !== null) window.clearTimeout(keyDebounceTimer)
    if (looksLikePlausibleApiKey(providerSel.value, val)) {
      keyDebounceTimer = window.setTimeout(() => {
        void syncModelsForCurrentProvider(true)
      }, 650)
    }
  })

  on(rememberChk, "change", () => {
    saveApiKey(apiKeyInput.value.trim(), Boolean(rememberChk?.checked))
  })

  on(includeRevokedChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.includeRevoked, includeRevokedChk?.checked ? "1" : "0")
  })

  on(useCurrentPageChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.useCurrentPage, useCurrentPageChk?.checked ? "1" : "0")
  })

  on(restrictFilterChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.restrictFilter, restrictFilterChk?.checked ? "1" : "0")
    syncFilterScope()
  })

  const onAcervoFilterChange = () => syncFilterScope()
  document.addEventListener(FILTER_CHANGE_EVENT, onAcervoFilterChange)
  window.addCleanup(() => document.removeEventListener(FILTER_CHANGE_EVENT, onAcervoFilterChange))

  on(input, "input", () => {
    autoResizeInput()
  })

  on(expandInputBtn, "click", () => {
    setComposerExpanded(!isComposerExpanded())
    input.focus()
  })
  // A largura da caixa muda com o painel (arraste, tela cheia, janela): recalcula linhas e o botão Expandir
  if (composerBox && "ResizeObserver" in window) {
    let lastWidth = 0
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0)
      if (w === lastWidth) return
      lastWidth = w
      autoResizeInput()
    })
    ro.observe(composerBox)
    window.addCleanup(() => ro.disconnect())
  }

  on(keyVisBtn, "click", () => {
    const isNowMasked = apiKeyInput.classList.toggle("ai-key-masked")
    if (keyVisBtn) {
      keyVisBtn.textContent = isNowMasked ? "Mostrar" : "Ocultar"
      keyVisBtn.setAttribute("aria-pressed", String(!isNowMasked))
    }
  })

  on(forgetBtn, "click", () => {
    forgetApiKey()
    clearFeedbackLog()
    apiKeyInput.value = ""
    if (rememberChk) rememberChk.checked = false
    renderProviderOptions(providerSel.value, false)
    if (testResult) {
      testResult.hidden = false
      testResult.className = "ai-test-result ok"
      testResult.textContent = "Chave removida da memória deste navegador."
    }
    updateStatusBadge()
  })

  on(testBtn, "click", async () => {
    const provider = providerSel.value
    const apiKey = apiKeyInput.value.trim()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if (!apiKey && provider !== "custom") {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Cole sua chave de API antes de testar."
      }
      return
    }

    if (testBtn) testBtn.disabled = true
    if (testResult) {
      testResult.hidden = false
      testResult.className = "ai-test-result"
      testResult.textContent = "Sincronizando modelos da chave e testando conexão..."
    }

    try {
      // Sincroniza modelos automaticamente se ainda não foram carregados da conta
      if (!loadCachedModels(provider)) {
        await syncModelsForCurrentProvider(true)
      }

      const model = getActiveModel()
      if (!model) {
        throw new Error("Selecione ou digite um modelo válido antes de testar.")
      }

      await callLlmApi({
        provider,
        apiKey,
        model,
        baseUrl,
        systemPrompt: "Responda apenas: OK",
        messages: [{ role: "user", content: "Teste de conexão." }],
        maxTokens: 16,
      })

      if (testResult) {
        testResult.className = "ai-test-result ok"
        testResult.textContent = `Conexão validada com sucesso (${PROVIDERS[provider]?.label ?? provider} · ${model})!`
      }
      saveApiKey(apiKey, Boolean(rememberChk?.checked))
      updateStatusBadge()
    } catch (err: any) {
      if (testResult) {
        testResult.className = "ai-test-result err"
        testResult.textContent = err?.message || "Falha de conexão ou bloqueio de CORS."
      }
    } finally {
      if (testBtn) testBtn.disabled = false
    }
  })

  on(input, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key === "Enter" && !ke.shiftKey && !ke.isComposing) {
      ke.preventDefault()
      if (currentAbort) return // já há uma resposta em andamento
      form.requestSubmit()
    }
  })

  /** Confere chave e modelo; se faltar algo, abre a modal de Configurações com o aviso. */
  function ensureConfigured(trigger: HTMLElement | null): boolean {
    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    if ((!apiKey && provider !== "custom") || !getActiveModel()) {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Configure sua chave de API e modelo antes de perguntar."
      }
      openSettings(trigger)
      return false
    }
    return true
  }

  function cleanTurnsForContext(msgs: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
    // Histórico anterior ao turno atual (sem a pergunta atual e sem o "carregando"), só pares concluídos
    const prior = msgs.slice(0, -2)
    const pairs: { role: "user" | "assistant"; content: string }[] = []
    for (let i = 0; i < prior.length - 1; i++) {
      const u = prior[i]
      const a = prior[i + 1]
      if (u.role === "user" && a.role === "assistant" && !a.loading && (a.status ?? "done") === "done") {
        pairs.push({ role: "user", content: u.content }, { role: "assistant", content: a.content })
        i++
      }
    }
    return pairs.slice(-4)
  }

  /**
   * Executa um turno completo para a última pergunta do histórico (que deve ser do usuário).
   * Usado pelo envio normal, por "Tentar de novo" e por "Salvar e reenviar".
   */
  async function runTurn() {
    // A resposta fica presa à conversa de origem: trocar de conversa no meio não mistura nada
    const chat = activeChat()
    const msgs = chat.messages
    const last = msgs[msgs.length - 1]
    if (!last || last.role !== "user" || currentAbort) return
    const question = last.content

    const provider = providerSel!.value
    const apiKey = apiKeyInput!.value.trim()
    const model = getActiveModel()
    const baseUrl = baseUrlInput?.value.trim() || ""

    // Caminhos absolutos e estado da página capturados agora: a navegação SPA no meio do turno muda a pasta
    const turnBase = new URL(`${baseDir.replace(/\/+$/, "") || "."}/`, window.location.href).href.replace(/\/+$/, "")
    let includeRevoked = Boolean(includeRevokedChk?.checked)
    let useCurrentPage = onNormativePage && Boolean(useCurrentPageChk?.checked)
    const pageTextAtStart = useCurrentPage ? extractCurrentPageArticleText(14000) : ""

    const abort = new AbortController()
    const signal = abort.signal
    currentAbort = abort
    busyChatId = chat.id
    writePendingFab(null)
    syncFabStatus()
    resetTransientUi()
    persist(chat, true) // guarda a pergunta já (se navegar no meio, ela volta como "interrompida")
    const loadingMsg: ChatMessage = { role: "assistant", content: "", loading: true }
    msgs.push(loadingMsg)
    renderAll()
    // Resposta final do turno; é entregue (no finally) à interface montada na página atual
    let finalMsg: ChatMessage | null = null
    const finish = (msg: ChatMessage) => {
      finalMsg = { ...msg, messageId: newMessageId() }
    }

    const meta: TurnMeta = {
      question,
      expansions: [],
      retrievedSlugs: { primary: [], related: [] },
      provider,
      model,
      pageSlug: currentSlug,
    }

    try {
      const idx = await loadAiIndex(turnBase, indexStatusEl)
      if (signal.aborted) throw makeAbortError()

      // FEAT-014: recorte do Filtro Global do Acervo, capturado uma vez para o turno inteiro
      const acervoFilter = getAcervoFilter()
      if (acervoFilter.isActive() && restrictToFilter()) {
        try {
          await acervoFilter.ready()
        } catch {
          // índice do filtro indisponível: o turno segue sem recorte
        }
      }
      if (signal.aborted) throw makeAbortError()
      const allowedSlugs = restrictToFilter() ? acervoFilter.getMatchingSlugs() : null
      const inScope = (slug: string) => !allowedSlugs || allowedSlugs.has(normalizeSlug(slug))
      const scopeText = allowedSlugs ? acervoFilter.chipsText() : ""
      if (allowedSlugs && acervoFilter.hasStatusFilter()) includeRevoked = true
      if (allowedSlugs && useCurrentPage && acervoFilter.matchesSlug(currentSlug) === false) useCurrentPage = false
      const referencias = (idx.referencias ?? []).filter((r) => inScope(r.slug))

      const byId = new Map<string, AiIndexItem>()
      const gpgjByNum = new Map<string, AiIndexItem>()
      const bySlug = new Map<string, AiIndexItem>()
      for (const it of idx.items) {
        bySlug.set(it.slug, it)
        const stem = it.id || it.slug.split("/").pop() || it.slug
        byId.set(stem, it)
        if (it.colecao === "gpgj" && it.numero && !gpgjByNum.has(it.numero)) gpgjByNum.set(it.numero, it)
      }

      const currentItem = useCurrentPage ? bySlug.get(currentSlug) || null : null
      // Diploma da referencia-base/ citado (CF, LC 106/2003…): os números de artigo/lei não buscam resoluções
      const refRequests = detectReferenceDiplomas(question, referencias)
      const hasExplicitRefs = refRequests.length > 0
      const searchQuery = hasExplicitRefs ? stripReferenceNumbers(question) || question : question
      const { primary, related, expansions } = searchIndex(
        idx,
        searchQuery,
        includeRevoked,
        useCurrentPage ? 5 : 8,
        allowedSlugs,
      )
      if (expansions.length > 0) {
        console.debug("[AI Search] Termos expandidos:", expansions)
      }

      // Remove duplicata se a norma em tela já apareceu na busca
      const filteredPrimary = currentItem ? primary.filter((it) => it.slug !== currentItem.slug) : primary

      // Inclui modificadoras/revogadoras da norma aberta em tela também (sem misturar coleções!)
      const extraRelated: AiIndexItem[] = []
      const seenRel = new Set<string>([
        ...(currentItem ? [currentItem.slug] : []),
        ...filteredPrimary.map((i) => i.slug),
        ...related.map((i) => i.slug),
      ])
      if (currentItem) {
        for (const relRef of [...(currentItem.alterada_por || []), ...(currentItem.revogada_por || [])]) {
          const rIt = resolveRelatedItem(relRef, currentItem.colecao, byId, gpgjByNum)
          if (rIt && inScope(rIt.slug) && !seenRel.has(rIt.slug)) {
            seenRel.add(rIt.slug)
            extraRelated.push(rIt)
          }
        }
      }
      const allRelated = [...extraRelated, ...related].slice(0, 6)

      // Legislação Estruturante citada na pergunta (CF, LC 106/2003, LGPD…): entra com prioridade no contexto
      const refById = new Map(referencias.map((r) => [r.id, r] as const))

      meta.expansions = expansions.map((ex) => ({ trigger: ex.trigger, targets: [...ex.targets] }))
      meta.retrievedSlugs = {
        primary: [
          ...(currentItem ? [currentItem.slug] : []),
          ...refRequests.map((r) => r.ref.slug),
          ...filteredPrimary.map((it) => it.slug),
        ],
        related: allRelated.map((it) => it.slug),
      }

      if (!currentItem && filteredPrimary.length === 0 && !hasExplicitRefs) {
        finish({
          role: "assistant",
          content: allowedSlugs
            ? `Não encontrei normas correspondentes a esses termos **dentro do filtro do acervo ativo** (${scopeText}). Tente reformular a busca, ajustar o filtro do acervo ou desmarcar **Restringir IA ao filtro do acervo**.`
            : "Não encontrei normas diretamente correspondentes a esses termos no índice atual. Tente reformular a busca ou marcar **Incluir revogadas/exauridas**.",
          status: "done",
          meta,
        })
        return
      }

      const CURRENT_PAGE_MAX_CHARS = 14000
      // Com diploma citado na pergunta, as resoluções viram complemento (texto mais curto)
      const TOP_PRIMARY_FULL_COUNT = hasExplicitRefs ? 0 : 2
      const TOP_PRIMARY_MAX_CHARS = 14000
      const MID_PRIMARY_FULL_COUNT = 5
      const MID_PRIMARY_MAX_CHARS = 4500
      const RELATED_EXCERTO_MAX_CHARS = 260
      const MAX_TOTAL_CONTEXT_CHARS = 54000

      const topFullTargets = filteredPrimary.slice(0, MID_PRIMARY_FULL_COUNT)
      const fullTexts = await Promise.all(
        topFullTargets.map((item, idxTarget) =>
          fetchFullArticleText(
            turnBase,
            item.slug,
            idxTarget < TOP_PRIMARY_FULL_COUNT ? TOP_PRIMARY_MAX_CHARS : MID_PRIMARY_MAX_CHARS,
            signal,
          ),
        ),
      )
      if (signal.aborted) throw makeAbortError()

      // Trechos da referencia-base/: artigo pedido, Título/Capítulo casado ou, na falta, sumário + início
      const REF_FIRST_MAX_CHARS = 16000
      const REF_OTHER_MAX_CHARS = 7000
      const refBlockFor = async (ref: AiRefDiploma, articles: string[], heading: typeof refRequests[number]["heading"], maxChars: number) => {
        const url = resolveSiteUrl(turnBase, `${ref.slug}.html`)
        const name = refDisplayName(ref)
        const lines = [
          `### [${name}](${ref.slug}.html)`,
          `- Origem: Legislação Estruturante (referencia-base/) · ${ref.tipo_ato}${ref.esfera ? ` · esfera ${ref.esfera}` : ""} · texto compilado oficial`,
        ]
        if (ref.ementa) lines.push(`- Ementa: ${ref.ementa}`)
        let blocks: Awaited<ReturnType<typeof fetchRefBlocks>> = []
        try {
          blocks = await fetchRefBlocks(url, signal)
        } catch (err) {
          if (signal.aborted) throw makeAbortError()
        }
        if (articles.length > 0) {
          const per = Math.max(1500, Math.floor(maxChars / articles.length))
          for (const anchor of articles) {
            const txt = blocks.length ? extractArticle(blocks, anchor, per) : ""
            const label = articleLabel(anchor)
            lines.push(
              txt
                ? `- Texto do ${label} (link: [${label}](${ref.slug}.html#${anchor})): ${txt}`
                : `- ${label}: dispositivo não localizado no texto disponível deste diploma.`,
            )
          }
        } else {
          const outline = formatOutline(ref, heading ? 1500 : 3000)
          if (outline) lines.push(`- Sumário estrutural (para orientar a resposta):
${outline}`)
          const used = lines.join("\n").length
          const room = Math.max(1500, maxChars - used)
          const txt = blocks.length ? extractFrom(blocks, heading ? heading[2] : null, room) : ""
          if (txt) {
            const from = heading ? `a partir de ${describeHeading(heading)}` : "do início do texto"
            const anchor = heading ? heading[2] : ""
            const link = anchor ? ` (link: [${articleLabel(anchor)}](${ref.slug}.html#${anchor}))` : ""
            lines.push(`- Trecho ${from}${link}:\n${txt}`)
          }
        }
        return lines.join("\n")
      }
      const explicitRefTexts = await Promise.all(
        refRequests.map((r, i) => refBlockFor(r.ref, r.articles, r.heading, i === 0 ? REF_FIRST_MAX_CHARS : REF_OTHER_MAX_CHARS)),
      )
      if (signal.aborted) throw makeAbortError()

      // Apoio normativo sob demanda: sem diploma na pergunta, busca só os #art-X citados pelas resoluções do Top 5
      const SUPPORT_ARTICLE_MAX_CHARS = 1800
      const supportCitations = hasExplicitRefs
        ? []
        : rankCitations(fullTexts.map((f) => f.citations), 3).filter((c) => refById.has(c.id))
      const supportTexts = await Promise.all(
        supportCitations.map(async (c) => {
          const ref = refById.get(c.id)!
          try {
            const blocks = await fetchRefBlocks(resolveSiteUrl(turnBase, `${ref.slug}.html`), signal)
            const txt = extractArticle(blocks, c.anchor, SUPPORT_ARTICLE_MAX_CHARS)
            if (!txt) return ""
            const label = `${articleLabel(c.anchor)} — ${refDisplayName(ref)}`
            return `- [${label}](${ref.slug}.html#${c.anchor}): ${txt}`
          } catch {
            if (signal.aborted) throw makeAbortError()
            return ""
          }
        }),
      )
      if (signal.aborted) throw makeAbortError()
      const supportLines = supportTexts.filter(Boolean)

      const contextBlocks: string[] = []
      let totalContextChars = 0
      const pushContextBlock = (block: string) => {
        contextBlocks.push(block)
        totalContextChars += block.length + 2
      }

      // 1. Injeta a norma aberta na tela com prioridade máxima (lida direto do DOM atual)
      if (useCurrentPage) {
        const liveText = pageTextAtStart.slice(0, CURRENT_PAGE_MAX_CHARS + 40)
        if (currentItem) {
          pushContextBlock(
            `## NORMA ATUALMENTE ABERTA NA TELA PELO USUÁRIO (PRIORIDADE MÁXIMA)\n` +
              `${buildNormMetadataLines(currentItem)}\n` +
              `- Texto integral da página aberta: ${liveText || currentItem.excerto}`,
          )
        } else if (liveText) {
          pushContextBlock(
            `## PÁGINA ATUALMENTE ABERTA NA TELA PELO USUÁRIO\n` +
              `### ${currentTitle || currentSlug}\n` +
              `- Link interno: [${currentTitle || currentSlug}](${currentSlug}.html)\n` +
              `- Texto: ${liveText}`,
          )
        }
      }

      // 1b. Legislação de referência citada na pergunta (prioridade sobre as resoluções)
      if (explicitRefTexts.length > 0) {
        pushContextBlock(
          "## LEGISLAÇÃO DE REFERÊNCIA CITADA NA PERGUNTA (texto oficial da referencia-base/ — use como base principal da resposta)\n\n" +
            explicitRefTexts.join("\n\n"),
        )
        if (filteredPrimary.length > 0) {
          pushContextBlock("## RESOLUÇÕES DO MPRJ/CNMP RECUPERADAS (complemento: use apenas se pertinentes à pergunta)")
        }
      }

      // 2. Injeta as normas recuperadas pela busca (orçamento escalonado com teto global seguro)
      const supportChars = supportLines.reduce((n, l) => n + l.length + 1, 0)
      const relatedReserve = (allRelated.length > 0 ? 3500 : 0) + (supportChars ? Math.min(supportChars + 120, 6000) : 0)
      for (let i = 0; i < filteredPrimary.length; i++) {
        const item = filteredPrimary[i]
        const metaHeader = buildNormMetadataLines(item)
        const budgetCeiling =
          i < TOP_PRIMARY_FULL_COUNT ? MAX_TOTAL_CONTEXT_CHARS - 2000 : MAX_TOTAL_CONTEXT_CHARS - relatedReserve
        const availableForBody = budgetCeiling - totalContextChars - metaHeader.length - 16

        if (availableForBody <= 0) {
          if (totalContextChars + metaHeader.length < budgetCeiling) {
            pushContextBlock(metaHeader)
          }
          continue
        }

        let bodyTxt = i < fullTexts.length && fullTexts[i].text ? fullTexts[i].text : item.excerto
        if (bodyTxt.length > availableForBody) {
          bodyTxt = bodyTxt.slice(0, availableForBody).trimEnd() + "… [texto truncado pelo limite de contexto]"
        }
        pushContextBlock(`${metaHeader}\n- Texto: ${bodyTxt}`)
      }

      // 2b. Apoio normativo: artigos de leis/CF citados pelas resoluções recuperadas
      if (supportLines.length > 0 && totalContextChars < MAX_TOTAL_CONTEXT_CHARS - 600) {
        pushContextBlock(
          "\n## Dispositivos legais citados pelas resoluções acima (apoio normativo da referencia-base/):",
        )
        for (const line of supportLines) {
          if (totalContextChars + line.length > MAX_TOTAL_CONTEXT_CHARS - 300) break
          pushContextBlock(line)
        }
      }

      // 3. Injeta normas relacionadas (metadados completos + ementa + excerto curto quando couber)
      if (allRelated.length > 0 && totalContextChars < MAX_TOTAL_CONTEXT_CHARS - 300) {
        pushContextBlock("\n## Normas relacionadas (modificadoras, revogadoras e normas-mãe alteradas):")
        for (const rel of allRelated) {
          const originLabel = getActOriginLabel(rel)
          const pubDateBr = formatPublicationDateBr(rel.data_publicacao)
          const pubPart = pubDateBr ? ` | Publicação: ${pubDateBr}` : ""
          const relations = formatNormRelations(rel)
          const relPart = relations ? ` | ${relations}` : ""
          const baseLine = `- [${originLabel}] [${rel.titulo}](${rel.slug}.html) — Status: ${rel.status}${pubPart}${relPart} — Ementa: ${rel.ementa}`
          let line = baseLine
          if (
            rel.excerto &&
            totalContextChars + baseLine.length + RELATED_EXCERTO_MAX_CHARS + 20 < MAX_TOTAL_CONTEXT_CHARS
          ) {
            const shortExcerpt =
              rel.excerto.length > RELATED_EXCERTO_MAX_CHARS
                ? rel.excerto.slice(0, RELATED_EXCERTO_MAX_CHARS).trimEnd() + "…"
                : rel.excerto
            line = `${baseLine} — Excerto: ${shortExcerpt}`
          }
          if (totalContextChars + line.length > MAX_TOTAL_CONTEXT_CHARS) break
          pushContextBlock(line)
        }
      }

      const systemPrompt =
        "Você é um assistente jurídico especializado nas normas do Ministério Público (Resoluções GPGJ do MPRJ, Resoluções Conjuntas GPGJ/CGMP do MPRJ e Resoluções/Atos do CNMP). O acervo também contém a Legislação Estruturante (referencia-base/): Constituição Federal de 1988 e leis estruturantes (ex.: LC estadual 106/2003 – LOMPRJ, Lei 8.625/1993 – LONMP, LGPD, LAI, ECA, LEP, Lei de Improbidade).\n\n" +
        "REGRAS OBRIGATÓRIAS DE FIDELIDADE JURÍDICA:\n" +
        "1. Responda em português, de forma clara, objetiva e fundamentada EXCLUSIVAMENTE nas normas fornecidas no contexto abaixo.\n" +
        "2. Se houver uma seção 'NORMA ATUALMENTE ABERTA NA TELA PELO USUÁRIO', e o usuário perguntar sobre 'esta resolução', 'esta norma', 'este texto', um artigo específico ou pedir resumo/análise, responda com foco prioritário nessa norma.\n" +
        "3. Sempre identifique explicitamente o tipo/origem de cada norma (Resolução GPGJ, Resolução Conjunta GPGJ/CGMP, Resolução CNMP ou Resolução Conjunta CNMP), nunca confundindo normas de mesmo número pertencentes a acervos diferentes.\n" +
        "4. Sempre informe explicitamente o status de vigência de cada norma citada (vigente, alterada, revogada ou eficácia exaurida) e alerte caso exista alteração, revogação ou exaurimento posterior.\n" +
        "5. Formate TODA citação de norma presente no contexto como link Markdown usando exatamente o caminho fornecido (ex.: [Resolução GPGJ nº 2.813/2026](resolucoes/2026/res-2813.html), [Resolução Conjunta GPGJ/CGMP nº 56/2025](conjuntas/2025/conj-0056.html), [Resolução CNMP nº 342/2026](cnmp/2026/cnmp-res-0342-2026.html)). Para normas apenas mencionadas no corpo do texto sem link no contexto, cite o nome sem inventar caminho.\n" +
        "6. Se as normas recuperadas não responderem completamente à pergunta, diga isso claramente sem jamais inventar artigos, parágrafos, prazos ou dispositivos.\n" +
        "7. Se houver a seção 'LEGISLAÇÃO DE REFERÊNCIA CITADA NA PERGUNTA', ela traz o texto oficial do diploma (CF/88 ou lei) que o acervo contém: responda com base nesse texto, citando os artigos como link Markdown com a âncora fornecida (ex.: [art. 5º da CF/88](referencia-base/ref-cf-1988.html#art-5)). NUNCA afirme que o acervo não contém esse diploma. Use as resoluções do MPRJ/CNMP só como complemento quando forem pertinentes; se não forem, ignore-as. Se o trecho recebido for parcial (truncado), diga que resumiu a parte disponível e indique o link do diploma para a leitura completa.\n" +
        "8. A seção 'Dispositivos legais citados pelas resoluções' traz artigos de leis/CF mencionados nas resoluções recuperadas: use-os para explicar a base legal, com link na âncora fornecida, sem desviar o foco das resoluções.\n" +
        (allowedSlugs
          ? `9. A pesquisa desta conversa está RESTRITA ao recorte do filtro do acervo escolhido pelo usuário (${scopeText}): todas as normas do contexto pertencem a esse recorte. Se nada dentro dele tratar do assunto, diga isso claramente e sugira ampliar ou limpar o filtro do acervo; não presuma o conteúdo de normas fora do recorte.\n`
          : "") +
        "\n" +
        "DIRETRIZES DE SÍNTESE OPERACIONAL E ESTRUTURA:\n" +
        "- Não se limite à ementa (estilo ficha catalográfica): quando o texto integral dos artigos estiver disponível no contexto, extraia regras concretas, prazos, exceções, vedações, requisitos e competências, citando os respectivos artigos, parágrafos e incisos.\n" +
        "- Adaptação natural à pergunta: se a pergunta for pontual (ex.: 'qual o prazo de X?'), responda de forma direta logo na primeira frase (com o dispositivo correspondente) e utilize os blocos abaixo apenas no que agregar valor, sem prolixidade.\n" +
        "- Estrutura recomendada quando houver norma(s) principal(is) sobre o tema:\n" +
        "  1. **Norma(s) principal(is):** identifique a(s) resolução(ões) central(is) (ex.: âmbito estadual MPRJ e/ou nacional CNMP), informando **status de vigência**, **data de publicação** (quando constar nos metadados), link clicável e resumo direto do que disciplina.\n" +
        "  2. **Principais regras, prazos e vedações:** liste de forma objetiva os prazos (ex.: apreciação, prorrogação), limites, vedações, exceções e requisitos extraídos dos artigos da norma.\n" +
        "  3. **Providências / fluxo prático (quando aplicável):** resuma as medidas, diligências ou encaminhamentos previstos durante ou ao final do procedimento.\n" +
        "  4. **Outras normas relacionadas:** destaque brevemente outras normas relevantes presentes no pacote recuperado OU expressamente citadas no corpo da norma principal (ex.: normas de arquivamento, sistemas como Integra Extrajudicial, procedimentos conexos), explicando em 1 linha como se relacionam com a dúvida."

      const augmentedMessages = [
        ...cleanTurnsForContext(msgs),
        {
          role: "user" as const,
          content: `Pergunta do usuário:\n${question}\n\n---\nNORMAS RECUPERADAS DO ACERVO:\n\n${contextBlocks.join("\n\n")}`,
        },
      ]

      const answer = await callLlmApi({
        provider,
        apiKey,
        model,
        baseUrl,
        systemPrompt,
        messages: augmentedMessages,
        signal,
      })

      const sourcesRaw = [
        ...(currentItem ? [currentItem] : []),
        ...filteredPrimary.slice(0, currentItem ? 3 : 5),
        ...allRelated.slice(0, 3),
      ]
      const refSourceIds = [...refRequests.map((r) => r.ref.id), ...supportCitations.map((c) => c.id)]
      const refSources = [...new Set(refSourceIds)].map((id) => {
        const ref = refById.get(id)!
        return { titulo: refDisplayName(ref), slug: ref.slug, status: "vigente", tipo_ato: ref.tipo_ato, colecao: "referencia" }
      })
      const sources = [
        ...refSources.slice(0, hasExplicitRefs ? 3 : 2),
        ...sourcesRaw.map((it) => ({
          titulo: it.titulo,
          slug: it.slug,
          status: it.status,
          tipo_ato: getActOriginLabel(it),
          colecao: it.colecao,
        })),
      ]

      finish({
        role: "assistant",
        content: answer,
        sources,
        ...(expansions.length > 0 ? { expansions } : {}),
        status: "done",
        meta,
      })
    } catch (err: any) {
      const aborted = signal.aborted || err?.name === "AbortError"
      finish(aborted
        ? { role: "assistant", content: ABORTED_TEXT, status: "aborted", meta }
        : {
            role: "assistant",
            content: `**Erro ao consultar a API:** ${err?.message || "Erro desconhecido."}`,
            status: "error",
            meta,
          },
      )
    } finally {
      const result: ChatMessage = finalMsg ?? { role: "assistant", content: ABORTED_TEXT, status: "aborted", messageId: newMessageId() }
      // 1º grava na conversa certa (na página que estiver montada agora, que pode não ser esta)
      const ui = mountedUi
      if (ui) ui.deliverTurn(chat.id, result)
      else deliverTurnWithoutUi(chat.id, result)
      if (currentAbort === abort) currentAbort = null
      if (busyChatId === chat.id) busyChatId = null
      // 2º atualiza a tela montada (Enviar de volta, botão flutuante)
      mountedUi?.afterTurn()
    }
  }

  // Esta página passa a receber as respostas em andamento (inclusive as iniciadas em outra página)
  const ui: MountedChatUi = {
    deliverTurn(chatId, msg) {
      if (otherTabChanged) reloadFromStorage(findChat(store, chatId)) // junta o que a outra aba gravou
      otherTabChanged = false
      const chat = findChat(store, chatId)
      if (chat && placeTurnResult(chat.messages, msg)) {
        if (chat.id === store.activeChatId) history = chat.messages
        persist(chat, true)
      }
      // Painel fechado (ou aberto em outra conversa): avisa no botão flutuante. Parar não gera aviso.
      const notice = msg.status === "done" ? "ready" : msg.status === "error" ? "error" : null
      if (notice && (drawer!.hidden || store.activeChatId !== chatId)) writePendingFab(notice)
    },
    afterTurn() {
      if (disposed) return
      syncFabStatus()
      renderAll()
    },
  }
  uiRef = ui
  mountedUi = ui

  on(form, "submit", (e: Event) => {
    e.preventDefault()
    if (currentAbort) return
    const question = input.value.trim()
    if (!question) return
    if (!ensureConfigured(sendBtn)) return

    input.value = ""
    setComposerExpanded(false) // volta ao tamanho inicial e esconde o Expandir
    history.push({ role: "user", content: question })
    void runTurn()
  })

  /** Aplica a nova avaliação; só grava/envia quando o estado muda de fato (1 entrada por messageId). */
  function applyFeedback(msg: ChatMessage, next: ChatMessage["feedback"] | null) {
    const prev = msg.feedback ?? null
    const same =
      (prev?.rating ?? null) === (next?.rating ?? null) &&
      (prev?.reason ?? "") === (next?.reason ?? "") &&
      (prev?.comment ?? "") === (next?.comment ?? "")
    if (next) msg.feedback = next
    else delete msg.feedback
    msg.messageId ??= newMessageId() // respostas antigas (sem id) ganham um na primeira avaliação
    persist()
    renderMessages()
    if (same) return
    void submitFeedback(
      buildFeedbackPayload(msg.messageId, msg.meta, next?.rating ?? null, next?.reason, next?.comment),
    )
  }

  // Ações por mensagem (delegação única em #ai-chat-messages: sem listeners duplicados a cada render)
  bindMessageActions(messagesEl, on, {
    onEdit(index) {
      if (currentAbort || history[index]?.role !== "user") return
      editingIndex = index
      feedbackFormIndex = null
      renderMessages()
    },
    onEditCancel() {
      editingIndex = null
      renderMessages()
      input.focus()
    },
    onEditSave(index, text) {
      const question = text.trim()
      if (!question || currentAbort || history[index]?.role !== "user") return
      if (!ensureConfigured(sendBtn)) return
      // Corta a conversa a partir desta pergunta e reenvia com o texto editado
      setHistory([...history.slice(0, index), { role: "user", content: question }])
      editingIndex = null
      void runTurn()
    },
    onRetry(index) {
      if (currentAbort || index < 1 || history[index - 1]?.role !== "user") return
      if (!ensureConfigured(sendBtn)) return
      setHistory(history.slice(0, index)) // mantém a pergunta, descarta a resposta e o que veio depois
      void runTurn()
    },
    async onCopy(index, button) {
      const msg = history[index]
      if (!msg) return
      flashCopyResult(button, await copyToClipboard(msg.content))
    },
    onRate(index, clicked) {
      const msg = history[index]
      if (!msg || msg.role !== "assistant") return
      const current = msg.feedback?.rating ?? null
      editingIndex = null
      if (clicked === "down") {
        if (current === "down") {
          // 👎 já marcado: desmarca
          feedbackFormIndex = null
          applyFeedback(msg, null)
        } else {
          // Sem avaliação ou 👍: abre o formulário de motivo (o 👎 só vale ao enviar; Cancelar mantém o anterior)
          feedbackFormIndex = feedbackFormIndex === index ? null : index
          renderMessages()
        }
        return
      }
      // 👍: fecha o formulário de 👎 (se aberto) e alterna entre marcado e desmarcado
      // (com o formulário aberto o 👍 aparece desmarcado, então o clique marca, nunca desmarca)
      const formWasOpen = feedbackFormIndex === index
      if (formWasOpen) feedbackFormIndex = null
      applyFeedback(msg, current === "up" && !formWasOpen ? null : { rating: "up" })
    },
    onFeedbackSubmit(index, reason, comment) {
      const msg = history[index]
      if (!msg || msg.role !== "assistant") return
      feedbackFormIndex = null
      applyFeedback(msg, { rating: "down", reason, comment: comment.trim().slice(0, 1000) })
    },
    onFeedbackCancel() {
      feedbackFormIndex = null
      renderMessages()
    },
  })
}

document.addEventListener("nav", initAiChat)
