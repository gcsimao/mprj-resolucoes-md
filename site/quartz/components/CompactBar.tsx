// Barra compacta no topo do conteúdo (FEAT-023), no padrão MGP Pro em tela estreita: quando as
// colunas laterais recolhem (html.ai-compact-left / ai-compact-right, decididas em
// scripts/compact-layout.ts), os controles delas reaparecem aqui, nesta ordem:
// Sumário do Acervo (esquerda) · Pesquisar (meio) · Nesta seção (direita).
// Casca estática (sobrevive ao micromorph); quem mostra cada zona é o CSS, pelas classes do <html>.
// Os popovers são criados sob demanda pelo scripts/compact-bar.inline.ts.
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import style from "./styles/compact-bar.scss"
// @ts-ignore
import script from "./scripts/compact-bar.inline"
// @ts-ignore
import preScript from "./scripts/compact-pre.inline"

const Chevron = () => (
  <svg
    class="mgp-compact-chevron"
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
    <path d="m6 9 6 6 6-6" />
  </svg>
)

export default (() => {
  const CompactBar: QuartzComponent = ({ fileData }: QuartzComponentProps) => {
    // Mesma condição do TableOfContents: sem sumário na página, não há "Nesta seção"
    const hasToc = Array.isArray(fileData.toc) && fileData.toc.length > 0
    return (
      <div class={hasToc ? "mgp-compact-bar has-toc" : "mgp-compact-bar"}>
        <div class="mgp-compact-bar-inner">
          <button
            type="button"
            class="mgp-compact-btn mgp-compact-acervo"
            aria-haspopup="dialog"
            aria-expanded="false"
            aria-controls="mgp-compact-popover-acervo"
            title="Sumário do Acervo Normativo"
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
              <path d="M21 12h-8" />
              <path d="M21 6H8" />
              <path d="M21 18h-8" />
              <path d="M3 6v4c0 1.1.9 2 2 2h3" />
              <path d="M3 10v6c0 1.1.9 2 2 2h3" />
            </svg>
            <span class="mgp-compact-label">Sumário do Acervo</span>
            <Chevron />
          </button>
          <button
            type="button"
            class="mgp-compact-search"
            aria-label="Pesquisar no acervo (Ctrl+K)"
            title="Pesquisar no acervo (Ctrl+K)"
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
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <span class="mgp-compact-label">Pesquisar</span>
            <span class="mgp-compact-kbd" aria-hidden="true">
              Ctrl+K
            </span>
          </button>
          {hasToc && (
            <button
              type="button"
              class="mgp-compact-btn mgp-compact-toc"
              aria-haspopup="dialog"
              aria-expanded="false"
              aria-controls="mgp-compact-popover-toc"
              title="Sumário desta página"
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
                <path d="M3 12h.01" />
                <path d="M3 18h.01" />
                <path d="M3 6h.01" />
                <path d="M8 12h13" />
                <path d="M8 18h13" />
                <path d="M8 6h13" />
              </svg>
              <span class="mgp-compact-label">Nesta seção</span>
              <Chevron />
            </button>
          )}
        </div>
      </div>
    )
  }

  CompactBar.css = style
  CompactBar.beforeDOMLoaded = preScript
  CompactBar.afterDOMLoaded = script
  return CompactBar
}) satisfies QuartzComponentConstructor
