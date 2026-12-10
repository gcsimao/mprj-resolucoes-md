// Bloco completo de um artigo (menu "⋮" do artigo): caput + §§ + incisos/alíneas até o próximo
// artigo. Puro (sem DOM), testado em article-block.test.ts; a leitura do DOM fica em
// article-anchor-link.ts, que descreve cada irmão do parágrafo do artigo com BlockInfo.

/** Âncoras de artigo injetadas pelo build (#art-X e #adct-art-X). */
export const ARTICLE_ANCHOR_QUERY = 'span[id^="art-"], span[id^="adct-art-"]'

/** Elementos que encerram o bloco do artigo (além de outra âncora de artigo). */
const STOP_TAGS = new Set(["h1", "h2", "h3", "h4", "hr", "details"])

export interface BlockInfo {
  /** Nome da tag em minúsculas (p, ul, ol, h2, hr, details…). */
  tag: string
  /** O elemento contém (ou é) outra âncora de artigo. */
  hasArticleAnchor: boolean
  /** Oculto na tela (ex.: redação antiga escondida pela Leitura Limpa): pula, mas não encerra. */
  hidden: boolean
  /** Texto visível do elemento, já com "\n" entre parágrafos/incisos internos. */
  text: string
}

export function isBlockStop(block: Pick<BlockInfo, "tag" | "hasArticleAnchor">): boolean {
  return block.hasArticleAnchor || STOP_TAGS.has(block.tag.toLowerCase())
}

/** Espaços colapsados dentro de cada linha, linhas vazias removidas, "\n" entre blocos. */
export function normalizeBlockText(text: string): string {
  return text
    .replace(/ /g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
}

/**
 * Junta o parágrafo do artigo (`start`, sempre incluído) com os irmãos seguintes até a primeira
 * parada: outra âncora de artigo, título h1–h4, <hr>, <details> ou o fim da lista.
 */
export function collectArticleBlock(start: BlockInfo, siblings: Iterable<BlockInfo>): string {
  const parts: string[] = [start.text]
  for (const block of siblings) {
    if (isBlockStop(block)) break
    if (block.hidden) continue
    parts.push(block.text)
  }
  return normalizeBlockText(parts.join("\n"))
}

/** Limita o trecho a `max` caracteres, cortando numa palavra inteira e fechando com reticências. */
export function clampQuote(text: string, max: number): string {
  if (text.length <= max) return text
  const room = Math.max(0, max - 1)
  let cut = text.slice(0, room)
  const lastSpace = cut.search(/\s\S*$/)
  if (lastSpace > room * 0.6) cut = cut.slice(0, lastSpace)
  return `${cut.replace(/[\s,;:.\-–—]+$/u, "")}…`
}
