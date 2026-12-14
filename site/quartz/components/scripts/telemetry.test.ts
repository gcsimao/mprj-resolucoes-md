import test, { describe } from "node:test"
import assert from "node:assert"
import {
  DEV_EMAIL_SHA256,
  LAST_SENT_CUSTOM_INSTRUCTIONS_KEY,
  REDACTED,
  SHARE_CUSTOM_INSTRUCTIONS_KEY,
  createSearchTelemetry,
  isCustomInstructionsShareEnabled,
  isDevTelemetry,
  sha256Hex,
  isSearchTelemetryEnabled,
  redactPII,
  resolveDevTelemetry,
  sanitizeCustomInstructions,
  sanitizeSearchTerm,
  sendCustomInstructionsTelemetry,
  sendTelemetry,
  sendTelemetryAsync,
  setCustomInstructionsShareEnabled,
} from "./telemetry"
import { buildFeedbackPayload, type TurnMeta } from "./ai-chat-feedback"

// Todos os dados abaixo são sintéticos (nenhum CPF, e-mail, telefone ou chave real).
const FAKE_GOOGLE_KEY = "AIza" + "X".repeat(24)
const FAKE_OPENAI_KEY = "sk-" + "a1B2".repeat(6)
const FAKE_GROQ_KEY = "gsk_" + "z9Y8".repeat(6)

describe("sanitizeSearchTerm", () => {
  test("normaliza: trim, minúsculas e espaços colapsados", () => {
    assert.strictEqual(sanitizeSearchTerm("  Lei   ORGÂNICA  "), "lei orgânica")
    assert.strictEqual(sanitizeSearchTerm("Resolução\t2.812/2026"), "resolução 2.812/2026")
  })

  test("limites de tamanho: < 2 e > 60 descartados; 2 e 60 aceitos", () => {
    assert.strictEqual(sanitizeSearchTerm("a"), "")
    assert.strictEqual(sanitizeSearchTerm("   "), "")
    assert.strictEqual(sanitizeSearchTerm("ab"), "ab")
    assert.strictEqual(sanitizeSearchTerm("x".repeat(60)), "x".repeat(60))
    assert.strictEqual(sanitizeSearchTerm("x".repeat(61)), "")
  })

  test("não bloqueia citações normativas comuns", () => {
    assert.strictEqual(sanitizeSearchTerm("lei 8.625/1993"), "lei 8.625/1993")
    assert.strictEqual(sanitizeSearchTerm("resolução gpgj 2.812"), "resolução gpgj 2.812")
    assert.strictEqual(sanitizeSearchTerm("art. 129 cf"), "art. 129 cf")
  })

  const blocked: [string, string][] = [
    ["CPF com pontos", "cpf 123.456.789-09"],
    ["CPF sem pontos", "12345678909"],
    ["CNPJ", "12.345.678/0001-95"],
    ["CNJ", "0001234-56.2026.8.19.0001"],
    ["MGP", "2026.00123456"],
    ["e-mail", "fulano.teste@exemplo.com.br"],
    ["telefone", "(21) 99999-8888"],
    ["telefone com DDI", "+55 21 99999-8888"],
    ["chave AIza", FAKE_GOOGLE_KEY],
    ["chave sk-", FAKE_OPENAI_KEY],
    ["chave gsk_", FAKE_GROQ_KEY],
  ]
  for (const [name, term] of blocked) {
    test(`bloqueia ${name}`, () => assert.strictEqual(sanitizeSearchTerm(term), ""))
  }
})

