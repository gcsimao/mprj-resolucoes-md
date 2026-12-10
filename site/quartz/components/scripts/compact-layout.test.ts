import test, { describe } from "node:test"
import assert from "node:assert"
import {
  COMPACT_LEFT_BELOW,
  COMPACT_RIGHT_BELOW,
  NOTES_MIN_CENTER,
  NOTES_PANEL_WIDTH,
  computeCompactState,
  type CompactInput,
} from "./compact-layout"

const base = (over: Partial<CompactInput>): CompactInput => ({
  viewport: 1440,
  innerWidth: 1440,
  chatOpen: false,
  fullscreen: false,
  notesOpen: false,
  panelWidth: 400,
  ...over,
})
const at = (w: number, over: Partial<CompactInput> = {}) => computeCompactState(base({ viewport: w, innerWidth: w, ...over }))

describe("computeCompactState: só a janela (sem painéis)", () => {
  test("tela larga mantém as 3 colunas", () => {
    const s = at(1440)
    assert.deepStrictEqual([s.compactRight, s.compactLeft, s.notesOverlay], [false, false, false])
    assert.strictEqual(s.remaining, 1440)
  })

  test("o limiar direito é exato", () => {
    assert.strictEqual(at(COMPACT_RIGHT_BELOW).compactRight, false)
    assert.strictEqual(at(COMPACT_RIGHT_BELOW - 1).compactRight, true)
    assert.strictEqual(at(COMPACT_RIGHT_BELOW - 1).compactLeft, false)
  })

  test("o limiar esquerdo é exato e sempre vem depois do direito", () => {
    assert.strictEqual(at(COMPACT_LEFT_BELOW).compactLeft, false)
    const s = at(COMPACT_LEFT_BELOW - 1)
    assert.deepStrictEqual([s.compactRight, s.compactLeft], [true, true])
  })

  test("a faixa do antigo layout tablet (801–1199) é decidida aqui, sem painel nenhum", () => {
    assert.deepStrictEqual([at(1199).compactRight, at(1199).compactLeft], [true, false])
    assert.deepStrictEqual([at(1024).compactRight, at(1024).compactLeft], [true, true])
    assert.deepStrictEqual([at(801).compactRight, at(801).compactLeft], [true, true])
  })

  test("no celular (≤ 800px) nenhuma classe compacta liga", () => {
    for (const w of [800, 640, 375]) {
      const s = at(w)
      assert.deepStrictEqual([s.compactRight, s.compactLeft], [false, false], `largura ${w}`)
    }
  })

  test("a barra de rolagem conta: decide pela largura visível, não pela da janela", () => {
    const s = computeCompactState(base({ viewport: 1259, innerWidth: 1276 }))
    assert.strictEqual(s.compactRight, true)
  })
})

describe("computeCompactState: Assistente IA acoplado", () => {
  test("desconta a largura do painel", () => {
    const s = at(1920, { chatOpen: true, panelWidth: 400 })
    assert.strictEqual(s.remaining, 1520)
    assert.deepStrictEqual([s.compactRight, s.compactLeft], [false, false])
  })

  test("painel largo recolhe a direita e depois a esquerda", () => {
    assert.deepStrictEqual(
      [at(1440, { chatOpen: true, panelWidth: 340 }).compactRight, at(1440, { chatOpen: true, panelWidth: 340 }).compactLeft],
      [true, false],
    )
    const s = at(1440, { chatOpen: true, panelWidth: 760 })
    assert.deepStrictEqual([s.compactRight, s.compactLeft], [true, true])
  })

  test("abaixo de 1024px o chat é gaveta e não desconta nada", () => {
    assert.strictEqual(at(1000, { chatOpen: true }).remaining, 1000)
  })

  test("em tela cheia o chat não desconta e o Meu Acervo não acopla", () => {
    const s = at(1440, { chatOpen: true, fullscreen: true, notesOpen: true })
    assert.strictEqual(s.remaining, 1440)
    assert.strictEqual(s.notesOverlay, true)
  })
})

describe("computeCompactState: Meu Acervo acoplado × sobreposto", () => {
  test("acopla quando sobra texto suficiente e desconta os 350px", () => {
    const s = at(1440, { notesOpen: true })
    assert.strictEqual(s.notesOverlay, false)
    assert.strictEqual(s.remaining, 1440 - NOTES_PANEL_WIDTH)
    assert.deepStrictEqual([s.compactRight, s.compactLeft], [true, false])
  })

  test("em 1366 acoplado recolhe as duas laterais (centro protegido)", () => {
    const s = at(1366, { notesOpen: true })
    assert.strictEqual(s.notesOverlay, false)
    assert.deepStrictEqual([s.compactRight, s.compactLeft], [true, true])
  })

  test("o limite acoplado × sobreposto é exato", () => {
    const edge = NOTES_PANEL_WIDTH + NOTES_MIN_CENTER + 400
    assert.strictEqual(at(edge, { chatOpen: true, notesOpen: true }).notesOverlay, false)
    const over = at(edge - 1, { chatOpen: true, notesOpen: true })
    assert.strictEqual(over.notesOverlay, true)
    assert.strictEqual(over.remaining, edge - 1 - 400) // sobreposto não desconta
  })

  test("abaixo de 1024px abre sempre sobreposto", () => {
    assert.strictEqual(at(1000, { notesOpen: true }).notesOverlay, true)
  })

  test("fechado nunca marca sobreposto", () => {
    assert.strictEqual(at(375).notesOverlay, false)
  })
})
