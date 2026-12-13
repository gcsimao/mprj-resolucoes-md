// Streaming das respostas do Assistente IA (Server-Sent Events). Sem DOM e sem estado de módulo:
// testado em ai-chat-stream.test.ts. Quem chama (ai-chat.inline.ts) faz o fetch e trata HTTP != 2xx.
// - Gemini: `:streamGenerateContent?alt=sse` → `candidates[0].content.parts[].text` em cada evento.
// - OpenAI, Groq e custom: `stream: true` em /chat/completions → `choices[0].delta.content` até `[DONE]`.
// - Resposta em JSON (provedor custom sem SSE) ou sem corpo legível: lê a resposta inteira.
// A chave de API nunca passa por aqui.

export type StreamFormat = "gemini" | "openai"

/** Erro enviado pelo provedor no meio do fluxo (`data: {"error": …}`). */
export class StreamApiError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "StreamApiError"
  }
}

/** O que este módulo usa de um `Response` (facilita os testes). */
export interface StreamResponseLike {
  headers: { get(name: string): string | null }
  body: ReadableStream<Uint8Array> | null
  text(): Promise<string>
}

/**
 * Leitor de SSE por eventos: aceita pedaços de texto cortados em qualquer ponto (no meio de
 * `data:` ou de uma linha) e chama `onData` com o conteúdo de cada evento (linhas `data:` unidas por
 * "\n"). Comentários (`:`) e outros campos (`event:`, `id:`, `retry:`) são ignorados.
 */
export function createSseParser(onData: (data: string) => void): { push(chunk: string): void; end(): void } {
  let buffer = ""
  let dataLines: string[] = []

  const dispatch = () => {
    if (dataLines.length === 0) return
    const data = dataLines.join("\n")
    dataLines = []
    onData(data)
  }

  const handleLine = (line: string) => {
    if (line === "") return dispatch()
    if (line.startsWith(":")) return
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    if (field !== "data") return
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    dataLines.push(value)
  }

  return {
    push(chunk: string) {
      buffer += chunk
      // Fim de linha: \r\n, \n ou \r. Um \r no fim do pedaço pode ser metade de um \r\n: espera o próximo.
      let start = 0
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i]
        if (ch !== "\n" && ch !== "\r") continue
        if (ch === "\r" && i === buffer.length - 1) break
        handleLine(buffer.slice(start, i))
        if (ch === "\r" && buffer[i + 1] === "\n") i++
        start = i + 1
      }
      buffer = buffer.slice(start)
    },
    end() {
      const rest = buffer.replace(/\r$/, "")
      buffer = ""
      if (rest) handleLine(rest)
      dispatch()
    },
  }
}

function apiErrorMessage(json: any): string | null {
  const err = json?.error
  if (!err) return null
  if (typeof err === "string") return err
  return String(err.message || err.status || "Erro informado pelo provedor durante a resposta.")
}

/** Trecho novo de um evento do fluxo. */
export function extractDelta(format: StreamFormat, json: any): string {
  if (format === "gemini") {
    const parts = json?.candidates?.[0]?.content?.parts
    return Array.isArray(parts) ? parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("") : ""
  }
  const choice = json?.choices?.[0]
  const piece = choice?.delta?.content ?? choice?.message?.content ?? choice?.text
  return typeof piece === "string" ? piece : ""
}

/**
 * Raciocínio interno devolvido à parte por modelos que "pensam" antes de responder (Groq gpt-oss/qwen3:
 * `reasoning`; outros: `reasoning_content`). Só serve para diagnosticar resposta vazia: nunca é exibido.
 */
export function extractReasoning(format: StreamFormat, json: any): string {
  if (Array.isArray(json)) return json.map((item) => extractReasoning(format, item)).join("")
  if (format !== "openai") return ""
  const choice = json?.choices?.[0]
  const src = choice?.delta ?? choice?.message
  const piece = src?.reasoning ?? src?.reasoning_content
  return typeof piece === "string" ? piece : ""
}

/** Texto de uma resposta completa em JSON (sem streaming). O Gemini pode mandar uma lista de pedaços. */
export function extractFullText(format: StreamFormat, json: any): string {
  if (Array.isArray(json)) return json.map((item) => extractFullText(format, item)).join("")
  const message = apiErrorMessage(json)
  if (message) throw new StreamApiError(message)
  return extractDelta(format, json)
}

