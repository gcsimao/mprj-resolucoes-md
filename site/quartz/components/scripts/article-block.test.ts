import test, { describe } from "node:test"
import assert from "node:assert"
import { clampQuote, collectArticleBlock, isBlockStop, normalizeBlockText, type BlockInfo } from "./article-block"

// Textos sintéticos (não copiados de norma real).
const p = (text: string, extra: Partial<BlockInfo> = {}): BlockInfo => ({
  tag: "p",
  hasArticleAnchor: false,
  hidden: false,
  text,
  ...extra,
})

describe("bloco completo do artigo", () => {
  test("caput + § + incisos, parando no próximo Art.", () => {
    const start = p("Art. 3º  Fica criado o Programa Exemplo.")
    const out = collectArticleBlock(start, [
      p("§ 1º O Programa terá:"),
      { tag: "ol", hasArticleAnchor: false, hidden: false, text: "I - objetivo A;\nII - objetivo B." },
      p("Parágrafo único. Disposição final."),
      p("Art. 4º Outro artigo.", { hasArticleAnchor: true }),
      p("§ 1º Não pode entrar."),
    ])
    assert.strictEqual(
      out,
      "Art. 3º Fica criado o Programa Exemplo.\n§ 1º O Programa terá:\nI - objetivo A;\nII - objetivo B.\nParágrafo único. Disposição final.",
    )
  })

  test("para em título estrutural, <hr> e <details>", () => {
    const start = p("Art. 10. Texto do caput.")
    for (const tag of ["h1", "h2", "h3", "h4", "hr", "details"]) {
      const out = collectArticleBlock(start, [p("§ 1º Primeiro."), { tag, hasArticleAnchor: false, hidden: false, text: "CAPÍTULO II" }, p("Depois.")])
      assert.strictEqual(out, "Art. 10. Texto do caput.\n§ 1º Primeiro.", tag)
    }
  })

  test("h5/h6 e outros elementos não encerram", () => {
    assert.strictEqual(isBlockStop({ tag: "h5", hasArticleAnchor: false }), false)
    assert.strictEqual(isBlockStop({ tag: "blockquote", hasArticleAnchor: false }), false)
    assert.strictEqual(isBlockStop({ tag: "UL", hasArticleAnchor: true }), true)
  })

  test("pula nós ocultos (Leitura Limpa) sem encerrar o bloco", () => {
    const out = collectArticleBlock(p("Art. 2º Caput vigente."), [
      p("§ 1º Redação antiga.", { hidden: true }),
      p("§ 1º Redação nova."),
    ])
    assert.strictEqual(out, "Art. 2º Caput vigente.\n§ 1º Redação nova.")
  })

  test("artigo sozinho até o fim do texto", () => {
    assert.strictEqual(collectArticleBlock(p("  Art. 99.   Último.  "), []), "Art. 99. Último.")
  })
})

describe("normalização e teto do trecho", () => {
  test("espaços colapsados, linhas vazias removidas, NBSP vira espaço", () => {
    assert.strictEqual(normalizeBlockText("a  b\n\n   \n  c\t d "), "a b\nc d")
  })

  test("abaixo do teto: inalterado", () => {
    assert.strictEqual(clampQuote("curto", 4000), "curto")
  })

  test("acima do teto: corta em palavra inteira com reticências limpas", () => {
    const long = "palavra ".repeat(1000).trim() // 7999 caracteres
    const out = clampQuote(long, 4000)
    assert.ok(out.length <= 4000)
    assert.ok(out.endsWith("palavra…"))
    assert.ok(!out.includes(" …"))
  })

  test("pontuação antes do corte não sobra antes das reticências", () => {
    assert.strictEqual(clampQuote("um dois, três quatro", 11), "um dois…")
  })
})
