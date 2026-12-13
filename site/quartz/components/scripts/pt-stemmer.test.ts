import test, { describe } from "node:test"
import assert from "node:assert"
import { isStemmable, stemPt, stemSet } from "./pt-stemmer"
import { searchIndex, type AiIndexItem, type AiIndexPayload } from "./ai-chat-search"
import { buildIdf, buildRefTerms, scoreArticle, tokenCounts, type ArticleTokens } from "./ai-chat-ref-search"

// Dados 100% sintéticos: normas e artigos inventados.

const same = (...words: string[]) => {
  const stems = words.map((w) => stemPt(w))
  assert.ok(
    stems.every((s) => s === stems[0]),
    `esperava o mesmo radical para ${words.join(", ")}: ${stems.join(", ")}`,
  )
}
const differ = (a: string, b: string) =>
  assert.notStrictEqual(stemPt(a), stemPt(b), `"${a}" e "${b}" não podem ter o mesmo radical`)

describe("stemPt — pares que devem casar", () => {
  test("arquivar / arquivamento / arquivado", () => same("arquivar", "arquivamento", "arquivado"))
  test("notificar / notificacao / notificacoes", () => same("notificar", "notificacao", "notificacoes"))
  test("ajustar / ajustamento", () => same("ajustar", "ajustamento"))
  test("requisitar / requisicao / requisicoes", () => same("requisitar", "requisicao", "requisicoes"))
  test("delegar / delegacao", () => same("delegar", "delegacao"))
  test("fiscalizar / fiscalizacao", () => same("fiscalizar", "fiscalizacao"))
  test("revogar / revogacao / revogada", () => same("revogar", "revogacao", "revogada"))
  test("instaurar / instauracao", () => same("instaurar", "instauracao"))
  test("plurais regulares", () => {
    same("diretor", "diretores", "diretoria")
    same("procuradoria", "procuradora", "procuradores")
    same("aplicavel", "aplicaveis")
    assert.strictEqual(stemPt("judiciais"), "judicial")
  })
})

describe("stemPt — pares que não podem colidir", () => {
  test("requisito ≠ requisicao / requisitar", () => {
    differ("requisito", "requisicao")
    differ("requisitos", "requisitar")
    same("requisito", "requisitos")
  })
  test("diretor / diretoria ≠ direito", () => {
    differ("diretor", "direito")
    differ("diretoria", "direito")
  })
  test("cargo ≠ carga", () => differ("cargo", "carga"))
  test("ato ≠ ativo e pena ≠ penal", () => {
    differ("ato", "ativo")
    differ("pena", "penal")
  })
  test("delegado (autoridade) ≠ delegar", () => differ("delegado", "delegar"))
})

describe("stemPt — tokens que ficam como estão", () => {
  test("curtos (< 5 letras)", () => {
    for (const t of ["ato", "lei", "pena", "fato", "cargo".slice(0, 4)]) assert.strictEqual(stemPt(t), t)
  })
  test("com dígitos e números", () => {
    assert.strictEqual(stemPt("2401"), "2401")
    assert.strictEqual(stemPt("lc106"), "lc106")
  })
  test("siglas protegidas", () => {
    assert.strictEqual(stemPt("gaecos", new Set(["gaecos"])), "gaecos")
  })
  test("radical nunca fica com menos de 4 letras", () => {
    for (const t of ["cidade", "estado", "lugar", "dever", "funcao", "pedido"]) {
      assert.ok(stemPt(t).length >= 4, `${t} → ${stemPt(t)}`)
    }
  })
  test("isStemmable e stemSet", () => {
    assert.strictEqual(isStemmable("arquivar"), true)
    assert.strictEqual(isStemmable("art5"), false)
    assert.strictEqual(isStemmable("lei"), false)
    assert.deepStrictEqual([...stemSet(" arquivamento do feito ")].sort(), ["arquiv", "feito"])
  })
})

function item(id: string, assunto: string, ementa: string, extra: Partial<AiIndexItem> = {}): AiIndexItem {
  return {
    slug: `resolucoes/2020/${id}`,
    id,
    colecao: "gpgj",
    numero: id.replace(/\D/g, ""),
    ano: 2020,
    data_publicacao: "2020-01-01",
    titulo: `Resolução GPGJ nº ${id}`,
    status: "vigente",
    area: "",
    tema: "",
    assunto,
    ementa,
    altera: [],
    alterada_por: [],
    revoga: [],
    revogada_por: [],
    excerto: "",
    ...extra,
  }
}