/**
 * Motivo do fim da resposta, igual para todos os provedores: "length" = bateu no limite de tamanho
 * (Gemini MAX_TOKENS, OpenAI/Groq "length"); "safety" = cortada por filtro do provedor
 * (SAFETY, RECITATION, PROHIBITED_CONTENT, content_filter…); "stop" = terminou normalmente.
 */
export type FinishReason = "stop" | "length" | "safety" | "other"

export function extractFinishReason(format: StreamFormat, json: any): FinishReason | null {
  if (Array.isArray(json)) {
    let last: FinishReason | null = null
    for (const item of json) last = extractFinishReason(format, item) ?? last
    return last
  }
  const raw =
    format === "gemini" ? json?.candidates?.[0]?.finishReason : json?.choices?.[0]?.finish_reason
  if (typeof raw !== "string" || !raw) return null
  const r = raw.toUpperCase()
  if (r === "STOP" || r === "END_TURN" || r === "TOOL_CALLS" || r === "FUNCTION_CALL") return "stop"
  if (r === "MAX_TOKENS" || r === "LENGTH") return "length"
  if (/SAFETY|RECITATION|PROHIBITED|BLOCKLIST|SPII|CONTENT_FILTER/.test(r)) return "safety"
  return "other"
}

function isPlainJson(contentType: string): boolean {
  return /\bjson\b/i.test(contentType) && !/event-stream/i.test(contentType)
}

/**
 * Lê a resposta (SSE ou JSON) e devolve o texto completo. `onDelta(acumulado)` é chamado a cada
 * trecho novo. Erros de rede e o Parar (AbortSignal do fetch) chegam como exceção do `read()`.
 */
export async function readLlmStream(
  resp: StreamResponseLike,
  format: StreamFormat,
  onDelta: (accumulated: string) => void,
  /** Chamado com o último motivo de fim informado pelo provedor (se houver). */
  onFinish?: (reason: FinishReason) => void,
  /** Chamado quando chega raciocínio interno (sem o texto, que não é exibido). */
  onReasoning?: () => void,
): Promise<string> {
  let finishReason: FinishReason | null = null
  const noteFinish = (json: any) => {
    const r = extractFinishReason(format, json)
    if (r) finishReason = r
  }
  const reportFinish = () => {
    if (finishReason && onFinish) onFinish(finishReason)
  }
  const contentType = resp.headers.get("content-type") || ""

  const fromFullBody = (raw: string): string => {
    const trimmed = raw.trim()
    if (!trimmed) return ""
    let json: any
    try {
      json = JSON.parse(trimmed)
    } catch {
      return ""
    }
    const text = extractFullText(format, json)
    noteFinish(json)
    if (onReasoning && extractReasoning(format, json)) onReasoning()
    if (text) onDelta(text)
    return text
  }

  if (!resp.body || typeof resp.body.getReader !== "function" || isPlainJson(contentType)) {
    const text = fromFullBody(await resp.text())
    reportFinish()
    return text
  }

  let accumulated = ""
  let finished = false
  let raw = "" // guardado só para o caso de o "fluxo" ser, na verdade, um JSON inteiro
  const parser = createSseParser((data) => {
    if (finished) return
    if (data.trim() === "[DONE]") {
      finished = true
      return
    }
    let json: any
    try {
      json = JSON.parse(data)
    } catch {
      return // evento que não é JSON (keep-alive de alguns provedores)
    }
    const message = apiErrorMessage(json)
    if (message) throw new StreamApiError(message)
    noteFinish(json)
    if (onReasoning && extractReasoning(format, json)) onReasoning()
    const piece = extractDelta(format, json)
    if (piece) {
      accumulated += piece
      onDelta(accumulated)
    }
  })

  const reader = resp.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let drained = false
  try {
    while (!finished) {
      const { value, done } = await reader.read()
      if (done) {
        drained = true
        break
      }
      const text = decoder.decode(value, { stream: true })
      if (!accumulated && raw.length < 2_000_000) raw += text
      parser.push(text)
    }
    const tail = decoder.decode()
    if (!accumulated) raw += tail
    parser.push(tail)
    parser.end()
  } finally {
    // Saiu antes do fim ([DONE], erro do provedor ou falha): libera a conexão
    if (!drained) void reader.cancel().catch(() => {})
  }

  const result = accumulated || fromFullBody(raw)
  reportFinish()
  return result
}
