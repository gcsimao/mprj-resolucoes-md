import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/page-find.scss"
// @ts-ignore
import script from "./scripts/page-find.inline"
import { classNames } from "../util/lang"

function isIndexLikeSlug(rawSlug: string): boolean {
  const s = (rawSlug || "").replace(/^\/+|\/+$/g, "")
  if (
    !s ||
    s === "index" ||
    s === "indice" ||
    s === "graph/INDICE" ||
    s === "areas" ||
    s.startsWith("areas/") ||
    s === "temas" ||
    s.startsWith("temas/") ||
    s === "tags" ||
    s.startsWith("tags/") ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    s.endsWith("/index") ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}(?:\/index)?$/.test(s)
  ) {
    return true
  }
  return false
}

export default (() => {
  const PageFind: QuartzComponent = ({ fileData, displayClass }: QuartzComponentProps) => {
    const slug = (fileData.slug ?? "").replace(/^\/+|\/+$/g, "")
    if (!slug || slug === "404" || slug === "index") return null

    const isIndex = isIndexLikeSlug(slug)

    if (isIndex) {
      return (
        <div
          class={classNames(displayClass, "mgp-page-find", "mgp-page-find--index")}
          data-mode="index"
          data-slug={slug}
        >
          <div class="mgp-find-bar" role="search" aria-label="Filtrar itens desta página">
            <svg
              class="mgp-find-icon"
              xmlns="http://www.w3.org/2000/svg"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
            </svg>
            <input
              type="search"
              class="mgp-find-input"
              placeholder="Filtrar nesta página (ex.: dir const, 2024, 2227)..."
              aria-label="Filtrar itens desta página"
              autocomplete="off"
              data-lpignore="true"
              data-1p-ignore="true"
              data-form-type="search"
            />
            <span class="mgp-find-count" aria-live="polite" hidden></span>
            <kbd class="mgp-find-kbd" aria-hidden="true" title="Atalho: /">
              /
            </kbd>
            <button
              type="button"
              class="mgp-find-clear mgp-btn-utility"
              aria-label="Limpar filtro"
              title="Limpar filtro (Esc)"
              hidden
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
          <div class="mgp-find-empty" role="status" aria-live="polite" hidden>
            <div class="mgp-find-empty-main">
              <svg
                class="mgp-find-empty-icon"
                xmlns="http://www.w3.org/2000/svg"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4" />
                <path d="M12 8h.01" />
              </svg>
              <span class="mgp-find-empty-text"></span>
            </div>
            <button type="button" class="mgp-find-empty-reset mgp-btn-tertiary">
              Limpar filtro
            </button>
          </div>
        </div>
      )
    }

    return (
      <div
        class={classNames(displayClass, "mgp-page-find", "mgp-page-find--norm")}
        data-mode="norm"
        data-slug={slug}
      >
        <div class="mgp-find-trigger-row">
          <button
            type="button"
            class="mgp-find-trigger"
            aria-expanded="false"
            aria-controls="mgp-find-floating"
            title="Buscar no texto desta norma (atalho: /)"
          >
            <svg
              class="mgp-find-icon"
              xmlns="http://www.w3.org/2000/svg"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <span>Buscar na norma</span>
            <kbd class="mgp-find-kbd" aria-hidden="true">
              /
            </kbd>
          </button>
        </div>

        <div
          id="mgp-find-floating"
          class="mgp-find-floating"
          role="search"
          aria-label="Buscar no texto desta norma"
          hidden
        >
          <svg
            class="mgp-find-icon"
            xmlns="http://www.w3.org/2000/svg"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            class="mgp-find-input"
            placeholder="Buscar no texto (ex.: dir const)..."
            aria-label="Buscar no texto desta norma"
            autocomplete="off"
            data-lpignore="true"
            data-1p-ignore="true"
            data-form-type="search"
          />
          <span class="mgp-find-count" aria-live="polite"></span>
          <div class="mgp-find-nav">
            <button
              type="button"
              class="mgp-find-prev mgp-btn-utility"
              aria-label="Ocorrência anterior"
              title="Anterior (Shift+Enter)"
              disabled
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m18 15-6-6-6 6" />
              </svg>
            </button>
            <button
              type="button"
              class="mgp-find-next mgp-btn-utility"
              aria-label="Próxima ocorrência"
              title="Próxima (Enter)"
              disabled
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              class="mgp-find-close mgp-btn-utility"
              aria-label="Fechar busca"
              title="Fechar (Esc)"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    )
  }

  PageFind.afterDOMLoaded = script
  PageFind.css = style

  return PageFind
}) satisfies QuartzComponentConstructor