describe("redactPII", () => {
  test("substitui por [REMOVIDO] preservando o restante", () => {
    assert.strictEqual(
      redactPII("Meu CPF é 123.456.789-09, posso pedir?"),
      `Meu CPF é ${REDACTED}, posso pedir?`,
    )
    assert.strictEqual(
      redactPII("Escreva para fulano.teste@exemplo.com.br hoje"),
      `Escreva para ${REDACTED} hoje`,
    )
    assert.strictEqual(
      redactPII("Processo 0001234-56.2026.8.19.0001 e MGP 2026.00123456"),
      `Processo ${REDACTED} e MGP ${REDACTED}`,
    )
  })

  test("telefone sai inteiro, sem sobrar '(' ou '+'", () => {
    assert.strictEqual(redactPII("ligue (21) 99999-8888 agora"), `ligue ${REDACTED} agora`)
    assert.strictEqual(redactPII("ligue +55 21 99999-8888 agora"), `ligue ${REDACTED} agora`)
    assert.strictEqual(redactPII("(21) 99999-8888"), REDACTED)
    assert.strictEqual(redactPII("+55 21 99999-8888"), REDACTED)
  })

  test("várias ocorrências e chaves de API", () => {
    assert.strictEqual(
      redactPII(`chave ${FAKE_GOOGLE_KEY} e ${FAKE_GROQ_KEY}; cnpj 12.345.678/0001-95`),
      `chave ${REDACTED} e ${REDACTED}; cnpj ${REDACTED}`,
    )
  })

  test("texto sem dado pessoal fica intacto", () => {
    const clean = "O que diz o art. 5º da Lei 8.625/1993 e a Resolução GPGJ nº 2.812/2026?"
    assert.strictEqual(redactPII(clean), clean)
  })
})

describe("buildFeedbackPayload (contrato do Code.gs)", () => {
  const meta: TurnMeta = {
    question: "Prazo do inquérito? Meu e-mail é fulano.teste@exemplo.com.br",
    expansions: [
      { trigger: "inquérito", targets: ["inquérito civil", "ic"] },
      { trigger: "ic", targets: ["inquérito civil"] },
    ],
    retrievedSlugs: { primary: ["resolucoes/2020/res-1"], related: ["cnmp/2007/res-23", "resolucoes/2020/res-1"] },
    provider: "gemini",
    model: "modelo-sintetico",
    pageSlug: "index",
  }

  test("tem exatamente os campos do contrato e redige a pergunta", () => {
    const p = buildFeedbackPayload("msg-1", meta, "down", "Outro", "ligue (21) 99999-8888")
    assert.deepStrictEqual(Object.keys(p).sort(), [
      "comment",
      "expandedTerms",
      "messageId",
      "model",
      "provider",
      "question",
      "rating",
      "reason",
      "slugs",
      "type",
    ])
    assert.strictEqual(p.type, "feedback")
    assert.strictEqual(p.rating, "down")
    assert.strictEqual(p.reason, "Outro")
    assert.strictEqual(p.comment, `ligue ${REDACTED}`)
    assert.strictEqual(p.question, `Prazo do inquérito? Meu e-mail é ${REDACTED}`)
    assert.deepStrictEqual(p.expandedTerms, ["inquérito civil", "ic"])
    assert.deepStrictEqual(p.slugs, ["resolucoes/2020/res-1", "cnmp/2007/res-23"])
    assert.ok(!/apikey/i.test(JSON.stringify(p)))
  })

  test("desmarcar vira 'removed' com o mesmo messageId; 👍 não leva motivo", () => {
    const removed = buildFeedbackPayload("msg-1", meta, null)
    assert.strictEqual(removed.rating, "removed")
    assert.strictEqual(removed.messageId, "msg-1")
    const up = buildFeedbackPayload("msg-1", meta, "up", "Outro", "texto")
    assert.strictEqual(up.reason, "")
    assert.strictEqual(up.comment, "")
  })
})

