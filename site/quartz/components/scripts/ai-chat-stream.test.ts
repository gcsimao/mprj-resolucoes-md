import test, { describe } from "node:test"
import assert from "node:assert"
import {
  StreamApiError,
  createSseParser,
  extractFinishReason,
  extractFullText,
  readLlmStream,
  type StreamResponseLike,
} from "./ai-chat-stream"

// Respostas sintéticas (nenhuma chave, nenhum dado real).
const enc = new TextEncoder()

function fakeResponse(chunks: (string | Uint8Array)[], contentType = "text/event-stream"): StreamResponseLike {
  const bytes = chunks.map((c) => (typeof c === "string" ? enc.encode(c) : c))
  return {
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const b of bytes) controller.enqueue(b)
        controller.close()
      },
    }),
    text: async () => new TextDecoder().decode(Buffer.concat(bytes.map((b) => Buffer.from(b)))),
  }
}

/** Corta o texto em pedaços de `size` BYTES (pode partir caracteres acentuados ao meio). */
function byteChunks(text: string, size: number): Uint8Array[] {
  const all = enc.encode(text)
  const out: Uint8Array[] = []
  for (let i = 0; i < all.length; i += size) out.push(all.slice(i, i + size))
  return out
}

const geminiEvent = (text: string) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`
const openaiEvent = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`

describe("leitor de SSE", () => {
  test("junta linhas data: de um evento e ignora comentários e outros campos", () => {
    const got: string[] = []
    const p = createSseParser((d) => got.push(d))
    p.push(": keep-alive\nevent: message\nid: 1\ndata: a\ndata: b\n\ndata:c\n\n")
    p.end()
    assert.deepStrictEqual(got, ["a\nb", "c"])
  })

  test("pedaços cortados no meio de 'data:' e de \\r\\n", () => {
    const got: string[] = []
    const p = createSseParser((d) => got.push(d))
    for (const piece of ["da", "ta: um", "\r", "\n\r", "\nda", "ta: dois\r\n", "\r\n"]) p.push(piece)
    p.end()
    assert.deepStrictEqual(got, ["um", "dois"])
  })

  test("último evento sem linha em branco é entregue no fim", () => {
    const got: string[] = []
    const p = createSseParser((d) => got.push(d))
    p.push("data: final")
    p.end()
    assert.deepStrictEqual(got, ["final"])
  })
})

describe("streaming por provedor", () => {
  test("Gemini: acumula candidates[0].content.parts[].text com eventos fragmentados", async () => {
    const stream = geminiEvent("Olá, ") + geminiEvent("art. 5º ") + `data: {"usageMetadata":{"totalTokenCount":9}}\r\n\r\n` + geminiEvent("fim.")
    const deltas: string[] = []
    const text = await readLlmStream(fakeResponse(byteChunks(stream, 7)), "gemini", (t) => deltas.push(t))
    assert.strictEqual(text, "Olá, art. 5º fim.")
    assert.deepStrictEqual(deltas, ["Olá, ", "Olá, art. 5º ", "Olá, art. 5º fim."])
  })

  test("OpenAI/Groq: lê choices[0].delta.content até [DONE] e ignora o que vem depois", async () => {
    const stream =
      `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n` +
      openaiEvent("Resposta ") +
      openaiEvent("parcial.") +
      "data: [DONE]\n\n" +
      openaiEvent(" ignorado")
    const text = await readLlmStream(fakeResponse(byteChunks(stream, 5)), "openai", () => {})
    assert.strictEqual(text, "Resposta parcial.")
  })

  test("UTF-8 dividido entre pedaços (ç, ã, º, emoji) não vira lixo", async () => {
    const phrase = "Ação civil pública — 3º grau, atenção ✅"
    const stream = openaiEvent(phrase) + "data: [DONE]\n\n"
    for (const size of [1, 2, 3]) {
      const text = await readLlmStream(fakeResponse(byteChunks(stream, size)), "openai", () => {})
      assert.strictEqual(text, phrase, `pedaços de ${size} byte(s)`)
    }
  })

  test("erro enviado no meio do fluxo vira StreamApiError", async () => {
    const stream = openaiEvent("Começo") + `data: {"error":{"message":"Limite de uso atingido"}}\n\n`
    await assert.rejects(
      readLlmStream(fakeResponse([stream]), "openai", () => {}),
      (err: unknown) => err instanceof StreamApiError && err.message === "Limite de uso atingido",
    )
  })
})

