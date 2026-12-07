import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
// @ts-ignore
import script from "./scripts/graph.inline"
import style from "./styles/graph.scss"
import { i18n } from "../i18n"
import { classNames } from "../util/lang"

export interface D3Config {
  drag: boolean
  zoom: boolean
  depth: number
  scale: number
  repelForce: number
  centerForce: number
  linkDistance: number
  fontSize: number
  opacityScale: number
  removeTags: string[]
  showTags: boolean
  focusOnHover?: boolean
  enableRadial?: boolean
  excludePatterns?: string[]
  maxNodes?: number
}

interface GraphOptions {
  localGraph: Partial<D3Config> | undefined
  globalGraph: Partial<D3Config> | undefined
  enableGlobalGraph?: boolean
  enableFullscreenLocal?: boolean
}

const defaultOptions: GraphOptions = {
  enableGlobalGraph: false,
  enableFullscreenLocal: true,
  localGraph: {
    drag: true,
    zoom: true,
    depth: 1,
    scale: 1.05,
    repelForce: 0.85,
    centerForce: 0.25,
    linkDistance: 56,
    fontSize: 0.85,
    opacityScale: 2.2,
    showTags: false,
    removeTags: [],
    focusOnHover: true,
    enableRadial: false,
    excludePatterns: [],
    maxNodes: 80,
  },
  globalGraph: {
    drag: true,
    zoom: true,
    depth: 1,
    scale: 1.0,
    repelForce: 1.15,
    centerForce: 0.2,
    linkDistance: 78,
    fontSize: 0.95,
    opacityScale: 2.6,
    showTags: false,
    removeTags: [],
    focusOnHover: true,
    enableRadial: false,
    excludePatterns: [],
    maxNodes: 140,
  },
}

export default ((opts?: Partial<GraphOptions>) => {
  const Graph: QuartzComponent = ({ displayClass, cfg, fileData }: QuartzComponentProps) => {
    const enableGlobalGraph = opts?.enableGlobalGraph ?? defaultOptions.enableGlobalGraph ?? false
    const enableFullscreenLocal =
      opts?.enableFullscreenLocal ?? defaultOptions.enableFullscreenLocal ?? true
    const showFullscreen = enableGlobalGraph || enableFullscreenLocal
    const localGraph = { ...defaultOptions.localGraph, ...opts?.localGraph }
    const fullscreenGraph = {
      ...defaultOptions.globalGraph,
      ...opts?.localGraph,
      ...opts?.globalGraph,
      depth: enableGlobalGraph ? (opts?.globalGraph?.depth ?? -1) : (opts?.localGraph?.depth ?? 1),
      scale: opts?.globalGraph?.scale ?? 1.0,
      linkDistance: opts?.globalGraph?.linkDistance ?? 78,
      repelForce: opts?.globalGraph?.repelForce ?? 1.15,
      fontSize: opts?.globalGraph?.fontSize ?? 0.95,
      opacityScale: opts?.globalGraph?.opacityScale ?? 2.6,
      focusOnHover: true,
      maxNodes: opts?.globalGraph?.maxNodes ?? 140,
    }
    const pageTitle = String(fileData.frontmatter?.title ?? i18n(cfg.locale).components.graph.title)

    return (
      <div class={classNames(displayClass, "graph")}>
        <h3>{i18n(cfg.locale).components.graph.title}</h3>
        <div class="graph-outer">
          <div class="graph-canvas-wrap">
            <div class="graph-container" data-cfg={JSON.stringify(localGraph)}></div>
            {showFullscreen && (
              <button
                type="button"
                class="global-graph-icon"
                aria-label="Expandir grafo em tela cheia"
                title="Expandir grafo em tela cheia"
              >
                <svg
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
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              </button>
            )}
          </div>
          <div class="graph-hover-caption" aria-live="polite">
            Passe o mouse em um nó
          </div>
        </div>
        {showFullscreen && (
          <div class="global-graph-outer" role="dialog" aria-modal="true" aria-label="Grafo expandido">
            <div class="global-graph-modal">
              <div class="global-graph-header">
                <div class="global-graph-title-group">
                  <strong class="global-graph-title">{pageTitle}</strong>
                  <span class="global-graph-stats" aria-live="polite"></span>
                </div>
                <div class="global-graph-controls">
                  {!enableGlobalGraph && (
                    <div class="graph-depth-control" role="group" aria-label="Profundidade do grafo">
                      <span class="graph-depth-label">Profundidade:</span>
                      <button type="button" class="graph-depth-btn is-active" data-depth="1" aria-pressed="true">
                        1
                      </button>
                      <button type="button" class="graph-depth-btn" data-depth="2" aria-pressed="false">
                        2
                      </button>
                      <button type="button" class="graph-depth-btn" data-depth="3" aria-pressed="false">
                        3
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    class="global-graph-close"
                    aria-label="Fechar grafo expandido"
                    title="Fechar (Esc)"
                  >
                    ✕
                  </button>
                </div>
              </div>
              <div class="global-graph-body">
                <div class="global-graph-canvas-wrap">
                  <div
                    class="global-graph-container"
                    data-cfg={JSON.stringify(fullscreenGraph)}
                  ></div>
                </div>
                <div class="graph-hover-caption graph-hover-caption-modal" aria-live="polite">
                  Passe o mouse em um nó · arraste para organizar · scroll para zoom · clique para abrir
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  Graph.css = style
  Graph.afterDOMLoaded = script

  return Graph
}) satisfies QuartzComponentConstructor