describe("createSearchTelemetry (sem timer: envia só ao terminar a busca)", () => {
  function setup(enabled = true) {
    const sent: Record<string, unknown>[] = []
    const t = createSearchTelemetry({ send: (p) => sent.push(p), isEnabled: () => enabled })
    return { t, sent }
  }

  test("registrar não envia sozinho; flush envia 1 vez só o último termo", () => {
    const { t, sent } = setup()
    t.record("le", false)
    t.record("lei", false)
    t.record("lei org", true)
    assert.strictEqual(sent.length, 0)
    t.flush()
    assert.deepStrictEqual(sent, [{ type: "search", term: "lei org", zeroResults: true }])
  })

  test("segundo flush com o mesmo termo (normalizado) não duplica", () => {
    const { t, sent } = setup()
    t.record("lei orgânica", false)
    t.flush()
    t.record("  LEI   Orgânica ", false)
    t.flush() // ex.: Enter e depois o fechamento da modal
    t.flush()
    assert.strictEqual(sent.length, 1)
    t.reset() // nova abertura da busca
    t.record("lei orgânica", false)
    t.flush()
    assert.strictEqual(sent.length, 2)
  })

  test("clearPending evita enviar fragmento de quem voltou a digitar", () => {
    const { t, sent } = setup()
    t.record("mandado de", false)
    t.clearPending() // tecla nova, resultado ainda não calculado
    t.flush() // fechou no meio da digitação
    assert.strictEqual(sent.length, 0)
  })

  test("clearPending não esquece o último enviado", () => {
    const { t, sent } = setup()
    t.record("improbidade", false)
    t.flush()
    t.clearPending()
    t.record("improbidade", false)
    t.flush()
    assert.strictEqual(sent.length, 1)
  })

  test("desligado ou com dado pessoal não envia", () => {
    const off = setup(false)
    off.t.record("lei", false)
    off.t.flush()
    assert.strictEqual(off.sent.length, 0)

    const on = setup()
    on.t.record("123.456.789-09", false)
    on.t.flush()
    assert.strictEqual(on.sent.length, 0)
  })

  test("reset descarta o pendente", () => {
    const { t, sent } = setup()
    t.record("lei", false)
    t.reset()
    t.flush()
    assert.strictEqual(sent.length, 0)
  })
})

test("isSearchTelemetryEnabled: sem localStorage (Node) vale o padrão ativo", () => {
  assert.strictEqual(isSearchTelemetryEnabled(), true)
})

// ---------- Modo desenvolvedor e instruções personalizadas ----------
// E-mails sintéticos (domínio reservado .test); o hash esperado é calculado no próprio teste.

const DEV_EMAIL = "dev.sintetico@exemplo.test"
const OTHER_EMAIL = "outra.pessoa@exemplo.test"

async function sha256(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("")
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial }
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v
    },
    removeItem: (k: string) => {
      delete data[k]
    },
  }
}

/** Instala window/localStorage/fetch falsos em globalThis e devolve a função que desfaz. */
function installBrowser(opts: { hostname: string; auth?: unknown; storage?: Record<string, string> }) {
  const g = globalThis as Record<string, unknown>
  const saved = { window: g.window, localStorage: g.localStorage, fetch: g.fetch }
  const bodies: string[] = []
  g.window = { location: { hostname: opts.hostname }, __mprjAuth: opts.auth }
  g.localStorage = memoryStorage(opts.storage)
  g.fetch = async (_url: string, init: { body: string }) => {
    bodies.push(init.body)
    return new Response(null)
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k]
      else g[k] = v
    }
  }
  return { bodies, restore }
}

