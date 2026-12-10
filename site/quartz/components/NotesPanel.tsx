// Painel lateral esquerdo "Meu Acervo" (FEAT-022): Notas e Grifos + Favoritos.
// Aqui fica só a casca estática (para o micromorph não remover o painel a cada navegação);
// o conteúdo das abas, a abertura e a estrela de favoritar são do scripts/notes-panel.inline.ts.
// Usa <div> e não <header>/<footer>: o Quartz estiliza essas tags globalmente (GOTCHAS).
import { QuartzComponent, QuartzComponentConstructor } from "./types"
import style from "./styles/notes-panel.scss"
import starStyle from "./styles/bookmark-star.scss"
// @ts-ignore
import script from "./scripts/notes-panel.inline"

export default (() => {
  const NotesPanel: QuartzComponent = () => (
    <div id="mgp-notes-root">
      <div class="mgp-notes-backdrop" hidden></div>
      <div
        id="mgp-notes-panel"
        class="mgp-notes-panel"
        role="complementary"
        aria-label="Meu Acervo"
        tabIndex={-1}
        hidden
      >
        <div class="mgp-notes-head">
          <span class="mgp-notes-title">Meu Acervo</span>
          <button type="button" class="mgp-btn-utility mgp-notes-close" aria-label="Fechar Meu Acervo" title="Fechar">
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
        <div class="mgp-notes-tabs" role="tablist" aria-label="Seções do Meu Acervo">
          <button
            type="button"
            role="tab"
            id="mgp-notes-tab-notes"
            class="mgp-notes-tab"
            aria-controls="mgp-notes-pane-notes"
            aria-selected="true"
          >
            Notas e Grifos
          </button>
          <button
            type="button"
            role="tab"
            id="mgp-notes-tab-bookmarks"
            class="mgp-notes-tab"
            aria-controls="mgp-notes-pane-bookmarks"
            aria-selected="false"
            tabIndex={-1}
          >
            Favoritos
          </button>
        </div>
        <div id="mgp-notes-pane-notes" class="mgp-notes-pane" role="tabpanel" aria-labelledby="mgp-notes-tab-notes"></div>
        <div
          id="mgp-notes-pane-bookmarks"
          class="mgp-notes-pane"
          role="tabpanel"
          aria-labelledby="mgp-notes-tab-bookmarks"
          hidden
        ></div>
      </div>
    </div>
  )

  NotesPanel.css = style + starStyle
  NotesPanel.afterDOMLoaded = script
  return NotesPanel
}) satisfies QuartzComponentConstructor
