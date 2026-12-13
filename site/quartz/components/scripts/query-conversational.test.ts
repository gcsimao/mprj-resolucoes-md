import test, { describe } from "node:test"
import assert from "node:assert"
import { stripConversational } from "./query-conversational"
import { searchIndex, type AiIndexItem, type AiIndexPayload } from "./ai-chat-search"
import { buildRefTerms } from "./ai-chat-ref-search"

// Dados 100% sintéticos: normas inventadas.

const PIC_QUESTION =
  "eu preciso notificar investigado Em algum momento durante o curso de um procedimento investigatório criminal."

describe("Limpeza de conversa na pergunta", () => {
  test("frase conversacional do PIC fica só com o assunto", () => {
    assert.strictEqual(stripConversational(PIC_QUESTION), "notificar investigado procedimento investigatório criminal.")
  })

  test("locuções com 'curso' saem só quando são conversa", () => {
    assert.strictEqual(stripConversational("o que fazer no curso do inquérito civil?"), "o que fazer inquérito civil?")
    assert.strictEqual(stripConversational("prazo ao longo do curso da investigação"), "prazo investigação")
    assert.strictEqual(stripConversational("prova no curso de uma ação penal"), "prova ação penal")
  })

  test("'curso' como assunto fica intacto", () => {
    for (const q of [
      "curso de formação",
      "curso de aperfeiçoamento",
      "afastamento para curso",
      "no curso de formação de vitaliciamento",
      "frequência no curso de mestrado",
    ]) {
      assert.strictEqual(stripConversational(q), q)
    }
    // "durante" sai, o curso de formação fica
    assert.strictEqual(stripConversational("faltas durante o curso de formação"), "faltas o curso de formação")
  })

  test("palavras de cronologia e situação não são tocadas", () => {
    assert.strictEqual(stripConversational("eu preciso saber qual a última norma revogada"), "qual a última norma revogada")
    assert.strictEqual(stripConversational("qual a norma vigente?"), "qual a norma vigente?")
  })

  test("siglas, números e texto sem conversa ficam iguais", () => {
    assert.strictEqual(stripConversational("quero saber da Resolução 2.401 do GAECO"), "da Resolução 2.401 do GAECO")
    assert.strictEqual(stripConversational("home office"), "home office")
  })

  test("pergunta só de conversa não vira vazia", () => {
    assert.strictEqual(stripConversational("eu preciso saber"), "eu preciso saber")
  })
})

function item(id: string, assunto: string, ementa: string): AiIndexItem {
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
  }
}

function makeIndex(items: AiIndexItem[]): AiIndexPayload {
  return { version: 1, collections: {}, total: items.length, synonyms: { acronyms: {}, phrases: {} }, items }
}

describe("Limpeza de conversa nos buscadores", () => {
  test("busca de normas: conversa não puxa norma sem relação", () => {
    const idx = makeIndex([
      item("9501", "Procedimento investigatório criminal", "Notificação do investigado no procedimento investigatório criminal"),
      item("9502", "Momento de apresentação", "Durante o curso de um mandado de segurança, em algum momento"),
    ])
    const r = searchIndex(idx, PIC_QUESTION, false, 5)
    assert.deepStrictEqual(r.primary.map((i) => i.id), ["9501"])
  })

  test("busca de normas: 'curso de formação' continua achando a norma do curso", () => {
    const idx = makeIndex([
      item("9601", "Curso de formação", "Institui o curso de formação de novos membros"),
      item("9602", "Férias", "Regula as férias de servidores"),
    ])
    const r = searchIndex(idx, "curso de formação", false, 5)
    assert.deepStrictEqual(r.primary.map((i) => i.id), ["9601"])
  })

  test("busca por artigo: termos só do assunto", () => {
    const stems = buildRefTerms(PIC_QUESTION).map((t) => t.stem)
    for (const conversa of ["preciso", "algum", "momento", "durante", "curso"]) {
      assert.ok(!stems.some((s) => conversa.startsWith(s) && s.length >= 5), `não devia ter "${conversa}": ${stems.join(", ")}`)
    }
    assert.ok(stems.some((s) => s.startsWith("notific")))
    assert.ok(stems.some((s) => s.startsWith("investig")))
  })

  test("busca por artigo: 'curso de formação' mantém o curso", () => {
    const stems = buildRefTerms("curso de formação de membros").map((t) => t.stem)
    assert.ok(stems.some((s) => s.startsWith("curs")), stems.join(", "))
  })
})