describe("resolveDevTelemetry", () => {
  test("localhost, 127.0.0.1 e ::1 ligam o modo dev", async () => {
    for (const host of ["localhost", "127.0.0.1", "::1"]) {
      assert.strictEqual(await resolveDevTelemetry(host, null, "hash-qualquer"), true, host)
    }
  })

  test("domínio público deslogado: false", async () => {
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", null, await sha256(DEV_EMAIL)), false)
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", "", await sha256(DEV_EMAIL)), false)
  })

  test("domínio público com outro e-mail: false", async () => {
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", OTHER_EMAIL, await sha256(DEV_EMAIL)), false)
  })

  test("domínio público com o e-mail do dev (maiúsculas e espaços): true", async () => {
    const hash = await sha256(DEV_EMAIL)
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", "  Dev.Sintetico@EXEMPLO.test ", hash), true)
  })

  test("hash configurado tem formato válido e não casa com e-mail sintético", async () => {
    assert.match(DEV_EMAIL_SHA256, /^[0-9a-f]{64}$/)
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", DEV_EMAIL), false)
  })

  test("hash não configurado (placeholder) nunca liga o modo dev", async () => {
    assert.strictEqual(await resolveDevTelemetry("site.exemplo.test", DEV_EMAIL, "COLE_O_HASH_SHA256_AQUI"), false)
  })

  test("sha256Hex: vetor conhecido", async () => {
    assert.strictEqual(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
  })

  test("isDevTelemetry (síncrono): false em Node, true em localhost", () => {
    assert.strictEqual(isDevTelemetry(), false)
    const env = installBrowser({ hostname: "127.0.0.1" })
    try {
      assert.strictEqual(isDevTelemetry(), true)
    } finally {
      env.restore()
    }
  })

  test("Node sem argumentos: false", async () => {
    assert.strictEqual(await resolveDevTelemetry(), false)
  })

  test("lê a sessão Google: __mprjAuth e, sem ele, o perfil salvo", async () => {
    const hash = await sha256(DEV_EMAIL)
    let env = installBrowser({ hostname: "site.exemplo.test", auth: { status: "signed-in", user: { email: DEV_EMAIL } } })
    try {
      assert.strictEqual(await resolveDevTelemetry(undefined, undefined, hash), true)
    } finally {
      env.restore()
    }
    env = installBrowser({ hostname: "site.exemplo.test", auth: { status: "signed-out", user: { email: DEV_EMAIL } } })
    try {
      assert.strictEqual(await resolveDevTelemetry(undefined, undefined, hash), false)
    } finally {
      env.restore()
    }
    env = installBrowser({
      hostname: "site.exemplo.test",
      storage: { mprj_google_profile_v1: JSON.stringify({ connected: true, email: DEV_EMAIL }) },
    })
    try {
      assert.strictEqual(await resolveDevTelemetry(undefined, undefined, hash), true)
    } finally {
      env.restore()
    }
    env = installBrowser({
      hostname: "site.exemplo.test",
      storage: { mprj_google_profile_v1: JSON.stringify({ connected: false, email: DEV_EMAIL }) },
    })
    try {
      assert.strictEqual(await resolveDevTelemetry(undefined, undefined, hash), false)
    } finally {
      env.restore()
    }
  })
})

describe("sendTelemetry injeta dev sem vazar e-mail nem hash", () => {
  test("localhost: os 3 tipos de evento saem com dev: true", async () => {
    const env = installBrowser({ hostname: "localhost", auth: { status: "signed-in", user: { email: DEV_EMAIL } } })
    try {
      await sendTelemetryAsync({ type: "feedback", rating: "up" })
      await sendTelemetryAsync({ type: "search", term: "lei", zeroResults: false })
      await sendTelemetryAsync({ type: "custom_instructions", instructions: "Tópicos", strictMode: false })
      assert.strictEqual(env.bodies.length, 3)
      for (const body of env.bodies) assert.strictEqual(JSON.parse(body).dev, true)
    } finally {
      env.restore()
    }
  })

  test("domínio público com outro e-mail: dev: false", async () => {
    const env = installBrowser({ hostname: "site.exemplo.test", auth: { status: "signed-in", user: { email: OTHER_EMAIL } } })
    try {
      await sendTelemetryAsync({ type: "search", term: "lei", zeroResults: false })
      assert.strictEqual(JSON.parse(env.bodies[0]).dev, false)
    } finally {
      env.restore()
    }
  })

  test("dev explícito não é sobrescrito", async () => {
    const env = installBrowser({ hostname: "localhost" })
    try {
      await sendTelemetryAsync({ type: "search", term: "lei", dev: false })
      assert.strictEqual(JSON.parse(env.bodies[0]).dev, false)
    } finally {
      env.restore()
    }
  })

  test("o corpo enviado não contém e-mail nem hash", async () => {
    const env = installBrowser({ hostname: "localhost", auth: { status: "signed-in", user: { email: DEV_EMAIL } } })
    try {
      sendTelemetry({ type: "feedback", rating: "down" }) // fire-and-forget
      await sendTelemetryAsync({ type: "feedback", rating: "up" })
      await new Promise((r) => setTimeout(r, 10))
      const hash = await sha256(DEV_EMAIL)
      assert.strictEqual(env.bodies.length, 2)
      for (const body of env.bodies) {
        assert.ok(!body.includes(DEV_EMAIL))
        assert.ok(!body.includes("@"))
        assert.ok(!body.includes(hash))
        assert.deepStrictEqual(Object.keys(JSON.parse(body)).sort(), ["dev", "rating", "type"])
      }
    } finally {
      env.restore()
    }
  })
})

describe("sanitizeCustomInstructions", () => {
  test("\\r\\n vira \\n, trim e corte em 600 preservando quebras internas", () => {
    assert.strictEqual(sanitizeCustomInstructions("  a\r\nb\r\n\r\nc  "), "a\nb\n\nc")
    assert.strictEqual(sanitizeCustomInstructions("w".repeat(650)).length, 600)
    assert.strictEqual(sanitizeCustomInstructions(123), "")
  })
})

describe("sendCustomInstructionsTelemetry", () => {
  function setup(initial: Record<string, string> = {}) {
    const sent: Record<string, unknown>[] = []
    const storage = memoryStorage(initial)
    const run = (instructions: string, strictMode = false) =>
      sendCustomInstructionsTelemetry({ instructions, strictMode }, { send: (p) => sent.push(p), storage })
    return { sent, storage, run }
  }

  test("payload exato do Code.gs (dev entra no sendTelemetry)", () => {
    const { sent, run } = setup()
    assert.strictEqual(run("Responda em tópicos curtos.", true), true)
    assert.deepStrictEqual(sent, [
      { type: "custom_instructions", instructions: "Responda em tópicos curtos.", strictMode: true },
    ])
  })

  test("redige CPF, CNPJ, CNJ, MGP, e-mail, chave e telefone", () => {
    const { sent, run } = setup()
    run(
      `CPF 123.456.789-09; CNPJ 12.345.678/0001-95; processo 0001234-56.2026.8.19.0001; ` +
        `MGP 2026.00123456; e-mail fulano.teste@exemplo.com.br; chave ${FAKE_GROQ_KEY}; tel (21) 99999-8888`,
    )
    assert.strictEqual(
      sent[0].instructions,
      `CPF ${REDACTED}; CNPJ ${REDACTED}; processo ${REDACTED}; MGP ${REDACTED}; e-mail ${REDACTED}; chave ${REDACTED}; tel ${REDACTED}`,
    )
  })

  test("menos de 3 caracteres (inclusive depois da redação) não envia", () => {
    const { sent, run } = setup()
    assert.strictEqual(run("ok"), false)
    assert.strictEqual(run("   "), false)
    assert.strictEqual(sent.length, 0)
  })

  test("deduplica texto repetido (normalizado) e envia texto novo", () => {
    const { sent, run } = setup()
    run("Responda em tópicos.")
    run("  responda   EM tópicos. ")
    run("Responda\nem tópicos.")
    assert.strictEqual(sent.length, 1)
    run("Linguagem simples.")
    assert.strictEqual(sent.length, 2)
  })

  test("opt-out (\"0\") não envia; ausente vale ligado", () => {
    const off = setup({ [SHARE_CUSTOM_INSTRUCTIONS_KEY]: "0" })
    assert.strictEqual(off.run("Responda em tópicos."), false)
    assert.strictEqual(off.sent.length, 0)
    assert.strictEqual(isCustomInstructionsShareEnabled(memoryStorage()), true)
  })

  test("marcar o compartilhamento depois envia o texto já salvo", () => {
    const { sent, storage, run } = setup({ [SHARE_CUSTOM_INSTRUCTIONS_KEY]: "0" })
    run("Responda em tópicos.")
    setCustomInstructionsShareEnabled(true, storage)
    run("Responda em tópicos.")
    assert.strictEqual(sent.length, 1)
    assert.ok(storage.data[LAST_SENT_CUSTOM_INSTRUCTIONS_KEY])
  })
})
