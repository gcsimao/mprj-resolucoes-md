import test, { describe } from "node:test"
import assert from "node:assert"
import { contextOf, flattenSpans, locateQuote, squeeze, tidy } from "./reading-anchor"

// Texto sintético no formato de uma norma (não é ato real).
const RAW = [
  "Art. 1º  Fica instituído o Programa Exemplo no âmbito da instituição.",
  "",
  "§ 1º O prazo é de trinta dias, contado da publicação.",
  "Art. 2º  O relatório será enviado ao órgão competente.",
  "§ 1º O prazo é de trinta dias, contado da ciência.",
].join("\n")

const slice = (raw: string, r: { start: number; end: number } | null) => (r ? raw.slice(r.start, r.end) : null)

describe("squeeze / tidy", () => {
  test("remove espaços e invisíveis e guarda a posição de origem", () => {
    const s = squeeze("a  b\n​c")
    assert.strictEqual(s.text, "abc")
    assert.deepStrictEqual(s.map, [0, 3, 6])
  })

  test("tidy colapsa espaços e apara as pontas", () => {
    assert.strictEqual(tidy("  Art. 1º \n\n fica­  "), "Art. 1º fica")
  })
})

describe("locateQuote", () => {
  const index = squeeze(RAW)

  test("trecho único é achado e devolve o texto bruto exato", () => {
    const r = locateQuote(index, "Programa Exemplo")
    assert.strictEqual(slice(RAW, r), "Programa Exemplo")
  })

  test("diferença só de espaços/quebras de linha não impede achar", () => {
    const r = locateQuote(index, "instituição. § 1º O prazo")
    assert.strictEqual(slice(RAW, r), "instituição.\n\n§ 1º O prazo")
  })

  test("trecho repetido: o sufixo escolhe a ocorrência certa", () => {
    const quote = "O prazo é de trinta dias"
    const first = locateQuote(index, quote, "", ", contado da publicação")
    const second = locateQuote(index, quote, "", ", contado da ciência")
    assert.ok(first && second)
    assert.ok(second.start > first.start)
    assert.strictEqual(slice(RAW, second), quote)
  })

  test("trecho repetido: o prefixo escolhe a ocorrência certa", () => {
    const quote = "§ 1º O prazo"
    const second = locateQuote(index, quote, "órgão competente.", "")
    assert.strictEqual(second?.start, RAW.lastIndexOf("§ 1º O prazo"))
  })

  test("trecho repetido sem vizinhança: fica com a primeira ocorrência", () => {
    const r = locateQuote(index, "trinta dias")
    assert.strictEqual(r?.start, RAW.indexOf("trinta dias"))
  })

  test("texto da norma mudou: devolve null, sem erro", () => {
    assert.strictEqual(locateQuote(index, "prazo é de sessenta dias", "O ", ", contado"), null)
  })

  test("trecho vazio, só espaços ou maior que o texto: null", () => {
    assert.strictEqual(locateQuote(index, ""), null)
    assert.strictEqual(locateQuote(index, " \n "), null)
    assert.strictEqual(locateQuote(squeeze("curto"), "um trecho bem maior que o texto"), null)
  })

  test("ida e volta: contextOf + locateQuote recuperam o mesmo intervalo", () => {
    const start = RAW.lastIndexOf("O prazo")
    const range = { start, end: start + "O prazo é de trinta dias".length }
    const ctx = contextOf(RAW, range)
    assert.ok(ctx.prefix.length <= 32 && ctx.suffix.length <= 32)
    assert.deepStrictEqual(locateQuote(index, RAW.slice(range.start, range.end), ctx.prefix, ctx.suffix), range)
  })
})

describe("flattenSpans (grifos sobrepostos)", () => {
  test("sem sobreposição: mantém os trechos em ordem", () => {
    const out = flattenSpans([
      { id: "b", start: 10, end: 15, order: 2 },
      { id: "a", start: 0, end: 5, order: 1 },
    ])
    assert.deepStrictEqual(out, [
      { id: "a", start: 0, end: 5 },
      { id: "b", start: 10, end: 15 },
    ])
  })

  test("sobreposição parcial: o mais novo fica por cima, sem pedaços sobrepostos", () => {
    const out = flattenSpans([
      { id: "velho", start: 0, end: 10, order: 1 },
      { id: "novo", start: 6, end: 14, order: 2 },
    ])
    assert.deepStrictEqual(out, [
      { id: "velho", start: 0, end: 6 },
      { id: "novo", start: 6, end: 14 },
    ])
  })

  test("grifo novo dentro de um antigo: o antigo aparece antes e depois", () => {
    const out = flattenSpans([
      { id: "fora", start: 0, end: 20, order: 1 },
      { id: "dentro", start: 5, end: 9, order: 2 },
    ])
    assert.deepStrictEqual(out, [
      { id: "fora", start: 0, end: 5 },
      { id: "dentro", start: 5, end: 9 },
      { id: "fora", start: 9, end: 20 },
    ])
  })

  test("nenhum pedaço se sobrepõe e intervalos vazios são ignorados", () => {
    const out = flattenSpans([
      { id: "a", start: 0, end: 8, order: 3 },
      { id: "b", start: 4, end: 12, order: 1 },
      { id: "c", start: 2, end: 6, order: 2 },
      { id: "vazio", start: 5, end: 5, order: 9 },
    ])
    for (let i = 1; i < out.length; i++) assert.ok(out[i].start >= out[i - 1].end)
    assert.ok(!out.some((p) => p.id === "vazio"))
    assert.deepStrictEqual(out, [
      { id: "a", start: 0, end: 8 },
      { id: "b", start: 8, end: 12 },
    ])
  })
})