function makeIndex(items: AiIndexItem[]): AiIndexPayload {
  return { version: 1, collections: {}, total: items.length, synonyms: { acronyms: {}, phrases: {} }, items }
}

describe("Chat IA — radical como reforço na busca de normas", () => {
  test("acha a norma que só tem a forma flexionada (arquivar → arquivamento)", () => {
    const idx = makeIndex([
      item("9001", "Arquivamento de procedimentos", "Disciplina o arquivamento"),
      item("9002", "Férias de servidores", "Regula as férias"),
    ])
    const r = searchIndex(idx, "arquivar", false, 5)
    assert.deepStrictEqual(r.primary.map((i) => i.id), ["9001"])
  })

  test("casamento exato fica acima do casamento só por radical", () => {
    const idx = makeIndex([
      item("9101", "Notificação de testemunhas", "Regula a notificação"),
      item("9102", "Notificar testemunhas", "Como notificar testemunhas"),
    ])
    const r = searchIndex(idx, "notificar testemunhas", false, 5)
    assert.deepStrictEqual(r.primary.map((i) => i.id), ["9102", "9101"])
  })

  test("'requisito' não puxa norma que só fala em requisição", () => {
    const idx = makeIndex([
      item("9201", "Requisição de documentos", "Requisição de informações a órgãos públicos"),
      item("9202", "Promoção", "Requisitos para promoção na carreira"),
    ])
    const r = searchIndex(idx, "requisito", false, 5)
    assert.deepStrictEqual(r.primary.map((i) => i.id), ["9202"])
  })

  test("pergunta cronológica e busca por número continuam iguais", () => {
    const idx = makeIndex([
      item("9301", "Revogação de atos", "Trata da revogação", { status: "revogada", data_publicacao: "2021-05-01", ano: 2021 }),
      item("9302", "Outro tema", "Outro texto", { status: "revogada", data_publicacao: "2022-05-01", ano: 2022 }),
    ])
    const chrono = searchIndex(idx, "qual a última norma revogada?", false, 5)
    assert.strictEqual(chrono.mode, "chrono")
    assert.deepStrictEqual(chrono.primary.map((i) => i.id), ["9302", "9301"])
    const byNum = searchIndex(idx, "resolução 9302", true, 5)
    assert.strictEqual(byNum.primary[0]?.id, "9302")
  })
})

describe("Chat IA — radical como reforço na busca por artigo das leis", () => {
  const doc = (text: string): ArticleTokens => ({ counts: tokenCounts(text), sec: new Map() })

  test("'executar' casa 'execução' pelo radical, com peso menor que o casamento direto", () => {
    const terms = buildRefTerms("executar")
    assert.strictEqual(terms[0]?.pt, "execut")
    const docs = [doc("Compete ao juiz executar a pena"), doc("Da execução da pena privativa"), doc("Das férias")]
    const idf = buildIdf(docs, terms)
    const direct = scoreArticle(docs[0], terms, idf)
    const byStem = scoreArticle(docs[1], terms, idf)
    const none = scoreArticle(docs[2], terms, idf)
    assert.ok(byStem.score > 0, "execução deveria pontuar pelo radical")
    assert.ok(direct.score > byStem.score, "casamento direto deve valer mais")
    assert.strictEqual(none.score, 0)
  })

  test("radical de 'requisitos' não soma nada em artigo que só fala em requisição", () => {
    // (O prefixo antigo "requisi" de refStem ainda casa "requisição"; aqui só se garante que o radical não piora)
    const terms = buildRefTerms("requisitos")
    const noPt = terms.map(({ pt: _pt, ...t }) => t)
    const docs = [doc("Da requisição de documentos"), doc("São requisitos para ingresso")]
    const idf = buildIdf(docs, terms)
    assert.strictEqual(scoreArticle(docs[0], terms, idf).score, scoreArticle(docs[0], noPt, idf).score)
    assert.ok(scoreArticle(docs[1], terms, idf).score > 0, "o artigo com 'requisitos' passa a pontuar pelo radical")
  })
})
