import test, { describe } from "node:test"
import assert from "node:assert"
import {
  articleLabelFromAnchorId,
  articleLabelFromText,
  citationUrl,
  formatCitationHtml,
  formatCitationText,
  shortReference,
} from "./reading-citation"

// Endereço e textos sintéticos.
const URL_BASE = "http://localhost:8080/resolucoes/2026/res-exemplo"

describe("rótulo do artigo", () => {
  test("âncora da Legislação Estruturante", () => {
    assert.strictEqual(articleLabelFromAnchorId("art-129"), "art. 129")
    assert.strictEqual(articleLabelFromAnchorId("art-5"), "art. 5º")
    assert.strictEqual(articleLabelFromAnchorId("art-130-a"), "art. 130-A")
    assert.strictEqual(articleLabelFromAnchorId("adct-art-5"), "ADCT, art. 5º")
  })

  test("âncora que não é de artigo: null", () => {
    assert.strictEqual(articleLabelFromAnchorId("nota-titulo"), null)
    assert.strictEqual(articleLabelFromAnchorId("art-"), null)
    assert.strictEqual(articleLabelFromAnchorId(""), null)
    assert.strictEqual(articleLabelFromAnchorId(null), null)
  })

  test("texto que começa por 'Art. X'", () => {
    assert.strictEqual(articleLabelFromText("Art. 3º Fica criado o grupo."), "art. 3º")
    assert.strictEqual(articleLabelFromText("  Art. 12. O prazo é de dez dias."), "art. 12")
    assert.strictEqual(articleLabelFromText("Art. 5º-A  Texto incluído."), "art. 5º-A")
    assert.strictEqual(articleLabelFromText("Art. 1.035. Texto."), "art. 1035")
    assert.strictEqual(articleLabelFromText("Art 10 Texto sem ponto."), "art. 10")
  })

  test("sem artigo claro no início: omite (não inventa)", () => {
    assert.strictEqual(articleLabelFromText("§ 1º O prazo do art. 3º é de dez dias."), null)
    assert.strictEqual(articleLabelFromText("O relatório citado no Art. 2º"), null)
    assert.strictEqual(articleLabelFromText("Arte e cultura"), null)
    assert.strictEqual(articleLabelFromText(""), null)
    assert.strictEqual(articleLabelFromText(null), null)
  })
})

describe("referência curta", () => {
  test("resolução usa o título inteiro", () => {
    assert.strictEqual(shortReference("Resolução GPGJ nº 2.814/2026", false), "Resolução GPGJ nº 2.814/2026")
  })

  test("lei usa só o apelido antes do travessão", () => {
    assert.strictEqual(shortReference("CF/88 — Constituição da República Federativa do Brasil", true), "CF/88")
    assert.strictEqual(shortReference("Lei Exemplo sem travessão", true), "Lei Exemplo sem travessão")
  })
})

describe("citação em texto plano", () => {
  test("sem artigo", () => {
    assert.strictEqual(
      formatCitationText({ quote: "Texto selecionado", reference: "Resolução GPGJ nº 2.814/2026", url: URL_BASE }),
      "“Texto selecionado” (Resolução GPGJ nº 2.814/2026)",
    )
  })

  test("com artigo", () => {
    assert.strictEqual(
      formatCitationText({ quote: "Texto selecionado", reference: "CF/88", articleLabel: "art. 129", url: URL_BASE }),
      "“Texto selecionado” (CF/88, art. 129)",
    )
  })

  test("quebras de linha e espaços do trecho são colapsados", () => {
    assert.strictEqual(
      formatCitationText({ quote: "  linha um\n\nlinha  dois ", reference: "Norma X", url: URL_BASE }),
      "“linha um linha dois” (Norma X)",
    )
  })
})

describe("citação em HTML", () => {
  test("referência vira link para a norma; com âncora quando há artigo na página", () => {
    const html = formatCitationHtml({
      quote: "Texto selecionado",
      reference: "CF/88",
      articleLabel: "art. 129",
      url: "http://localhost:8080/referencia-base/ref-cf-1988",
      articleAnchor: "art-129",
    })
    assert.strictEqual(
      html,
      '<span>“Texto selecionado” (<a href="http://localhost:8080/referencia-base/ref-cf-1988#art-129">CF/88, art. 129</a>)</span>',
    )
  })

  test("sem artigo: link sem âncora, mesmo que a URL atual tenha #", () => {
    assert.strictEqual(citationUrl({ url: `${URL_BASE}#outra-coisa` }), URL_BASE)
    const html = formatCitationHtml({ quote: "abc", reference: "Norma X", url: `${URL_BASE}#outra-coisa` })
    assert.ok(html.includes(`href="${URL_BASE}"`))
  })

  test("escapa HTML do trecho e da referência (nada de marcação injetada)", () => {
    const html = formatCitationHtml({
      quote: '<img src=x onerror="alert(1)"> & "aspas"',
      reference: "Norma <b>X</b>",
      url: 'http://localhost:8080/a"b',
    })
    assert.ok(!html.includes("<img"))
    assert.ok(!html.includes("<b>"))
    assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;aspas&quot;"))
    assert.ok(html.includes('href="http://localhost:8080/a&quot;b"'))
  })
})

describe("anchorIdFromArticleLabel (FEAT-026)", () => {
  test("rótulo do artigo vira o id da âncora", async () => {
    const { anchorIdFromArticleLabel } = await import("./reading-citation")
    assert.strictEqual(anchorIdFromArticleLabel("art. 8º"), "art-8")
    assert.strictEqual(anchorIdFromArticleLabel("art. 12"), "art-12")
    assert.strictEqual(anchorIdFromArticleLabel("art. 130-A"), "art-130-a")
    assert.strictEqual(anchorIdFromArticleLabel("ADCT, art. 5º"), null)
    assert.strictEqual(anchorIdFromArticleLabel("art. 0"), null)
    assert.strictEqual(anchorIdFromArticleLabel(""), null)
    assert.strictEqual(anchorIdFromArticleLabel(null), null)
  })

  test('"Art. 2º - A notícia" é o art. 2º, não o 2º-A', () => {
    assert.strictEqual(articleLabelFromText("Art. 2º - A notícia de fato é qualquer demanda."), "art. 2º")
    assert.strictEqual(articleLabelFromText("Art. 5º-A Texto incluído."), "art. 5º-A")
  })
})
