import test, { describe } from "node:test"
import assert from "node:assert"
import {
  baseMime,
  canTranscribe,
  fileNameForMime,
  formatElapsed,
  mergeDictation,
  normalizeSiglas,
  pickRecorderMime,
  transcribeAudio,
  VoiceConfig,
} from "./ai-chat-voice"

// Dados 100% sintéticos: chave fictícia, áudio de mentira e respostas simuladas (nenhuma chamada real de rede).
const FAKE_KEY = "chave-ficticia-de-teste"
const AUDIO = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm;codecs=opus" })

interface Call {
  url: string
  init: RequestInit
}

function mockFetch(responses: Array<{ status: number; json?: unknown }>) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} })
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]
    return new Response(JSON.stringify(next.json ?? {}), { status: next.status })
  }
  return { calls, fetchImpl }
}

const cfg = (over: Partial<VoiceConfig>): VoiceConfig => ({
  provider: "openai",
  apiKey: FAKE_KEY,
  model: "modelo-de-teste",
  baseUrl: "https://api.openai.com/v1",
  ...over,
})

describe("normalizeSiglas", () => {
  test("junta siglas ditadas separadas", () => {
    assert.strictEqual(normalizeSiglas("resolução do mp rj sobre o tema"), "resolução do MPRJ sobre o tema")
    assert.strictEqual(normalizeSiglas("norma do cn mp"), "norma do CNMP")
    assert.strictEqual(normalizeSiglas("Gp Gj número dez"), "GPGJ número dez")
    assert.strictEqual(normalizeSiglas("m p r j e cnmp."), "MPRJ e CNMP.")
  })

  test("não mexe em palavras comuns", () => {
    const frase = "o campo do formulário cumpre o prazo"
    assert.strictEqual(normalizeSiglas(frase), frase)
    assert.strictEqual(normalizeSiglas("xmprj mprjx"), "xmprj mprjx")
  })
})

describe("mergeDictation", () => {
  test("preserva o texto já digitado", () => {
    assert.strictEqual(mergeDictation("Explique", "o artigo", "quinto"), "Explique o artigo quinto")
    assert.strictEqual(mergeDictation("Explique ", "o artigo", ""), "Explique o artigo")
  })

  test("caixa vazia ou ditado vazio", () => {
    assert.strictEqual(mergeDictation("", " olá ", ""), "olá")
    assert.strictEqual(mergeDictation("   ", "", "parcial"), "parcial")
    assert.strictEqual(mergeDictation("texto", "", ""), "texto")
  })
})

describe("formatElapsed", () => {
  test("minutos e segundos", () => {
    assert.strictEqual(formatElapsed(0), "0:00")
    assert.strictEqual(formatElapsed(4900), "0:04")
    assert.strictEqual(formatElapsed(65_000), "1:05")
    assert.strictEqual(formatElapsed(-10), "0:00")
  })
})

describe("formato da gravação", () => {
  test("escolhe o primeiro formato aceito", () => {
    assert.strictEqual(pickRecorderMime(() => true), "audio/webm;codecs=opus")
    assert.strictEqual(pickRecorderMime((m) => m === "audio/mp4"), "audio/mp4")
    assert.strictEqual(pickRecorderMime(() => false), "")
    assert.strictEqual(
      pickRecorderMime(() => {
        throw new Error("sem suporte")
      }),
      "",
    )
  })

  test("nome de arquivo e tipo base", () => {
    assert.strictEqual(baseMime("audio/webm;codecs=opus"), "audio/webm")
    assert.strictEqual(baseMime(""), "audio/webm")
    assert.strictEqual(fileNameForMime("audio/webm;codecs=opus"), "ditado.webm")
    assert.strictEqual(fileNameForMime("audio/mp4"), "ditado.m4a")
    assert.strictEqual(fileNameForMime("audio/ogg;codecs=opus"), "ditado.ogg")
  })
})

describe("canTranscribe", () => {
  test("exige chave (ou URL base no provedor próprio)", () => {
    assert.strictEqual(canTranscribe(cfg({ provider: "gemini" })), true)
    assert.strictEqual(canTranscribe(cfg({ provider: "gemini", apiKey: "" })), false)
    assert.strictEqual(canTranscribe(cfg({ provider: "gemini", model: "" })), false)
    assert.strictEqual(canTranscribe(cfg({ provider: "groq", apiKey: "" })), false)
    assert.strictEqual(canTranscribe(cfg({ provider: "openai" })), true)
    assert.strictEqual(canTranscribe(cfg({ provider: "custom", apiKey: "", baseUrl: "http://localhost:1234/v1" })), true)
    assert.strictEqual(canTranscribe(cfg({ provider: "custom", baseUrl: "" })), false)
    assert.strictEqual(canTranscribe(cfg({ provider: "outro" })), false)
  })
})

