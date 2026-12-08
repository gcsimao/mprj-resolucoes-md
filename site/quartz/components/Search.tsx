import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/search.scss"
// @ts-ignore
import script from "./scripts/search.inline"
import { classNames } from "../util/lang"
import { i18n } from "../i18n"

export interface SearchOptions {
  enablePreview: boolean
}

const defaultOptions: SearchOptions = {
  enablePreview: true,
}

export default ((userOpts?: Partial<SearchOptions>) => {
  const Search: QuartzComponent = ({ displayClass, cfg }: QuartzComponentProps) => {
    const opts = { ...defaultOptions, ...userOpts }
    const searchPlaceholder = i18n(cfg.locale).components.search.searchBarPlaceholder
    return (
      <div class={classNames(displayClass, "search")}>
        <button
          type="button"
          class="search-button"
          title="Pesquisar no acervo (Ctrl+K)"
          aria-label="Pesquisar no acervo (Ctrl+K)"
        >
          <svg role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 19.9 19.7">
            <title>{i18n(cfg.locale).components.search.title}</title>
            <g class="search-path" fill="none">
              <path stroke-linecap="square" d="M18.5 18.3l-5.4-5.4" />
              <circle cx="8" cy="8" r="7" />
            </g>
          </svg>
          <p>{i18n(cfg.locale).components.search.title}</p>
        </button>
        <div class="search-container">
          <div class="search-space">
            <div class="mgp-search-bar-row">
              <input
                autocomplete="off"
                class="search-bar"
                name="search"
                type="search"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="search"
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
              />
              <label
                class="mgp-search-opt"
                title="Normas revogadas e exauridas ficam fora da busca por padrão"
              >
                <input type="checkbox" class="mgp-checkbox search-include-historical" />
                <span>Incluir revogadas/exauridas</span>
              </label>
            </div>
            <div class="mgp-search-filter-banner" role="status" hidden>
              <span class="mgp-search-filter-text"></span>
              <button type="button" class="mgp-btn-tertiary mgp-search-filter-clear">
                Limpar filtro
              </button>
            </div>
            <div class="search-layout" data-preview={opts.enablePreview}></div>
          </div>
        </div>
      </div>
    )
  }

  Search.afterDOMLoaded = script
  Search.css = style

  return Search
}) satisfies QuartzComponentConstructor
