import test, { describe } from "node:test"
import assert from "node:assert"
import {
  LEAN_CONTEXT_BUDGET,
  WIDE_CONTEXT_BUDGET,
  autoAdjustNote,
  computeAdjustedGroqParams,
  contextBudgetFor,
  defaultMaxTokens,
  describeGroqRateLimit,
  describeMaxTokensHint,
  geminiThinkingBudget,
  parseGroqRateLimitError,
  parseMaxTokensInput,
  resolveTokenLimits,
  shrinkContextBudget,
} from "./ai-chat-limits"
import { readCustomMaxTokens, writeCustomMaxTokens } from "./ai-chat-settings"

// Mensagens sintéticas no formato do Groq (modelo e organização fictícios)
const OTPM_MSG =
  "Request too large for model `modelo-teste-27b` in organization `org_teste` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 1394. The request's expected output tokens exceed the enforced limit; reduce max_tokens (or the request's expected output) and try again."
const TPM_TOO_LARGE_MSG =
  "Request too large for model `modelo-teste-120b` in organization `org_teste` service tier `on_demand` on tokens per minute (TPM): Limit 6000, Requested 12500, please reduce your message size and try again."
const TPM_WINDOW_MSG =
  "Rate limit reached for model `modelo-teste-120b` in organization `org_teste` service tier `on_demand` on tokens per minute (TPM): Limit 6000, Used 5939, Requested 1200. Please try again in 11.39s."
const RPM_MSG =
  "Rate limit reached for model `modelo-teste-27b` in organization `org_teste` service tier `on_demand` on requests per minute (RPM): Limit 30, Used 30, Requested 1. Please try again in 2s."
const TPD_MSG =
  "Rate limit reached for model `modelo-teste-120b` in organization `org_teste` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 199500, Requested 3000. Please try again in 26m3.2s."
const RPD_MSG =
  "Rate limit reached for model `modelo-teste-27b` in organization `org_teste` service tier `on_demand` on requests per day (RPD): Limit 1000, Used 1000, Requested 1. Please try again in 1h2m."

describe("limites padrão por provedor", () => {
  test("Gemini 8.192, OpenAI/custom 4.096 (inalterados) e Groq 900", () => {
    assert.strictEqual(defaultMaxTokens("gemini"), 8192)
    assert.strictEqual(defaultMaxTokens("openai"), 4096)
    assert.strictEqual(defaultMaxTokens("custom"), 4096)
    assert.strictEqual(defaultMaxTokens("groq"), 900)
  })

  test("orçamento amplo segue igual ao de antes (14.000 nas top 2 + 4.500 nas demais)", () => {
    assert.strictEqual(WIDE_CONTEXT_BUDGET.topPrimary, 14000)
    assert.strictEqual(WIDE_CONTEXT_BUDGET.midPrimary, 4500)
    assert.strictEqual(WIDE_CONTEXT_BUDGET.currentPage, 14000)
    assert.strictEqual(WIDE_CONTEXT_BUDGET.total, 54000)
    assert.strictEqual(LEAN_CONTEXT_BUDGET.total, 16000)
  })
})

describe("parseMaxTokensInput", () => {
  test("vazio ou só espaços = Automático (null)", () => {
    assert.strictEqual(parseMaxTokensInput(""), null)
    assert.strictEqual(parseMaxTokensInput("   "), null)
  })
  test("número válido", () => {
    assert.strictEqual(parseMaxTokensInput("4096"), 4096)
    assert.strictEqual(parseMaxTokensInput("4.096"), 4096)
    assert.strictEqual(parseMaxTokensInput("1500.6"), 1501)
  })
  test("faixa segura [256, 32768]", () => {
    assert.strictEqual(parseMaxTokensInput("100"), 256)
    assert.strictEqual(parseMaxTokensInput("99999"), 32768)
  })
  test("inválido, zero ou negativo = null", () => {
    assert.strictEqual(parseMaxTokensInput("abc"), null)
    assert.strictEqual(parseMaxTokensInput("0"), null)
    assert.strictEqual(parseMaxTokensInput("-50"), null)
    assert.strictEqual(parseMaxTokensInput(Number.NaN), null)
  })
})

