import test, { describe } from "node:test"
import assert from "node:assert"
import {
  type AiRefIndex,
  asksForLaw,
  buildRefTerms,
  refStem,
  REF_ROLE_LIMITS,
  RESOLUTION_WEAK_SCORE,
  searchRefArticles,
  selectRefHits,
  stemCount,
  tokenCounts,
} from "./ai-chat-ref-search"

// Dados 100% sintéticos: diplomas e artigos inventados, no formato do ai-ref-index.json.

const toks = (text: string) => [...tokenCounts(text).keys()].sort().join(" ")

function makeIndex(): AiRefIndex {
  const slugs = ["ref-cf-1988", "ref-lc-rj-106-2003", "ref-lei-8625-1993", "ref-lei-9999-2020"]
  const secs = ["Título IV — Das funções essenciais", "Capítulo IV — Dos órgãos de execução", "Capítulo I — Disposições gerais"]
  const a: AiRefIndex["a"] = [
    [0, "art-129", 0, toks("São funções institucionais do Ministério Público: expedir notificações, requisitando informações e documentos para instruí-los")],
    [0, "art-5", 2, toks("Todos são iguais perante a lei, garantindo-se o direito à vida e à liberdade")],
    [0, "adct-art-2", 2, toks("O eleitorado definirá, através de plebiscito, a forma de governo")],
    [1, "art-35", 1, toks("Cabe ao Ministério Público requisitar documentos, informações e inspeções; requisição de perícias")],
    [1, "art-36", 1, toks("Cabe ao Ministério Público requisitar documentos a autoridades estaduais e municipais")],
    [1, "art-37", 1, toks("O Ministério Público pode requisitar documentos para instruir procedimentos")],
    [1, "art-58", 2, toks("São requisitos para ingresso na carreira do Ministério Público o diploma de bacharel")],
    [2, "art-26", 1, toks("O Ministério Público poderá requisitar informações, exames e documentos de autoridades")],
    [3, "art-6", 2, toks("Licitação para tratamento de resíduos sólidos e serviços de limpeza urbana ambiental")],
  ]
  return { version: 1, slugs, secs, a }
}

describe("refStem", () => {
  test("requisição casa com requisitar e requisitando (radical comum)", () => {
    assert.strictEqual(refStem("requisicao"), refStem("requisitar"))
    assert.strictEqual(refStem("requisitando"), "requisi")
    assert.strictEqual(refStem("requisitorio"), "requisi")
  })
  test("radical por prefixo cobre singular e plural", () => {
    assert.ok("documento".startsWith(refStem("documentos")))
  })
  test("'requisitos' (condições) não conta como 'requisitar'", () => {
    assert.strictEqual(stemCount(tokenCounts("são requisitos para ingresso"), "requisi"), 0)
    assert.strictEqual(stemCount(tokenCounts("pode requisitar e requisição"), "requisi"), 2)
  })
})

describe("buildRefTerms", () => {
  test("descarta palavras de pedido e de pergunta", () => {
    const stems = buildRefTerms("tem alguma norma que fala sobre requisitar documentos?").map((t) => t.stem)
    assert.deepStrictEqual(stems, ["requisi", "documen"])
  })
  test("verbo de poder vale o dobro e 'ofício' (documento pedido) não entra", () => {
    const terms = buildRefTerms("modelo de ofício de requisição de inspeção")
    assert.deepStrictEqual(terms.map((t) => [t.stem, t.weight]), [["requisi", 2], ["inspec", 2]])
  })
  test("exclui palavras do nome do diploma citado", () => {
    const stems = buildRefTerms("o ministério público pode requisitar?", { exclude: new Set(["ministerio", "publico"]) }).map((t) => t.stem)
    assert.deepStrictEqual(stems, ["requisi"])
  })
})

