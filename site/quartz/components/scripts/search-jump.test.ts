import test, { describe } from "node:test"
import assert from "node:assert"
import {
  buildSnippet,
  locateJump,
  normalizeJumpText,
  normalizeWithMap,
  parseStoredJump,
  SEARCH_JUMP_TTL_MS,
} from "./search-jump"

// Texto 100% sintético.
const PAGE = [
  "Art. 1º - O inquérito civil será instaurado por portaria.",
  "Art. 2º - A Resolução GPGJ nº 2.227/2018 trata do inquérito   civil e do\nprocedimento administrativo.",
  "Art. 3º - Arquivado o inquérito civil, os autos seguem ao Conselho.",
].join("\n\n")

const jumpFor = (block: string, needle: string, occurrence = 0) => {
  let start = -1
  for (let i = 0; i <= occurrence; i++) start = block.indexOf(needle, start + 1)
  return buildSnippet(block, start, needle.length)
}

describe("normalizeWithMap", () => {
  test("sem acento, minúsculas, espaços colapsados e sem ponto de milhar", () => {
    assert.strictEqual(normalizeJumpText("  Inquérito   Civil\nnº 2.227/2018 "), "inquerito civil nº 2227/2018")
    assert.strictEqual(normalizeJumpText("art. 5. Fim 10.12.2018"), "art. 5. fim 10.12.2018")
    assert.strictEqual(normalizeJumpText(""), "")
  })
  test("o mapa devolve a posição no texto original", () => {
    const raw = "Nº  2.227 é"
    const { norm, map } = normalizeWithMap(raw)
    assert.strictEqual(norm, "nº 2227 e")
    assert.strictEqual(map.length, norm.length)
    assert.strictEqual(raw[map[norm.indexOf("2227")]], "2")
    assert.strictEqual(raw[map[norm.indexOf("7 e") ]], "7")
    assert.strictEqual(raw[map[norm.length - 1]], "é")
  })
})

describe("buildSnippet", () => {
  test("contexto de ~40 caracteres de cada lado, com o trecho localizado dentro dele", () => {
    const block = "Art. 3º - Arquivado o inquérito civil, os autos seguem ao Conselho."
    const s = jumpFor(block, "inquérito civil")
    assert.strictEqual(s.matchText, "inquerito civil")
    assert.strictEqual(s.snippet.slice(s.matchOffset, s.matchOffset + s.matchLength), "inquerito civil")
    assert.ok(s.snippet.startsWith("art. 3º - arquivado o "))
    assert.ok(s.snippet.length <= 40 + 15 + 40 + 2)
  })
  test("trecho no começo ou no fim do bloco, e índices fora da faixa, não quebram", () => {
    assert.strictEqual(buildSnippet("inquérito civil", 0, 15).snippet, "inquerito civil")
    assert.strictEqual(buildSnippet("abc", 99, 5).matchLength, 0)
    assert.strictEqual(buildSnippet("", 0, 0).snippet, "")
  })
})

describe("locateJump", () => {
  const base = { query: '"inquérito civil"', matchIndex: 0 }
  test("acha pelo contexto a ocorrência certa (a 3ª, não a 1ª)", () => {
    const s = jumpFor("Art. 3º - Arquivado o inquérito civil, os autos seguem ao Conselho.", "inquérito civil")
    const hit = locateJump(PAGE, { ...base, ...s, matchIndex: 2 })!
    assert.strictEqual(PAGE.slice(hit.start, hit.end), "inquérito civil")
    assert.ok(hit.start > PAGE.indexOf("Art. 3º"))
  })
  test("contexto com espaços, quebra de linha e ponto de milhar diferentes ainda casa", () => {
    const s = jumpFor("Art. 2º - A Resolução GPGJ nº 2227/2018 trata do inquérito civil e do procedimento administrativo.", "inquérito civil")
    const hit = locateJump(PAGE, { ...base, ...s, matchIndex: 1 })!
    assert.strictEqual(PAGE.slice(hit.start, hit.end), "inquérito   civil")
    assert.ok(hit.start > PAGE.indexOf("Art. 2º") && hit.start < PAGE.indexOf("Art. 3º"))
  })
  test("número sem ponto acha a forma com ponto", () => {
    const hit = locateJump(PAGE, { query: "2227", matchIndex: 0, snippet: "", matchOffset: 0, matchLength: 0, matchText: "2227" })!
    assert.strictEqual(PAGE.slice(hit.start, hit.end), "2.227")
  })
  test("sem contexto: usa a matchIndex-ésima ocorrência; se houver menos, a primeira", () => {
    const plain = { ...base, snippet: "", matchOffset: 0, matchLength: 0, matchText: "inquerito civil" }
    const second = locateJump(PAGE, { ...plain, matchIndex: 1 })!
    assert.ok(second.start > PAGE.indexOf("Art. 2º") && second.start < PAGE.indexOf("Art. 3º"))
    const beyond = locateJump(PAGE, { ...plain, matchIndex: 9 })!
    assert.ok(beyond.start < PAGE.indexOf("Art. 2º"))
  })
  test("contexto que não existe mais na página cai para a ocorrência; sem nada, usa a consulta", () => {
    const stale = { ...base, snippet: "texto que mudou inquerito civil depois", matchOffset: 16, matchLength: 15, matchText: "inquerito civil" }
    assert.ok(locateJump(PAGE, stale))
    const onlyQuery = locateJump(PAGE, { query: "conselho", matchIndex: 0, snippet: "", matchOffset: 0, matchLength: 0, matchText: "" })!
    assert.strictEqual(PAGE.slice(onlyQuery.start, onlyQuery.end), "Conselho")
  })
  test("nada encontrado ou página vazia: null", () => {
    const none = { query: "inexistente", matchIndex: 0, snippet: "", matchOffset: 0, matchLength: 0, matchText: "inexistente" }
    assert.strictEqual(locateJump(PAGE, none), null)
    assert.strictEqual(locateJump("", none), null)
  })
})

describe("parseStoredJump", () => {
  const now = 1_000_000
  const ok = { slug: "resolucoes/2018/res-2227", query: "q", matchIndex: 2, snippet: "s", matchOffset: 0, matchLength: 1, matchText: "s", at: now }
  test("válido dentro do prazo", () => {
    assert.deepStrictEqual(parseStoredJump(JSON.stringify(ok), now + 1000), ok)
  })
  test("vencido, corrompido, incompleto ou ausente: null", () => {
    assert.strictEqual(parseStoredJump(JSON.stringify(ok), now + SEARCH_JUMP_TTL_MS + 1), null)
    assert.strictEqual(parseStoredJump("{não é json", now), null)
    assert.strictEqual(parseStoredJump(JSON.stringify({ slug: "x" }), now), null)
    assert.strictEqual(parseStoredJump(null, now), null)
  })
  test("campos inválidos viram padrão seguro", () => {
    const j = parseStoredJump(JSON.stringify({ slug: "a", query: "b", at: now, matchIndex: -3, snippet: 7 }), now)!
    assert.strictEqual(j.matchIndex, 0)
    assert.strictEqual(j.snippet, "")
  })
})