describe("resolveTokenLimits", () => {
  test("Automático: padrões por provedor; Groq com contexto enxuto", () => {
    const g = resolveTokenLimits("gemini", "gemini-2.5-flash", null)
    assert.deepStrictEqual(g, { maxTokens: 8192, thinkingBudget: 2048, contextProfile: "wide", custom: false })
    assert.strictEqual(resolveTokenLimits("openai", "gpt-teste", null).maxTokens, 4096)
    assert.strictEqual(resolveTokenLimits("custom", "llama-local", null).maxTokens, 4096)
    const q = resolveTokenLimits("groq", "modelo-teste", null)
    assert.strictEqual(q.maxTokens, 900)
    assert.strictEqual(q.contextProfile, "lean")
    assert.strictEqual(q.thinkingBudget, null)
  })

  test("limite manual sobrescreve em todos os provedores", () => {
    assert.strictEqual(resolveTokenLimits("openai", "gpt-teste", 2048).maxTokens, 2048)
    assert.strictEqual(resolveTokenLimits("custom", "llama-local", 16384).maxTokens, 16384)
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.0-flash", 1024).maxTokens, 1024)
    assert.strictEqual(resolveTokenLimits("openai", "gpt-teste", 2048).custom, true)
  })

  test("Groq: acima de 1.000 manual destrava o contexto amplo; até 1.000 continua enxuto", () => {
    assert.strictEqual(resolveTokenLimits("groq", "modelo-teste", 4096).contextProfile, "wide")
    assert.strictEqual(resolveTokenLimits("groq", "modelo-teste", 1000).contextProfile, "lean")
    assert.strictEqual(resolveTokenLimits("groq", "modelo-teste", 512).contextProfile, "lean")
  })

  test("Gemini 2.5: raciocínio nunca passa da metade do teto efetivo", () => {
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.5-pro", 1024).thinkingBudget, 512)
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.5-flash", 3000).thinkingBudget, 1500)
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.5-flash", 32768).thinkingBudget, 2048)
    // abaixo de 512: Flash desliga (0); Pro não aceita 0 e o campo é omitido (null)
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.5-flash", 300).thinkingBudget, 0)
    assert.strictEqual(resolveTokenLimits("gemini", "gemini-2.5-pro", 300).thinkingBudget, null)
    // Flash-Lite e outras gerações não recebem thinkingConfig
    assert.strictEqual(geminiThinkingBudget("gemini-2.5-flash-lite", 8192), null)
    assert.strictEqual(geminiThinkingBudget("gemini-2.0-flash", 8192), null)
  })
})

