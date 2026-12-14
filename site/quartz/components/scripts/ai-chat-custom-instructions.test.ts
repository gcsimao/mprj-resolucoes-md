import test, { describe } from "node:test"
import assert from "node:assert"
import { appendChip } from "./ai-chat-custom-instructions"

const A = "Responda de forma objetiva."
const B = "Explique em linguagem simples."

describe("appendChip", () => {
  test("campo vazio: preenche com o trecho", () => {
    assert.strictEqual(appendChip("", A), A)
    assert.strictEqual(appendChip("   ", A), A)
  })
  test("com texto: anexa com um espaço", () => {
    assert.strictEqual(appendChip(A, B), `${A} ${B}`)
    assert.strictEqual(appendChip(`${A}  `, B), `${A} ${B}`)
  })
  test("não duplica o mesmo trecho (ignora maiúsculas)", () => {
    assert.strictEqual(appendChip(`${A} ${B}`, B), `${A} ${B}`)
    assert.strictEqual(appendChip(A.toUpperCase(), A), A.toUpperCase())
  })
  test("respeita o limite: se não couber, mantém o texto", () => {
    const long = "x".repeat(590)
    assert.strictEqual(appendChip(long, A), long)
    assert.strictEqual(appendChip("x".repeat(570), A).length, 570 + 1 + A.length)
  })
})
