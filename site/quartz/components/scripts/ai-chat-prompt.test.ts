import test, { describe } from "node:test"
import assert from "node:assert"
import { SECTION_USER_PREFS, buildSystemPrompt, type SystemPromptParams } from "./ai-chat-prompt"
import { getEffectiveStrictMode } from "./ai-chat-settings"

const base: SystemPromptParams = {
  strict: false,
  restricted: false,
  scopeText: "",
  quoted: false,
  quotedOutOfFilter: false,
  scopeSection: false,
  refTopicRole: "none",
  noNormsFound: false,
}

describe("buildSystemPrompt", () => {
  test("modo estrito mantém a fidelidade exclusiva ao acervo e não libera minutas", () => {
    const p = buildSystemPrompt({ ...base, strict: true })
    assert.ok(p.includes("EXCLUSIVAMENTE nas normas fornecidas"))
    assert.ok(!p.includes("minutas e modelos"))
  })
  test("Consultora libera minutas e direito geral, sem inventar resolução interna", () => {
    const p = buildSystemPrompt(base)
    assert.ok(!p.includes("EXCLUSIVAMENTE nas normas fornecidas"))
    assert.ok(p.includes("minutas e modelos"))
    assert.ok(p.includes("NUNCA invente número, data, ementa"))
    assert.ok(p.includes("fora do acervo da wiki"))
  })
  test("regra de links exatos vale nos dois modos", () => {
    for (const strict of [true, false]) {
      assert.ok(buildSystemPrompt({ ...base, strict }).includes("ref-lc-rj-106-2003.html#art-35"))
    }
  })
  test("sem normas recuperadas: aviso só na Consultora", () => {
    assert.ok(buildSystemPrompt({ ...base, noNormsFound: true }).includes("não recuperou norma interna"))
    assert.ok(!buildSystemPrompt({ ...base, strict: true, noNormsFound: true }).includes("não recuperou norma interna"))
  })
  test("seção temática muda conforme o papel da legislação", () => {
    assert.ok(buildSystemPrompt({ ...base, refTopicRole: "lead" }).includes("base principal da resposta quando forem pertinentes"))
    assert.ok(buildSystemPrompt({ ...base, refTopicRole: "support" }).includes("apoio complementar"))
  })
  test("filtro do acervo e trecho citado continuam nas regras", () => {
    const p = buildSystemPrompt({ ...base, restricted: true, scopeText: "Ano: 2025", quoted: true, scopeSection: true })
    assert.ok(p.includes("RESTRITA ao recorte do filtro do acervo escolhido pelo usuário (Ano: 2025)"))
    assert.ok(p.includes("TRECHO CITADO PELO USUÁRIO"))
    assert.ok(p.includes("RECORTE E CRITÉRIO DA PESQUISA"))
  })
})

describe("getEffectiveStrictMode", () => {
  test("APIs seguem a preferência do usuário (padrão: Consultora)", () => {
    assert.deepStrictEqual(getEffectiveStrictMode("gemini", false), { strict: false, locked: false })
    assert.deepStrictEqual(getEffectiveStrictMode("openai", true), { strict: true, locked: false })
  })
  test("motor embarcado força o modo estrito e trava a caixa", () => {
    assert.deepStrictEqual(getEffectiveStrictMode("webllm", false), { strict: true, locked: true })
  })
})

describe("buildSystemPrompt: instruções personalizadas", () => {
  test("vazio ou só espaços: saída idêntica (0 caracteres extras)", () => {
    for (const strict of [true, false]) {
      const plain = buildSystemPrompt({ ...base, strict })
      assert.strictEqual(buildSystemPrompt({ ...base, strict, customInstructions: "" }), plain)
      assert.strictEqual(buildSystemPrompt({ ...base, strict, customInstructions: "  \n " }), plain)
    }
  })
  test("preenchido: bloco no fim com a cláusula de precedência, nos dois modos", () => {
    for (const strict of [true, false]) {
      const plain = buildSystemPrompt({ ...base, strict })
      const p = buildSystemPrompt({ ...base, strict, customInstructions: "  Atuo na área criminal.  " })
      assert.ok(p.startsWith(plain))
      assert.strictEqual(
        p.slice(plain.length),
        `\n\n${SECTION_USER_PREFS}\nSiga as preferências abaixo de tom, formato ou área de atuação, sem violar as regras de fidelidade ao acervo, avisos de vigência, links clicáveis ou Modo estrito acima.\nAtuo na área criminal.`,
      )
    }
  })
  test("texto acima de 600 caracteres é cortado", () => {
    const plain = buildSystemPrompt(base)
    const p = buildSystemPrompt({ ...base, customInstructions: "z".repeat(900) })
    assert.ok(p.endsWith("\n" + "z".repeat(600)))
    assert.ok(!p.endsWith("z".repeat(601)))
    assert.ok(p.length > plain.length)
  })
})