describe("searchRefArticles", () => {
  test("pergunta aberta acha o artigo do poder requisitório sem citar a lei", () => {
    const hits = searchRefArticles(makeIndex(), buildRefTerms("o MP pode requisitar documentos?"), { max: 5, perDiploma: 2 })
    const keys = hits.map((h) => `${h.id}#${h.anchor}`)
    assert.ok(keys.includes("ref-cf-1988#art-129"))
    assert.ok(keys.includes("ref-lei-8625-1993#art-26"))
    assert.ok(!keys.includes("ref-lc-rj-106-2003#art-58"), "requisitos de ingresso não é poder requisitório")
  })
  test("diversidade: no máximo 2 artigos por diploma", () => {
    const hits = searchRefArticles(makeIndex(), buildRefTerms("requisitar documentos"), { max: 5, perDiploma: 2 })
    const perId = new Map<string, number>()
    for (const h of hits) perId.set(h.id, (perId.get(h.id) || 0) + 1)
    assert.ok([...perId.values()].every((n) => n <= 2))
    assert.ok(perId.has("ref-cf-1988") && perId.has("ref-lei-8625-1993") && perId.has("ref-lc-rj-106-2003"))
  })
  test("caso concreto não abafa o artigo do poder pedido", () => {
    const hits = searchRefArticles(
      makeIndex(),
      buildRefTerms("faz um ofício de requisição de inspeção ambiental de empresa que despeja resíduos sólidos"),
      { max: 5, perDiploma: 2 },
    )
    assert.ok(hits.some((h) => h.id === "ref-lc-rj-106-2003" && h.anchor === "art-35"))
  })
  test("respeita o filtro do acervo (allowedIds)", () => {
    const hits = searchRefArticles(makeIndex(), buildRefTerms("requisitar documentos"), {
      allowedIds: new Set(["ref-lei-8625-1993"]),
      max: 5,
    })
    assert.deepStrictEqual(hits.map((h) => h.id), ["ref-lei-8625-1993"])
  })
  test("âncora ADCT preservada exatamente", () => {
    const hits = searchRefArticles(makeIndex(), buildRefTerms("plebiscito sobre a forma de governo"), { max: 3 })
    assert.strictEqual(hits[0]?.anchor, "adct-art-2")
  })
  test("índice vazio ou pergunta sem termos não quebra", () => {
    assert.deepStrictEqual(searchRefArticles({ version: 1, slugs: [], secs: [], a: [] }, buildRefTerms("requisitar")), [])
    assert.deepStrictEqual(searchRefArticles(makeIndex(), buildRefTerms("qual a norma?")), [])
  })
})

describe("selectRefHits (papel da legislação)", () => {
  const hit = (coverage: number, id = "ref-cf-1988") => ({ id, anchor: "art-1", sec: "", score: 10, coverage })
  const five = [hit(1), hit(1, "ref-lc-rj-106-2003"), hit(1, "ref-lei-8625-1993"), hit(0.9, "ref-lc-75-1993"), hit(0.8, "ref-lei-7347-1985")]
  test("pergunta sobre lei/prerrogativa: legislação à frente, até 5", () => {
    const r = selectRefHits(five, { lawQuestion: true, literalCount: 4, resolutionCount: 8, resolutionTopScore: 60 })
    assert.strictEqual(r.role, "lead")
    assert.strictEqual(r.hits.length, REF_ROLE_LIMITS.lead.max)
  })
  test("resoluções boas: só apoio, até 3", () => {
    const r = selectRefHits(five, { lawQuestion: false, literalCount: 4, resolutionCount: 8, resolutionTopScore: 60 })
    assert.strictEqual(r.role, "support")
    assert.strictEqual(r.hits.length, 3)
  })
  test("resoluções zero ou fracas: legislação assume a frente", () => {
    assert.strictEqual(selectRefHits(five, { lawQuestion: false, literalCount: 3, resolutionCount: 0, resolutionTopScore: 0 }).role, "lead")
    assert.strictEqual(
      selectRefHits(five, { lawQuestion: false, literalCount: 3, resolutionCount: 2, resolutionTopScore: RESOLUTION_WEAK_SCORE - 1 }).role,
      "lead",
    )
  })
  test("regressão: termo único ('NF criminal') ou cobertura baixa ('home office') não puxam artigos", () => {
    assert.strictEqual(selectRefHits([hit(1)], { lawQuestion: false, literalCount: 1, resolutionCount: 8, resolutionTopScore: 30 }).role, "none")
    assert.strictEqual(selectRefHits([hit(0.5)], { lawQuestion: false, literalCount: 2, resolutionCount: 8, resolutionTopScore: 6 }).role, "none")
  })
})

describe("asksForLaw", () => {
  test("reconhece pedidos de lei, prerrogativa e Constituição", () => {
    assert.ok(asksForLaw("tem alguma norma que dá a prerrogativa do MP?"))
    assert.ok(asksForLaw("qual a base legal disso?"))
    assert.ok(asksForLaw("o que diz a Constituição?"))
    assert.ok(!asksForLaw("home office"))
    assert.ok(!asksForLaw("notícia de fato criminal"))
  })
})