describe("parseGroqRateLimitError + computeAdjustedGroqParams", () => {
  test("OTPM real (Limit 1000, Requested 1394) → max_tokens 900", () => {
    const info = parseGroqRateLimitError(OTPM_MSG)!
    assert.strictEqual(info.kind, "otpm")
    assert.strictEqual(info.limit, 1000)
    assert.strictEqual(info.requested, 1394)
    const adj = computeAdjustedGroqParams({ info, maxTokens: 4096, contextChars: 20000, fixedChars: 8000 })
    assert.deepStrictEqual(adj, { kind: "output", maxTokens: 900, contextChars: null })
  })

  test("OTPM sem redução possível (já em 900) não tenta de novo", () => {
    const info = parseGroqRateLimitError(OTPM_MSG)!
    assert.strictEqual(computeAdjustedGroqParams({ info, maxTokens: 900, contextChars: 20000, fixedChars: 8000 }), null)
  })

  test("TPM (Limit 6000, Requested 12500) reduz o contexto", () => {
    const info = parseGroqRateLimitError(TPM_TOO_LARGE_MSG)!
    assert.strictEqual(info.kind, "tpm")
    assert.strictEqual(info.limit, 6000)
    assert.strictEqual(info.requested, 12500)
    const adj = computeAdjustedGroqParams({ info, maxTokens: 900, contextChars: 30000, fixedChars: 6000 })!
    assert.ok(adj, "deveria haver nova tentativa")
    assert.strictEqual(adj.kind, "context")
    assert.strictEqual(adj.maxTokens, 900)
    // (5400 - 900 - 2000) tokens × 3 = 7.500 caracteres (menor que o teto pela proporção)
    assert.strictEqual(adj.contextChars, 7500)
    assert.ok(adj.contextChars! < 30000)
  })

  test("TPM com teto de saída manual alto reduz os dois", () => {
    const info = parseGroqRateLimitError(TPM_TOO_LARGE_MSG)!
    const adj = computeAdjustedGroqParams({ info, maxTokens: 8000, contextChars: 30000, fixedChars: 3000 })!
    assert.strictEqual(adj.kind, "both")
    assert.ok(adj.maxTokens < 8000)
    assert.ok(adj.contextChars! > 0 && adj.contextChars! < 30000)
  })

  test("TPM com contexto já mínimo não tenta de novo", () => {
    const info = parseGroqRateLimitError(TPM_TOO_LARGE_MSG)!
    assert.strictEqual(computeAdjustedGroqParams({ info, maxTokens: 900, contextChars: 2000, fixedChars: 15000 }), null)
  })

  test("janela de TPM cheia (Used, Requested < Limit) não tenta de novo e pede espera", () => {
    const info = parseGroqRateLimitError(TPM_WINDOW_MSG)!
    assert.strictEqual(info.kind, "tpm")
    assert.strictEqual(info.retryAfterSec, 12)
    assert.strictEqual(computeAdjustedGroqParams({ info, maxTokens: 900, contextChars: 16000, fixedChars: 6000 }), null)
    assert.match(describeGroqRateLimit(info), /Aguarde cerca de 12 s/)
  })

  test("RPM, TPD e RPD não disparam nova tentativa e explicam o motivo", () => {
    for (const [msg, kind, re] of [
      [RPM_MSG, "rpm", /requisições por minuto/],
      [TPD_MSG, "tpd", /cota diária de tokens.*cerca de 27 min/],
      [RPD_MSG, "rpd", /cota diária de requisições/],
    ] as const) {
      const info = parseGroqRateLimitError(msg)!
      assert.strictEqual(info.kind, kind)
      assert.strictEqual(computeAdjustedGroqParams({ info, maxTokens: 4096, contextChars: 50000, fixedChars: 6000 }), null)
      assert.match(describeGroqRateLimit(info), re)
    }
  })

  test("mensagem que não é limite de uso devolve null", () => {
    assert.strictEqual(parseGroqRateLimitError("Invalid API Key"), null)
  })
})

describe("orçamento de contexto", () => {
  test("perfis por provedor e encolhimento proporcional", () => {
    assert.strictEqual(contextBudgetFor("wide").total, 54000)
    assert.strictEqual(contextBudgetFor("lean").total, 16000)
    const s = shrinkContextBudget(LEAN_CONTEXT_BUDGET, 7500)
    assert.strictEqual(s.total, 7500)
    assert.ok(s.currentPage <= 3750, "norma em tela no máximo metade do teto")
    assert.ok(s.topPrimary < LEAN_CONTEXT_BUDGET.topPrimary)
    // teto maior que o atual não amplia nada
    assert.deepStrictEqual(shrinkContextBudget(LEAN_CONTEXT_BUDGET, 99999), { ...LEAN_CONTEXT_BUDGET })
  })
})

describe("textos de apoio", () => {
  test("nota do campo mostra o automático do provedor ativo", () => {
    assert.match(describeMaxTokensHint("groq", null), /900 no Groq/)
    assert.match(describeMaxTokensHint("gemini", null), /8\.192 no Gemini/)
    assert.match(describeMaxTokensHint("openai", null), /4\.096 no OpenAI/)
    assert.match(describeMaxTokensHint("groq", 4096), /Usando 4\.096 tokens.*Dev Tier/)
  })
  test("nota discreta do auto-ajuste", () => {
    assert.match(autoAdjustNote("output"), /tamanho máximo da resposta/)
    assert.match(autoAdjustNote("context"), /texto das normas/)
    assert.match(autoAdjustNote("both"), /normas .* e o tamanho máximo/)
  })
})

describe("persistência do limite manual (só neste dispositivo)", () => {
  function memoryStore() {
    const data = new Map<string, string>()
    return {
      data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
  }
  test("valor válido grava; vazio apaga a chave (Automático)", () => {
    const store = memoryStore()
    assert.strictEqual(writeCustomMaxTokens("100", store), 256)
    assert.strictEqual(store.data.get("mprj_ai_max_tokens"), "256")
    assert.strictEqual(readCustomMaxTokens(store), 256)
    assert.strictEqual(writeCustomMaxTokens("", store), null)
    assert.strictEqual(store.data.has("mprj_ai_max_tokens"), false)
    assert.strictEqual(readCustomMaxTokens(store), null)
  })
})