describe("transcribeAudio", () => {
  test("Gemini: chave no cabeçalho (nunca na URL), áudio em base64 e siglas normalizadas", async () => {
    const { calls, fetchImpl } = mockFetch([
      { status: 200, json: { candidates: [{ content: { parts: [{ text: " Regra do mp rj. " }] } }] } },
    ])
    const text = await transcribeAudio(AUDIO, cfg({ provider: "gemini", model: "gemini-teste" }), undefined, fetchImpl)
    assert.strictEqual(text, "Regra do MPRJ.")
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(
      calls[0].url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-teste:generateContent",
    )
    assert.ok(!calls[0].url.includes(FAKE_KEY))
    const headers = calls[0].init.headers as Record<string, string>
    assert.strictEqual(headers["x-goog-api-key"], FAKE_KEY)
    const body = JSON.parse(String(calls[0].init.body))
    const parts = body.contents[0].parts
    assert.match(parts[0].text, /Transcreva fielmente/)
    assert.deepStrictEqual(parts[1].inlineData, { mimeType: "audio/webm", data: "AQIDBA==" })
  })

  test("Groq: endpoint, modelo Whisper e idioma", async () => {
    const { calls, fetchImpl } = mockFetch([{ status: 200, json: { text: "texto ditado" } }])
    const text = await transcribeAudio(
      AUDIO,
      cfg({ provider: "groq", baseUrl: "https://api.groq.com/openai/v1" }),
      undefined,
      fetchImpl,
    )
    assert.strictEqual(text, "texto ditado")
    assert.strictEqual(calls[0].url, "https://api.groq.com/openai/v1/audio/transcriptions")
    assert.strictEqual((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${FAKE_KEY}`)
    const form = calls[0].init.body as FormData
    assert.strictEqual(form.get("model"), "whisper-large-v3-turbo")
    assert.strictEqual(form.get("language"), "pt")
    assert.strictEqual((form.get("file") as File).name, "ditado.webm")
  })

  test("OpenAI: tenta gpt-4o-mini-transcribe e cai para whisper-1", async () => {
    const { calls, fetchImpl } = mockFetch([{ status: 404 }, { status: 200, json: { text: "ok" } }])
    const text = await transcribeAudio(AUDIO, cfg({}), undefined, fetchImpl)
    assert.strictEqual(text, "ok")
    assert.strictEqual(calls.length, 2)
    assert.strictEqual((calls[0].init.body as FormData).get("model"), "gpt-4o-mini-transcribe")
    assert.strictEqual((calls[1].init.body as FormData).get("model"), "whisper-1")
  })

  test("provedor próprio sem chave: sem cabeçalho Authorization e sem barra dupla", async () => {
    const { calls, fetchImpl } = mockFetch([{ status: 200, json: { text: "ok" } }])
    await transcribeAudio(
      AUDIO,
      cfg({ provider: "custom", apiKey: "", baseUrl: "http://localhost:1234/v1/" }),
      undefined,
      fetchImpl,
    )
    assert.strictEqual(calls[0].url, "http://localhost:1234/v1/audio/transcriptions")
    assert.deepStrictEqual(calls[0].init.headers, {})
  })

  test("erros viram mensagem curta, sem a chave", async () => {
    const recusada = mockFetch([{ status: 401, json: { error: { message: `chave ${FAKE_KEY} inválida` } } }])
    await assert.rejects(transcribeAudio(AUDIO, cfg({}), undefined, recusada.fetchImpl), (err: Error) => {
      assert.match(err.message, /chave de API foi recusada/)
      assert.ok(!err.message.includes(FAKE_KEY))
      return true
    })
    assert.strictEqual(recusada.calls.length, 1) // 401 não tenta o segundo modelo

    const semRede = async () => {
      throw new TypeError("fetch failed")
    }
    await assert.rejects(transcribeAudio(AUDIO, cfg({ provider: "groq" }), undefined, semRede), /Falha de rede/)
  })
})