describe("fallback sem streaming", () => {
  test("Content-Type application/json (custom sem SSE): resposta inteira", async () => {
    const body = JSON.stringify({ choices: [{ message: { content: "Resposta completa." } }] })
    const deltas: string[] = []
    const text = await readLlmStream(fakeResponse(byteChunks(body, 4), "application/json; charset=utf-8"), "openai", (t) =>
      deltas.push(t),
    )
    assert.strictEqual(text, "Resposta completa.")
    assert.deepStrictEqual(deltas, ["Resposta completa."])
  })

  test("sem corpo legível: usa text()", async () => {
    const resp: StreamResponseLike = {
      headers: { get: () => null },
      body: null,
      text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: "Sem fluxo" }] } }] }),
    }
    assert.strictEqual(await readLlmStream(resp, "gemini", () => {}), "Sem fluxo")
  })

  test("JSON inteiro com content-type errado (text/plain) também é aproveitado", async () => {
    const body = JSON.stringify({ choices: [{ message: { content: "Veio em JSON" } }] })
    assert.strictEqual(await readLlmStream(fakeResponse([body], "text/plain"), "openai", () => {}), "Veio em JSON")
  })

  test("Gemini em lista de pedaços (streamGenerateContent sem alt=sse)", () => {
    const list = [
      { candidates: [{ content: { parts: [{ text: "Um " }] } }] },
      { candidates: [{ content: { parts: [{ text: "dois" }] } }] },
    ]
    assert.strictEqual(extractFullText("gemini", list), "Um dois")
  })

  test("resposta vazia devolve texto vazio (quem chama decide a mensagem de erro)", async () => {
    assert.strictEqual(await readLlmStream(fakeResponse([]), "openai", () => {}), "")
  })
})

describe("motivo do fim da resposta (corte por limite não pode ficar silencioso)", () => {
  test("Gemini MAX_TOKENS no último evento vira 'length'", async () => {
    const last = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "esse" }] }, finishReason: "MAX_TOKENS" }] })}\r\n\r\n`
    let reason: string | null = null
    const text = await readLlmStream(fakeResponse(byteChunks(geminiEvent("Na prática, ") + last, 9)), "gemini", () => {}, (r) => (reason = r))
    assert.strictEqual(text, "Na prática, esse")
    assert.strictEqual(reason, "length")
  })
  test("OpenAI/Groq finish_reason length vira 'length'; stop vira 'stop'", async () => {
    const cut = openaiEvent("Ofício nº") + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`
    let reason: string | null = null
    await readLlmStream(fakeResponse([cut]), "openai", () => {}, (r) => (reason = r))
    assert.strictEqual(reason, "length")
    const ok = openaiEvent("Fim.") + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`
    await readLlmStream(fakeResponse([ok]), "openai", () => {}, (r) => (reason = r))
    assert.strictEqual(reason, "stop")
  })
  test("filtro do provedor (SAFETY/RECITATION/content_filter) vira 'safety'", () => {
    assert.strictEqual(extractFinishReason("gemini", { candidates: [{ finishReason: "RECITATION" }] }), "safety")
    assert.strictEqual(extractFinishReason("gemini", { candidates: [{ finishReason: "SAFETY" }] }), "safety")
    assert.strictEqual(extractFinishReason("openai", { choices: [{ finish_reason: "content_filter" }] }), "safety")
    assert.strictEqual(extractFinishReason("openai", { choices: [{ delta: { content: "x" } }] }), null)
  })
  test("resposta em JSON (sem SSE), inclusive lista de pedaços do Gemini, também informa o motivo", async () => {
    const body = JSON.stringify([
      { candidates: [{ content: { parts: [{ text: "a" }] } }] },
      { candidates: [{ content: { parts: [{ text: "b" }] }, finishReason: "MAX_TOKENS" }] },
    ])
    let reason: string | null = null
    const text = await readLlmStream(fakeResponse([body], "application/json"), "gemini", () => {}, (r) => (reason = r))
    assert.strictEqual(text, "ab")
    assert.strictEqual(reason, "length")
  })
  test("sem motivo informado, onFinish não é chamado", async () => {
    let called = false
    await readLlmStream(fakeResponse([openaiEvent("x") + "data: [DONE]\n\n"]), "openai", () => {}, () => (called = true))
    assert.strictEqual(called, false)
  })
})
