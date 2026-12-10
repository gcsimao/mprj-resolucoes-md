// Ancoragem de grifos pelo próprio texto (FEAT-021). Puro (sem DOM), testado em
// reading-anchor.test.ts.
//
// Um grifo guarda o trecho (quote) e um pouco do que vem antes e depois (prefix/suffix). Para
// reencontrá-lo, o texto da página e o trecho são comparados SEM espaços nem caracteres
// invisíveis: assim quebras de linha, parágrafos e reformatações não atrapalham. Se o texto da
// norma mudou e o trecho não existe mais, devolve null (o registro do usuário fica intacto).

/** Espaços (inclui  , \n, \t) e invisíveis (hífen suave, largura zero, BOM). */
const DROP_RE = /[\s­​-‍⁠﻿]/

export interface SqueezedText {
  /** Texto sem espaços/invisíveis. */
  text: string
  /** Para cada caractere de `text`, a posição dele no texto bruto. */
  map: number[]
}

export function squeeze(raw: string): SqueezedText {
  const chars: string[] = []
  const map: number[] = []
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (DROP_RE.test(ch)) continue
    chars.push(ch)
    map.push(i)
  }
  return { text: chars.join(""), map }
}

/** Texto para guardar/exibir: espaços colapsados, sem invisíveis, sem pontas em branco. */
export function tidy(raw: string): string {
  return raw
    .replace(/[­​-‍⁠﻿]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

export interface RawRange {
  /** Posições no texto bruto: [start, end). */
  start: number
  end: number
}

function commonSuffixLength(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++
  return n
}

function commonPrefixLength(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

/**
 * Localiza o trecho no texto. Com várias ocorrências iguais, escolhe a que melhor combina com a
 * vizinhança guardada (prefix/suffix); empate fica com a primeira. Não achou: null.
 */
export function locateQuote(
  index: SqueezedText,
  quote: string,
  prefix: string = "",
  suffix: string = "",
): RawRange | null {
  const needle = squeeze(quote).text
  if (!needle || needle.length > index.text.length) return null
  const before = squeeze(prefix).text
  const after = squeeze(suffix).text

  let best = -1
  let bestScore = -1
  let from = 0
  let guard = 0
  while (from <= index.text.length - needle.length && guard++ < 2000) {
    const at = index.text.indexOf(needle, from)
    if (at === -1) break
    const score =
      commonSuffixLength(index.text.slice(Math.max(0, at - before.length), at), before) +
      commonPrefixLength(index.text.slice(at + needle.length, at + needle.length + after.length), after)
    if (score > bestScore) {
      best = at
      bestScore = score
    }
    from = at + 1
  }
  if (best < 0) return null
  return { start: index.map[best], end: index.map[best + needle.length - 1] + 1 }
}

/** Vizinhança do trecho para guardar junto do grifo. */
export function contextOf(raw: string, range: RawRange, size: number = 32): { prefix: string; suffix: string } {
  const before = tidy(raw.slice(Math.max(0, range.start - size * 3), range.start))
  const after = tidy(raw.slice(range.end, range.end + size * 3))
  return { prefix: before.slice(-size), suffix: after.slice(0, size) }
}

export interface Span extends RawRange {
  id: string
  /** Desempate quando dois grifos cobrem o mesmo texto: o maior fica por cima. */
  order: number
}

export interface Piece extends RawRange {
  id: string
}

/**
 * Transforma grifos que se sobrepõem em pedaços que NÃO se sobrepõem (cada caractere pertence a
 * um único grifo, o de maior `order`). Evita <mark> dentro de <mark>. Saída em ordem crescente.
 */
export function flattenSpans(spans: Span[]): Piece[] {
  const valid = spans.filter((s) => s.end > s.start)
  if (valid.length === 0) return []
  const cuts = [...new Set(valid.flatMap((s) => [s.start, s.end]))].sort((a, b) => a - b)
  const pieces: Piece[] = []
  for (let i = 0; i < cuts.length - 1; i++) {
    const start = cuts[i]
    const end = cuts[i + 1]
    let top: Span | null = null
    for (const s of valid) {
      if (s.start <= start && s.end >= end && (!top || s.order > top.order)) top = s
    }
    if (!top) continue
    const last = pieces[pieces.length - 1]
    if (last && last.id === top.id && last.end === start) last.end = end
    else pieces.push({ id: top.id, start, end })
  }
  return pieces
}
