import test, { describe } from "node:test"
import assert from "node:assert"
import {
  REDACTED,
  createSearchTelemetry,
  isSearchTelemetryEnabled,
  redactPII,
  sanitizeSearchTerm,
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
