// Cabeçalho global (FEAT-013): barra fixa de ponta a ponta, renderizada antes de #quartz-root
// (ver renderPage.tsx). Esquerda: Início + título; direita: Meu Acervo, Filtrar, Tema,
// Configurações e Entrar. O painel "Meu Acervo" (FEAT-022) é o NotesPanel.tsx; aqui fica só o botão.
// A modal do Filtro e o popover de Entrar são montados por JS direto no <body> (fora desta barra),
// para não herdarem o z-index dela e ficarem acima do painel do Assistente IA.
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { FullSlug, pathToRoot } from "../util/path"
import style from "./styles/top-header.scss"
// @ts-ignore
import themeScript from "./scripts/top-header-theme.inline"
// @ts-ignore
import script from "./scripts/top-header.inline"

const svgProps = {
  xmlns: "http://www.w3.org/2000/svg",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "2",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true",
} as const

const HomeIcon = () => (
  <svg {...svgProps} width="18" height="18">
    <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
    <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
)

const AcervoIcon = () => (
  <svg {...svgProps} width="16" height="16">
    <path d="M10 2v8l3-3 3 3V2" />
    <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
  </svg>
)

const FilterIcon = () => (
  <svg {...svgProps} width="16" height="16">
    <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
  </svg>
)

const SunIcon = () => (
  <svg {...svgProps} width="16" height="16" class="mgp-theme-icon mgp-theme-icon--sun">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
)

const MoonIcon = () => (
  <svg {...svgProps} width="16" height="16" class="mgp-theme-icon mgp-theme-icon--moon">
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
  </svg>
)

const GearIcon = () => (
  <svg {...svgProps} width="16" height="16">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)

const UserIcon = () => (
  <svg {...svgProps} width="16" height="16">
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </svg>
)

export default (() => {
  const TopHeader: QuartzComponent = ({ fileData, cfg }: QuartzComponentProps) => {
    const slug = (fileData.slug ?? "index") as FullSlug
    const baseDir = pathToRoot(slug)
    const isHome = slug === "index"
    return (
      <div class="mgp-top-header" role="banner" data-base-url={baseDir}>
        <div class="mgp-top-header-inner">
          <a
            href={baseDir}
            class={"mgp-top-header-home" + (isHome ? " is-active" : "")}
            aria-current={isHome ? "page" : undefined}
            title="Ir para a página inicial"
          >
            <span class="mgp-top-header-home-icon" aria-label="Início" role="img">
              <HomeIcon />
            </span>
            <span class="mgp-top-header-title">{cfg.pageTitle}</span>
          </a>

          <div class="mgp-header-actions">
            <button
              type="button"
              class="mgp-header-btn mgp-notes-trigger"
              aria-expanded="false"
              aria-controls="mgp-notes-panel"
              aria-label="Meu Acervo: notas, grifos e favoritos"
              title="Meu Acervo: notas, grifos e favoritos"
            >
              <AcervoIcon />
              <span class="mgp-header-btn-label">Meu Acervo</span>
              <span class="mgp-header-badge" hidden aria-hidden="true"></span>
            </button>

            <button
              type="button"
              class="mgp-header-btn mgp-filter-trigger"
              aria-haspopup="dialog"
              aria-label="Filtrar acervo"
              title="Filtrar o acervo por situação, acervo, área, tema e ano"
            >
              <FilterIcon />
              <span class="mgp-header-btn-label">Filtrar</span>
              <span class="mgp-header-badge" hidden aria-hidden="true"></span>
            </button>

            <button
              type="button"
              class="mgp-header-btn mgp-header-btn--icon mgp-theme-toggle"
              aria-label="Mudar para tema escuro"
              title="Mudar para tema escuro"
            >
              <SunIcon />
              <MoonIcon />
            </button>

            <button
              type="button"
              class="mgp-header-btn mgp-header-btn--icon mgp-settings-trigger"
              aria-haspopup="dialog"
              aria-label="Configurações"
              title="Configurações"
            >
              <GearIcon />
            </button>

            <button
              type="button"
              class="mgp-header-btn mgp-auth-trigger"
              aria-haspopup="dialog"
              aria-expanded="false"
              title="Entrar com sua conta"
            >
              <UserIcon />
              <span class="mgp-header-btn-label mgp-auth-label">Entrar</span>
              {/* Conectado: o script troca o ícone/rótulo pelo avatar + pontinho de estado da nuvem */}
              <span class="mgp-auth-avatar" aria-hidden="true" hidden></span>
              <span class="mgp-auth-dot" aria-hidden="true" hidden></span>
            </button>
          </div>
        </div>
      </div>
    )
  }

  TopHeader.css = style
  TopHeader.beforeDOMLoaded = themeScript
  TopHeader.afterDOMLoaded = script
  return TopHeader
}) satisfies QuartzComponentConstructor
