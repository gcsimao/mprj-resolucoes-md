interface AiIndexItem {
  slug: string
  colecao: string
  numero: string
  ano: number | null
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

interface AiIndexPayload {
  version: number
  collections: Record<string, string>
  total: number
  items: AiIndexItem[]
}

interface ChatMessage {
  role: "user" | "assistant" | "system"
  content: string
  sources?: { titulo: string; slug: string; status: string }[]
}

interface ProviderPreset {
  label: string
  models: { id: string; label: string }[]
  keyUrl?: string
  keyLinkText?: string
  steps?: string[]
  defaultBaseUrl?: string
}

const PROVIDERS: Record<string, ProviderPreset> = {
  gemini: {
    label: "Google Gemini",
    models: [
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash — Rápido e econômico (Recomendado)" },
      { id: "gemini-2.5-pro", label: "gemini-2.5-pro — Análise jurídica mais profunda" },
      { id: "gemini-2.5-flash-lite", label: "gemini-2.5-flash-lite — Ultrarrápido / menor consumo" },
    ],
    keyUrl: "https://aistudio.google.com/apikey",
    keyLinkText: "Como gerar sua chave gratuita no Google AI Studio",
    steps: [
      "Entre com sua conta Google no link acima.",
      'Clique em "Create API key" (Criar chave de API).',
      "Copie a chave gerada e cole no campo abaixo.",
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
      "Digite exatamente o ID do modelo disponível nesse servidor.",
      "Informe a API key (para Ollama local, pode preencher qualquer texto como 'ollama').",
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
  includeRevoked: "mprj_ai_include_revoked",
}

const PT_STOPWORDS = new Set([
  "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das",
  "em", "no", "na", "nos", "nas", "por", "pelo", "pela", "pelos", "pelas", "para",
  "com", "sem", "sob", "sobre", "entre", "ate", "apos", "ante", "contra", "desde",
  "que", "qual", "quais", "quem", "onde", "como", "quando", "porque", "se", "ou",
  "e", "mas", "nem", "tambem", "ja", "nao", "sim", "muito", "mais", "menos", "bem",
  "ser", "estar", "ter", "haver", "fazer", "pode", "podem", "deve", "devem", "ha",
  "foi", "sao", "era", "esta", "este", "esta", "isto", "esse", "essa", "isso",
  "aquele", "aquela", "aquilo", "meu", "minha", "seu", "sua", "nosso", "nossa",
  "art", "artigo", "resolucao", "resolucoes", "gpgj", "mprj", "sobre", "dispoe",
])

let cachedIndex: AiIndexPayload | null = null
let indexLoadPromise: Promise<AiIndexPayload> | null = null

function resolveSiteUrl(baseDir: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, "")
  if (!baseDir || baseDir === ".") {
    return `./${cleanRel}`
  }
  return `${baseDir.replace(/\/+$/, "")}/${cleanRel}`
}

function normalizeText(str: string): string {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
}

function tokenize(str: string): string[] {
  return normalizeText(str)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2 && !PT_STOPWORDS.has(t))
}

function extractQueryNumbers(query: string): Set<string> {
  const nums = new Set<string>()
  const matches = query.matchAll(/\b(\d{1,2}\.\d{3}|\d{1,4})(?:\s*\/\s*\d{2,4})?\b/g)
  for (const m of matches) {
    const cleaned = m[1].replace(/\./g, "").replace(/^0+/, "")
    if (cleaned) {
      const n = parseInt(cleaned, 10)
      // Ignora anos isolados 1975..2030 como número de resolução, a menos que haja contexto explícito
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

  // Aceita apenas links relativos internos da wiki
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    /^(?:resolucoes|conjuntas|cnmp|referencia-base|areas|indice)\b/i.test(trimmed)
  ) {
    const cleanSlug = trimmed
      .replace(/^(?:\.\.\/)+/, "")
      .replace(/^\.\//, "")
      .replace(/\.(?:md|html)$/i, "")
    const href = resolveSiteUrl(baseDir, `${cleanSlug}.html`)
    return { href, external: false, slug: cleanSlug }
  }

  return null
}

function formatSafeMarkdown(rawText: string, baseDir: string): string {
  // 1. Escapa 100% do HTML bruto antes de aplicar qualquer formatação
  let safe = escapeHtml(rawText)

  // 2. Formata links Markdown [label](url) com validação rigorosa de protocolo/caminho
  safe = safe.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const decodedUrl = rawUrl.replace(/&amp;/g, "&")
    const checked = sanitizeHref(decodedUrl, baseDir)
    if (!checked) return label
    if (checked.external) {
      return `<a href="${escapeHtml(checked.href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    }
    return `<a href="${escapeHtml(checked.href)}" class="internal" data-slug="${escapeHtml(checked.slug ?? "")}">${label}</a>`
  })

  // 3. Negrito, itálico e código inline
  safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>")
  safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  safe = safe.replace(/\*([^*]+)\*/g, "<em>$1</em>")

  // 4. Parágrafos e listas simples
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

async function loadAiIndex(baseDir: string, statusEl: HTMLElement | null): Promise<AiIndexPayload> {
  if (cachedIndex) return cachedIndex
  if (!indexLoadPromise) {
    if (statusEl) statusEl.textContent = "Carregando índice..."
    const url = resolveSiteUrl(baseDir, "static/ai-index.json")
    indexLoadPromise = fetch(url)
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        const data = (await resp.json()) as AiIndexPayload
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

function searchIndex(
  index: AiIndexPayload,
  query: string,
  includeRevoked: boolean,
  topK = 8,
): { primary: AiIndexItem[]; related: AiIndexItem[] } {
  const qTokens = tokenize(query)
  const qNumbers = extractQueryNumbers(query)
  const byNum = new Map<string, AiIndexItem>()
  for (const item of index.items) {
    if (item.numero && !byNum.has(item.numero)) {
      byNum.set(item.numero, item)
    }
  }

  const scored: { item: AiIndexItem; score: number }[] = []

  for (const item of index.items) {
    const isExactNum = item.numero && qNumbers.has(item.numero)
    if (!includeRevoked && item.status === "revogada" && !isExactNum) {
      continue
    }

    let score = 0
    if (isExactNum) {
      score += 40
    }

    if (qTokens.length > 0) {
      const tituloNorm = normalizeText(item.titulo)
      const ementaNorm = normalizeText(item.ementa)
      const taxNorm = normalizeText(`${item.area} ${item.tema} ${item.assunto}`)
      const excertoNorm = normalizeText(item.excerto)

      let matchedTokens = 0
      for (const tok of qTokens) {
        let tokenScore = 0
        if (tituloNorm.includes(tok)) tokenScore += 6
        if (taxNorm.includes(tok)) tokenScore += 5
        if (ementaNorm.includes(tok)) tokenScore += 4.5
        if (excertoNorm.includes(tok)) tokenScore += 2
        if (tokenScore > 0) {
          matchedTokens++
          score += tokenScore
        }
      }
      // Bônus de cobertura quando vários termos da pergunta aparecem na mesma norma
      if (matchedTokens > 1) {
        score *= 1 + (matchedTokens / qTokens.length) * 0.6
      }
    }

    if (score > 0) {
      // Leve preferência para normas vigentes/alteradas e mais recentes em caso de empate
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

  // Expansão consciente de vigência: inclui normas em alterada_por / revogada_por das selecionadas
  const seenSlugs = new Set(primary.map((i) => i.slug))
  const related: AiIndexItem[] = []
  for (const item of primary) {
    for (const relNum of [...(item.alterada_por || []), ...(item.revogada_por || [])]) {
      const relItem = byNum.get(relNum)
      if (relItem && !seenSlugs.has(relItem.slug)) {
        seenSlugs.add(relItem.slug)
        related.push(relItem)
      }
    }
  }

  return { primary, related: related.slice(0, 6) }
}

async function fetchFullArticleText(baseDir: string, slug: string, maxChars = 4500): Promise<string> {
  const candidates = [resolveSiteUrl(baseDir, `${slug}.html`), resolveSiteUrl(baseDir, slug)]
  for (const url of candidates) {
    try {
      const resp = await fetch(url)
      if (!resp.ok) continue
      const html = await resp.text()
      const doc = new DOMParser().parseFromString(html, "text/html")
      const article = doc.querySelector("article")
      if (!article) continue
      const text = (article.textContent || "").replace(/\s+/g, " ").trim()
      if (text.length > maxChars) {
        return text.slice(0, maxChars).trimEnd() + "… [texto truncado]"
      }
      return text
    } catch {
      continue
    }
  }
  return ""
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
}

function loadHistory(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEYS.history)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveHistory(messages: ChatMessage[]): void {
  try {
    sessionStorage.setItem(STORAGE_KEYS.history, JSON.stringify(messages.slice(-20)))
  } catch {
    // Ignora cota de sessionStorage
  }
}

function mapApiError(status: number, bodyText: string): string {
  if (status === 401 || status === 403) {
    return `Erro ${status}: chave de API inválida ou sem permissão. Confira a chave copiada.`
  }
  if (status === 404) {
    return `Erro 404: modelo ou endpoint não encontrado. Verifique o ID do modelo selecionado.`
  }
  if (status === 429) {
    return `Erro 429: limite de requisições ou cota excedida neste provedor. Aguarde um instante ou troque o modelo.`
  }
  return `Erro HTTP ${status}: ${bodyText.slice(0, 220)}`
}

async function callLlmApi(params: {
  provider: string
  apiKey: string
  model: string
  baseUrl: string
  systemPrompt: string
  messages: { role: "user" | "assistant"; content: string }[]
  maxTokens?: number
}): Promise<string> {
  const { provider, apiKey, model, baseUrl, systemPrompt, messages, maxTokens = 1400 } = params

  if (provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }))
    const resp = await fetch(url, {
      method: "POST",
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

  // OpenAI, Groq e OpenAI-Compatível (OpenRouter, Ollama local etc.)
  const rootUrl =
    provider === "openai"
      ? "https://api.openai.com/v1"
      : provider === "groq"
        ? "https://api.groq.com/openai/v1"
        : baseUrl.replace(/\/+$/, "")

  if (!rootUrl) {
    throw new Error("Informe a Base URL do provedor OpenAI-Compatível.")
  }

  const resp = await fetch(`${rootUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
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

function initAiChat() {
  const root = document.getElementById("ai-chat-root")
  if (!root || root.dataset.aiBound === "1") return
  root.dataset.aiBound = "1"
  window.addCleanup(() => {
    delete root.dataset.aiBound
  })

  const baseDir = root.dataset.baseUrl || "."
  const fab = document.getElementById("ai-chat-fab") as HTMLButtonElement | null
  const backdrop = document.getElementById("ai-chat-backdrop") as HTMLElement | null
  const drawer = document.getElementById("ai-chat-drawer") as HTMLElement | null
  const closeBtn = document.getElementById("ai-chat-close") as HTMLButtonElement | null
  const toggleCfgBtn = document.getElementById("ai-chat-toggle-config") as HTMLButtonElement | null
  const clearBtn = document.getElementById("ai-chat-clear-history") as HTMLButtonElement | null
  const statusPill = document.getElementById("ai-chat-status-pill") as HTMLElement | null

  const configPanel = document.getElementById("ai-chat-config") as HTMLElement | null
  const providerSel = document.getElementById("ai-provider") as HTMLSelectElement | null
  const baseUrlWrap = document.getElementById("ai-baseurl-wrap") as HTMLElement | null
  const baseUrlInput = document.getElementById("ai-base-url") as HTMLInputElement | null
  const modelSel = document.getElementById("ai-model-select") as HTMLSelectElement | null
  const modelCustomInput = document.getElementById("ai-model-custom") as HTMLInputElement | null
  const providerHelp = document.getElementById("ai-provider-help") as HTMLElement | null
  const apiKeyInput = document.getElementById("ai-api-key") as HTMLInputElement | null
  const keyVisBtn = document.getElementById("ai-key-visibility") as HTMLButtonElement | null
  const rememberChk = document.getElementById("ai-remember-key") as HTMLInputElement | null
  const testBtn = document.getElementById("ai-test-btn") as HTMLButtonElement | null
  const forgetBtn = document.getElementById("ai-forget-btn") as HTMLButtonElement | null
  const testResult = document.getElementById("ai-test-result") as HTMLElement | null

  const includeRevokedChk = document.getElementById("ai-include-revoked") as HTMLInputElement | null
  const indexStatusEl = document.getElementById("ai-index-status") as HTMLElement | null
  const messagesEl = document.getElementById("ai-chat-messages") as HTMLElement | null
  const form = document.getElementById("ai-chat-form") as HTMLFormElement | null
  const input = document.getElementById("ai-chat-input") as HTMLTextAreaElement | null
  const sendBtn = document.getElementById("ai-chat-send") as HTMLButtonElement | null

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

  let history: ChatMessage[] = loadHistory()

  function getActiveModel(): string {
    if (providerSel!.value === "custom" || modelSel!.value === "__custom__") {
      return modelCustomInput!.value.trim()
    }
    return modelSel!.value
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

  function renderProviderOptions(providerKey: string, preserveModel = false) {
    const preset = PROVIDERS[providerKey] || PROVIDERS.gemini
    const prevSel = preserveModel ? localStorage.getItem(STORAGE_KEYS.modelSelect) || "" : ""

    if (baseUrlWrap) baseUrlWrap.hidden = providerKey !== "custom"

    modelSel!.innerHTML = ""
    if (providerKey === "custom") {
      modelSel!.hidden = true
      modelCustomInput!.hidden = false
    } else {
      modelSel!.hidden = false
      for (const m of preset.models) {
        const opt = document.createElement("option")
        opt.value = m.id
        opt.textContent = m.label
        modelSel!.appendChild(opt)
      }
      const customOpt = document.createElement("option")
      customOpt.value = "__custom__"
      customOpt.textContent = "Outro modelo (digitar manualmente)"
      modelSel!.appendChild(customOpt)

      if (prevSel && Array.from(modelSel!.options).some((o) => o.value === prevSel)) {
        modelSel!.value = prevSel
      }
      modelCustomInput!.hidden = modelSel!.value !== "__custom__"
    }

    if (providerHelp) {
      const stepsHtml = (preset.steps || [])
        .map((s) => `<li>${escapeHtml(s)}</li>`)
        .join("")
      const linkHtml = preset.keyUrl
        ? `<a href="${escapeHtml(preset.keyUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(preset.keyLinkText || "Gerar chave de API")} ↗</a>`
        : `<strong>Configuração avançada (OpenAI-Compatível)</strong>`
      providerHelp.innerHTML = `${linkHtml}<details><summary>Passo a passo rápido (3 passos)</summary><ol>${stepsHtml}</ol></details>`
    }
    updateStatusBadge()
  }

  function renderMessages() {
    messagesEl!.innerHTML = ""
    if (history.length === 0) {
      const welcome = document.createElement("div")
      welcome.className = "ai-msg ai-msg-system"
      welcome.innerHTML =
        "<p><strong>Olá!</strong> Faça uma pergunta em português sobre as Resoluções do MPRJ.</p>" +
        "<p>O assistente pesquisa localmente no acervo (priorizando normas vigentes e alteradas), verifica alterações/revogações posteriores e responde usando a chave de API configurada por você.</p>"
      messagesEl!.appendChild(welcome)
      return
    }

    for (const msg of history) {
      const div = document.createElement("div")
      div.className = `ai-msg ai-msg-${msg.role}`
      div.innerHTML = formatSafeMarkdown(msg.content, baseDir)
      if (msg.sources && msg.sources.length > 0) {
        const srcBox = document.createElement("div")
        srcBox.className = "ai-msg-sources"
        const links = msg.sources
          .map((s) => {
            const href = resolveSiteUrl(baseDir, `${s.slug}.html`)
            return `<a href="${escapeHtml(href)}" class="internal" data-slug="${escapeHtml(s.slug)}">${escapeHtml(s.titulo)}</a> (${escapeHtml(s.status)})`
          })
          .join(" · ")
        srcBox.innerHTML = `<strong>Normas consultadas:</strong>${links}`
        div.appendChild(srcBox)
      }
      messagesEl!.appendChild(div)
    }
    messagesEl!.scrollTop = messagesEl!.scrollHeight
  }

  function setDrawerOpen(open: boolean) {
    drawer!.hidden = !open
    if (backdrop) backdrop.hidden = !open
    fab!.setAttribute("aria-expanded", String(open))
    sessionStorage.setItem(STORAGE_KEYS.isOpen, open ? "1" : "0")
    if (open) {
      void loadAiIndex(baseDir, indexStatusEl).catch(() => {})
      if (cachedIndex && indexStatusEl) {
        indexStatusEl.textContent = `${cachedIndex.total} normas indexadas`
      }
      // Se já tem chave configurada, recolhe o painel de configuração automaticamente
      if (configPanel && getSavedApiKey()) {
        configPanel.hidden = true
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

  renderProviderOptions(providerSel.value, true)
  renderMessages()

  if (sessionStorage.getItem(STORAGE_KEYS.isOpen) === "1") {
    setDrawerOpen(true)
  }

  // Eventos de UI (todos registrados via window.addCleanup)
  on(fab, "click", () => setDrawerOpen(drawer.hidden))
  on(closeBtn, "click", () => setDrawerOpen(false))
  on(backdrop, "click", () => setDrawerOpen(false))
  on(document, "keydown", (e: Event) => {
    const ke = e as KeyboardEvent
    if (ke.key === "Escape" && !drawer.hidden) setDrawerOpen(false)
  })
  on(toggleCfgBtn, "click", () => {
    if (configPanel) configPanel.hidden = !configPanel.hidden
  })
  on(clearBtn, "click", () => {
    history = []
    saveHistory(history)
    renderMessages()
  })

  on(providerSel, "change", () => {
    localStorage.setItem(STORAGE_KEYS.provider, providerSel.value)
    renderProviderOptions(providerSel.value, false)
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
  on(apiKeyInput, "input", () => {
    saveApiKey(apiKeyInput.value.trim(), Boolean(rememberChk?.checked))
    updateStatusBadge()
  })
  on(rememberChk, "change", () => {
    saveApiKey(apiKeyInput.value.trim(), Boolean(rememberChk?.checked))
  })
  on(includeRevokedChk, "change", () => {
    sessionStorage.setItem(STORAGE_KEYS.includeRevoked, includeRevokedChk?.checked ? "1" : "0")
  })
  on(keyVisBtn, "click", () => {
    const isPwd = apiKeyInput.type === "password"
    apiKeyInput.type = isPwd ? "text" : "password"
    if (keyVisBtn) keyVisBtn.textContent = isPwd ? "Ocultar" : "Mostrar"
  })
  on(forgetBtn, "click", () => {
    forgetApiKey()
    apiKeyInput.value = ""
    if (rememberChk) rememberChk.checked = false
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
    const model = getActiveModel()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if (!apiKey && provider !== "custom") {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Cole sua chave de API antes de testar."
      }
      return
    }
    if (!model) {
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Informe ou selecione um modelo."
      }
      return
    }

    if (testBtn) testBtn.disabled = true
    if (testResult) {
      testResult.hidden = false
      testResult.className = "ai-test-result"
      testResult.textContent = "Testando conexão..."
    }
    try {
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
    if (ke.key === "Enter" && !ke.shiftKey) {
      ke.preventDefault()
      form.requestSubmit()
    }
  })

  on(form, "submit", async (e: Event) => {
    e.preventDefault()
    const question = input.value.trim()
    if (!question) return

    const provider = providerSel.value
    const apiKey = apiKeyInput.value.trim()
    const model = getActiveModel()
    const baseUrl = baseUrlInput?.value.trim() || ""

    if ((!apiKey && provider !== "custom") || !model) {
      if (configPanel) configPanel.hidden = false
      if (testResult) {
        testResult.hidden = false
        testResult.className = "ai-test-result err"
        testResult.textContent = "Configure sua chave de API e modelo antes de perguntar."
      }
      return
    }

    input.value = ""
    sendBtn.disabled = true
    history.push({ role: "user", content: question })
    history.push({ role: "assistant", content: "_Pesquisando normas no acervo e consultando a IA…_" })
    renderMessages()

    try {
      const idx = await loadAiIndex(baseDir, indexStatusEl)
      const includeRevoked = Boolean(includeRevokedChk?.checked)
      const { primary, related } = searchIndex(idx, question, includeRevoked, 8)

      if (primary.length === 0) {
        history[history.length - 1] = {
          role: "assistant",
          content:
            "Não encontrei normas diretamente correspondentes a esses termos no índice atual. Tente reformular a busca ou marcar **Incluir resoluções revogadas**.",
        }
        saveHistory(history)
        renderMessages()
        return
      }

      // Busca o texto completo das top 4 normas diretamente das páginas publicadas da wiki
      const topFullTargets = primary.slice(0, 4)
      const fullTexts = await Promise.all(
        topFullTargets.map((item) => fetchFullArticleText(baseDir, item.slug, 4500)),
      )

      const contextBlocks: string[] = []
      primary.forEach((item, i) => {
        const fullTxt = i < fullTexts.length && fullTexts[i] ? fullTexts[i] : item.excerto
        const altBy = item.alterada_por.length ? ` | Alterada por: ${item.alterada_por.join(", ")}` : ""
        const revBy = item.revogada_por.length ? ` | Revogada por: ${item.revogada_por.join(", ")}` : ""
        contextBlocks.push(
          `### ${item.titulo}\n` +
            `- Link interno: [${item.titulo}](${item.slug}.html)\n` +
            `- Status de vigência: ${item.status}${altBy}${revBy}\n` +
            `- Classificação: ${item.area} / ${item.tema} / ${item.assunto}\n` +
            `- Ementa: ${item.ementa}\n` +
            `- Texto: ${fullTxt}`,
        )
      })

      if (related.length > 0) {
        contextBlocks.push("\n## Normas modificadoras/revogadoras relacionadas (vigência):")
        for (const rel of related) {
          contextBlocks.push(
            `- [${rel.titulo}](${rel.slug}.html) — status: ${rel.status} — Ementa: ${rel.ementa}`,
          )
        }
      }

      const systemPrompt =
        "Você é um assistente jurídico especializado nas Resoluções do MPRJ.\n" +
        "REGRAS OBRIGATÓRIAS:\n" +
        "1. Responda em português, de forma clara, objetiva e fundamentada EXCLUSIVAMENTE nas normas fornecidas no contexto abaixo.\n" +
        "2. Sempre informe explicitamente o status de vigência de cada norma citada (vigente, alterada ou revogada) e alerte caso exista alteração ou revogação posterior.\n" +
        "3. Formate TODA citação de resolução como link Markdown usando exatamente o caminho fornecido no contexto (ex.: [Resolução GPGJ nº 2.813/2026](resolucoes/2026/res-2813.html)).\n" +
        "4. Se as normas recuperadas não responderem completamente à pergunta, diga isso claramente sem inventar dispositivos."

      const recentTurns = history
        .slice(0, -1)
        .filter((m): m is { role: "user" | "assistant"; content: string } => m.role === "user" || m.role === "assistant")
        .slice(-6)

      const augmentedMessages = recentTurns.map((m, idxTurn) =>
        idxTurn === recentTurns.length - 1
          ? {
              role: "user" as const,
              content: `Pergunta do usuário:\n${m.content}\n\n---\nNORMAS RECUPERADAS DO ACERVO:\n\n${contextBlocks.join("\n\n")}`,
            }
          : m,
      )

      const answer = await callLlmApi({
        provider,
        apiKey,
        model,
        baseUrl,
        systemPrompt,
        messages: augmentedMessages,
      })

      const sources = [...primary.slice(0, 5), ...related.slice(0, 3)].map((it) => ({
        titulo: it.titulo,
        slug: it.slug,
        status: it.status,
      }))

      history[history.length - 1] = {
        role: "assistant",
        content: answer,
        sources,
      }
      saveHistory(history)
      renderMessages()
    } catch (err: any) {
      history[history.length - 1] = {
        role: "assistant",
        content: `**Erro ao consultar a API:** ${err?.message || "Erro desconhecido."}`,
      }
      saveHistory(history)
      renderMessages()
    } finally {
      sendBtn.disabled = false
    }
  })
}

document.addEventListener("nav", initAiChat)
