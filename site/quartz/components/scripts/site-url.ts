// Endereço de uma página da wiki a partir do slug. Puro (sem DOM), testado em notes-export.test.ts.
// O site é gerado com prettyLinks: false, então toda página termina em ".html".

/**
 * `baseDir` é o caminho relativo até a raiz do site (ex.: ".", "..", "../.."), como o
 * `data-base-url` do cabeçalho. `hash` é o id de uma âncora da página (sem "#").
 */
export function slugUrl(baseDir: string, slug: string, hash?: string): string {
  const cleanSlug = slug
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.html$/i, "")
  const path = encodeURI(`${cleanSlug}.html`)
  const base = (baseDir || ".").trim().replace(/\/+$/, "") || "."
  const anchor = hash ? `#${encodeURIComponent(hash)}` : ""
  return `${base}/${path}${anchor}`
}
