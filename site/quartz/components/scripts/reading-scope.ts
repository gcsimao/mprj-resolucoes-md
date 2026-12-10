// Onde a Barra Flutuante de Leitura (FEAT-021) pode atuar. Puro (sem DOM), testado em
// reading-scope.test.ts.

/** Ato normativo de uma das 3 coleções: <coleção>/<ano>/<slug>, nunca índice anual nem raiz. */
const NORM_PAGE_RE = /^(?:resolucoes|conjuntas|cnmp)\/\d{4}\/(?!index$)[^/]+$/
/** Diploma da Legislação Estruturante (CF/88 e leis). */
const REFERENCE_PAGE_RE = /^referencia-base\/ref-[a-z0-9-]+$/

export function normalizeReadingSlug(slug: string | null | undefined): string {
  return (slug ?? "").trim().replace(/^\/+|\/+$/g, "")
}

export function isReferenceSlug(slug: string | null | undefined): boolean {
  return REFERENCE_PAGE_RE.test(normalizeReadingSlug(slug))
}

/** Só páginas de norma e de lei: nada de Home, Área/Tema, Ano, Tags ou Índice. */
export function isReadingSlug(slug: string | null | undefined): boolean {
  const s = normalizeReadingSlug(slug)
  return NORM_PAGE_RE.test(s) || REFERENCE_PAGE_RE.test(s)
}

/** Texto principal da página (mesmo seletor do filtro global; ignora <article> de popovers). */
export const READING_ARTICLE_SELECTOR = ".page > #quartz-body > .center article"

/**
 * Trechos do article que NÃO são texto da norma: cabeçalho, callouts técnicos, controles de
 * interface e blocos injetados por outros scripts. Seleção ou grifo que toque um deles é ignorado.
 */
export const READING_EXCLUDED_SELECTOR = [
  "script",
  "style",
  "noscript",
  "svg",
  "button",
  "input",
  "textarea",
  "select",
  "pre",
  ".mgp-page-find",
  ".clean-view-bar",
  ".clean-para-eye-btn",
  ".mgp-title-fn-popover",
  ".mgp-title-fn-box",
  // Cabeçalho da norma: só a ementa é texto da norma (aceita grifo, citar e IA); selo, estrela,
  // título e metadados continuam de fora
  ".mgp-norma-header > :not(.mgp-norma-ementa)",
  ".callout",
  ".mgp-filter-empty-note",
  ".mgp-year-summary",
  "h2#detalhes-do-ato-normativo",
].join(", ")
