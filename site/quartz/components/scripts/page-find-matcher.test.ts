import test, { describe } from "node:test"
import assert from "node:assert"
import {
  MAX_FALLBACK_MARKS,
  buildBlockModel,
  findPageMatches,
  sliceMatches,
  normalizeQuery,
  type RawMatchSpan,
  type TextBlockModel,
  type TextSegment,
} from "./page-find-matcher"

/** Bloco sintético a partir de nós de texto adjacentes (ex.: <strong>Art.</strong> + " 28"). */
function block(...parts: string[]): TextBlockModel {
  const segments: TextSegment[] = []
  let rawText = ""
  for (const p of parts) {
    const rawStart = rawText.length
    rawText += p
    segments.push({ node: { nodeValue: p } as unknown as Text, rawStart, rawEnd: rawText.length })
  }
  return buildBlockModel(segments, rawText)
}

/** Texto bruto que cada match envolveria com <mark>, fatiado por nó (igual ao applyMarks). */
function markedSlices(blocks: TextBlockModel[], matches: RawMatchSpan[]): string[][] {
  return matches.map((m) => {
    const b = blocks[m.blockIdx]
    return b.segments
      .filter((s) => s.rawEnd > m.rawStart && s.rawStart < m.rawEnd)
      .map((s) => {
        const val = (s.node as unknown as { nodeValue: string }).nodeValue
        return val.slice(Math.max(0, m.rawStart - s.rawStart), Math.min(val.length, m.rawEnd - s.rawStart))
      })
  })
}

describe("page-find: busca igual ao Ctrl+F", () => {
  const cases: Array<[string, string[]]> = [
    ["nbsp", ["Conforme o Art. 28 desta"]],
    ["espaços múltiplos", ["Conforme o Art.   28 desta"]],
    ["quebra de linha", ["Conforme o Art.\n28 desta"]],
    ["tab", ["Conforme o Art.\t28 desta"]],
    ["narrow nbsp", ["Conforme o Art. 28 desta"]],
    ["<strong>Art.</strong> 28", ["Conforme o ", "Art.", " 28 desta"]],
  ]
  for (const [name, parts] of cases) {
    test(`"art. 28" acha ${name}`, () => {
      const blocks = [block(...parts)]
      const m = findPageMatches(blocks, "art. 28")
      assert.strictEqual(m.length, 1)
      const raw = blocks[0].rawText.slice(m[0].rawStart, m[0].rawEnd)
      assert.match(raw, /^Art\.\s+28$/)
    })
  }

  test("match que cruza <strong> é fatiado nos dois nós", () => {
    const blocks = [block("Conforme o ", "Art.", " 28 desta")]
    const slices = markedSlices(blocks, findPageMatches(blocks, "art. 28"))
    assert.deepStrictEqual(slices, [["Art.", " 28"]])
  })

  test("acha as 2 ocorrências (título em negrito + citação no corpo)", () => {
    const blocks = [
      block("Art. 28", " - O Conselho Superior poderá:"),
      block("ressalvado o disposto no art. 28."),
    ]
    assert.strictEqual(findPageMatches(blocks, "art. 28").length, 2)
  })

  test('"art 28" (sem ponto) acha "Art. 28"', () => {
    const blocks = [block("Conforme o Art. 28 desta")]
    assert.strictEqual(findPageMatches(blocks, "art 28").length, 1)
  })

  test('"§ 1º" acha "§ 1º" e "§ 1°"', () => {
    const blocks = [block("Nos termos do § 1º do artigo"), block("ver § 1° acima")]
    assert.strictEqual(findPageMatches(blocks, "§ 1º").length, 2)
  })

  test("query normalizada de forma simétrica", () => {
    assert.strictEqual(normalizeQuery("  ART.   28\n "), "art. 28")
    assert.strictEqual(normalizeQuery("Promoção"), "promocao")
  })

  test('palavra única prefere início de palavra ("art" não pega "parte")', () => {
    const blocks = [block("A parte final do Art. 3")]
    const m = findPageMatches(blocks, "art")
    assert.strictEqual(m.length, 1)
    assert.strictEqual(blocks[0].rawText.slice(m[0].rawStart, m[0].rawEnd), "Art")
  })

  test("acentos ignorados nos dois lados", () => {
    const blocks = [block("Da promoção de arquivamento")]
    assert.strictEqual(findPageMatches(blocks, "promocao").length, 1)
  })

  test("query vazia ou só espaços não acha nada", () => {
    assert.strictEqual(findPageMatches([block("Art. 28")], "   ").length, 0)
  })
})

describe("page-find: fatias por resultado (PERF-002)", () => {
  const text = (n: Text) => (n as unknown as { nodeValue: string }).nodeValue

  test("resultado que atravessa <strong> vira 2 fatias, uma por nó", () => {
    const blocks = [block("Conforme o ", "Art.", " 28 desta")]
    const m = findPageMatches(blocks, "art. 28")
    const groups = sliceMatches(blocks, m)
    assert.strictEqual(groups.length, 1)
    assert.deepStrictEqual(
      groups[0].map((s) => text(s.node).slice(s.localStart, s.localEnd)),
      ["Art.", " 28"],
    )
  })

  test("mesmo texto por resultado que o fatiamento usado pelo <mark>", () => {
    const blocks = [block("O ", "Art.", " 28 e o Art. 28-A"), block("ver art. 28")]
    const m = findPageMatches(blocks, "art. 28")
    const viaSlices = sliceMatches(blocks, m).map((g) => g.map((s) => text(s.node).slice(s.localStart, s.localEnd)))
    assert.deepStrictEqual(viaSlices, markedSlices(blocks, m))
  })

  test("limite corta a lista de resultados, na ordem", () => {
    const blocks = [block("a a a a a")]
    const m = findPageMatches(blocks, "a")
    assert.strictEqual(m.length, 5)
    const groups = sliceMatches(blocks, m, 2)
    assert.strictEqual(groups.length, 2)
    assert.deepStrictEqual(
      groups.map((g) => g[0].localStart),
      [m[0].rawStart, m[1].rawStart],
    )
  })

  test("bloco inexistente gera grupo vazio, sem erro", () => {
    assert.deepStrictEqual(sliceMatches([], [{ blockIdx: 3, rawStart: 0, rawEnd: 2 }]), [[]])
  })

  test("teto do caminho antigo (<mark>) é razoável", () => {
    assert.ok(MAX_FALLBACK_MARKS >= 500 && MAX_FALLBACK_MARKS <= 3000)
  })
})
