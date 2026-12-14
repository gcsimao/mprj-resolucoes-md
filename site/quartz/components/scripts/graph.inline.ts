import type { ContentDetails } from "../../plugins/emitters/contentIndex"
import {
  SimulationNodeDatum,
  SimulationLinkDatum,
  Simulation,
  forceSimulation,
  forceManyBody,
  forceCenter,
  forceLink,
  forceCollide,
  forceRadial,
  zoomIdentity,
  select,
  drag,
  zoom,
} from "d3"
import { Text, Graphics, Application, Container, Circle } from "pixi.js"
import { Group as TweenGroup, Tween as Tweened } from "@tweenjs/tween.js"
import { registerEscapeHandler, removeAllChildren } from "./util"
import { FullSlug, SimpleSlug, getFullSlug, resolveRelative, simplifySlug } from "../../util/path"
import { D3Config } from "../Graph"

type GraphicsInfo = {
  color: string
  gfx: Graphics
  alpha: number
  active: boolean
}

type NodeData = {
  id: SimpleSlug
  text: string
  shortText: string
  tags: string[]
} & SimulationNodeDatum

type SimpleLinkData = {
  source: SimpleSlug
  target: SimpleSlug
}

type LinkData = {
  source: NodeData
  target: NodeData
} & SimulationLinkDatum<NodeData>

type LinkRenderData = GraphicsInfo & {
  simulationData: LinkData
}

type NodeRenderData = GraphicsInfo & {
  simulationData: NodeData
  label: Text
}

function compactNodeLabel(fullTitle: string): string {
  return (fullTitle || "")
    .replace(/^Resolução Conjunta GPGJ\/CGMP nº\s*/i, "Conj. ")
    .replace(/^Resolução Conjunta CNMP nº\s*/i, "CNMP Conj. ")
    .replace(/^Resolução CNMP nº\s*/i, "CNMP ")
    .replace(/^Resolução GPGJ nº\s*/i, "GPGJ ")
    .replace(/^Resolução nº\s*/i, "Res. ")
    .trim()
}

const localStorageKey = "graph-visited"
function getVisited(): Set<SimpleSlug> {
  return new Set(JSON.parse(localStorage.getItem(localStorageKey) ?? "[]"))
}

function addToVisited(slug: SimpleSlug) {
  const visited = getVisited()
  visited.add(slug)
  localStorage.setItem(localStorageKey, JSON.stringify([...visited]))
}

type TweenNode = {
  update: (time: number) => void
  stop: () => void
}

function isExcludedGraphSlug(rawSlug: string, excludePatterns: string[] = []): boolean {
  const s = rawSlug.replace(/^\//, "").replace(/\/$/, "")
  if (
    s === "" ||
    s === "index" ||
    s === "indice" ||
    s === "graph/INDICE" ||
    s === "areas" ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    s.startsWith("referencia-base/") ||
    s.endsWith("/index") ||
    /^areas\/.+/.test(s) ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}(?:\/index)?$/.test(s) ||
    /^anos(?:\/\d{4})?(?:\/index)?$/.test(s)
  ) {
    return true
  }
  for (const pat of excludePatterns) {
    if (pat.endsWith("/*")) {
      if (s.startsWith(pat.slice(0, -1))) return true
    } else if (s === pat) {
      return true
    }
  }
  return false
}

async function renderGraph(
  graph: HTMLElement,
  fullSlug: FullSlug,
  opts: {
    depthOverride?: number
    captionEl?: HTMLElement | null
    defaultCaption?: string
    statsEl?: HTMLElement | null
  } = {},
) {
  const slug = simplifySlug(fullSlug)
  const visited = getVisited()
  removeAllChildren(graph)

  let {
    drag: enableDrag,
    zoom: enableZoom,
    depth,
    scale,
    repelForce,
    centerForce,
    linkDistance,
    fontSize,
    opacityScale,
    removeTags,
    showTags,
    focusOnHover,
    enableRadial,
    excludePatterns = [],
    maxNodes = 140,
  } = JSON.parse(graph.dataset["cfg"]!) as D3Config

  if (typeof opts.depthOverride === "number") {
    depth = opts.depthOverride
  }
  const requestedDepth = depth

  const data: Map<SimpleSlug, ContentDetails> = new Map(
    Object.entries<ContentDetails>(await fetchData)
      .map(([k, v]) => [simplifySlug(k as FullSlug), v] as [SimpleSlug, ContentDetails])
      .filter(([s]) => !isExcludedGraphSlug(s, excludePatterns)),
  )
  const links: SimpleLinkData[] = []
  const tags: SimpleSlug[] = []
  const validLinks = new Set(data.keys())

  const tweens = new Map<string, TweenNode>()
  for (const [source, details] of data.entries()) {
    const outgoing = details.links ?? []

    for (const dest of outgoing) {
      if (validLinks.has(dest)) {
        links.push({ source: source, target: dest })
      }
    }

    if (showTags) {
      const localTags = details.tags
        .filter((tag) => !removeTags.includes(tag))
        .map((tag) => simplifySlug(("tags/" + tag) as FullSlug))

      tags.push(...localTags.filter((tag) => !tags.includes(tag)))

      for (const tag of localTags) {
        links.push({ source: source, target: tag })
      }
    }
  }

  const neighbourhood = new Set<SimpleSlug>()
  const wl: (SimpleSlug | "__SENTINEL")[] = [slug, "__SENTINEL"]
  let capped = false
  if (depth >= 0) {
    while (depth >= 0 && wl.length > 0) {
      const cur = wl.shift()!
      if (cur === "__SENTINEL") {
        depth--
        if (wl.length > 0) wl.push("__SENTINEL")
      } else {
        if (neighbourhood.has(cur)) continue
        if (neighbourhood.size >= maxNodes) {
          capped = true
          break
        }
        neighbourhood.add(cur)
        if (depth > 0) {
          const outgoing = links.filter((l) => l.source === cur)
          const incoming = links.filter((l) => l.target === cur)
          for (const l of outgoing) {
            if (!neighbourhood.has(l.target)) wl.push(l.target)
          }
          for (const l of incoming) {
            if (!neighbourhood.has(l.source)) wl.push(l.source)
          }
        }
      }
    }
  } else {
    validLinks.forEach((id) => neighbourhood.add(id))
    if (showTags) tags.forEach((tag) => neighbourhood.add(tag))
  }

  const nodes = [...neighbourhood].map((url) => {
    const text = url.startsWith("tags/") ? "#" + url.substring(5) : (data.get(url)?.title ?? url)
    return {
      id: url,
      text,
      shortText: compactNodeLabel(text),
      tags: data.get(url)?.tags ?? [],
    }
  })
  const graphData: { nodes: NodeData[]; links: LinkData[] } = {
    nodes,
    links: links
      .filter((l) => neighbourhood.has(l.source) && neighbourhood.has(l.target))
      .map((l) => ({
        source: nodes.find((n) => n.id === l.source)!,
        target: nodes.find((n) => n.id === l.target)!,
      })),
  }

  if (opts.statsEl) {
    const depthTxt = requestedDepth >= 0 ? ` · prof. ${requestedDepth}` : ""
    const capTxt = capped ? ` (limite ${maxNodes})` : ""
    opts.statsEl.textContent = `${graphData.nodes.length} norma(s) · ${graphData.links.length} conexão(ões)${depthTxt}${capTxt}`
  }

  const width = Math.max(graph.offsetWidth, 240)
  const height = Math.max(graph.offsetHeight, 240)

  // Física suave: menos gravidade central para arrastar e organizar nós sem voltarem bruscamente
  const simulation: Simulation<NodeData, LinkData> = forceSimulation<NodeData>(graphData.nodes)
    .velocityDecay(0.45)
    .force("charge", forceManyBody().strength(-110 * repelForce))
    .force("center", forceCenter().strength(centerForce))
    .force("link", forceLink(graphData.links).distance(linkDistance).strength(0.35))
    .force("collide", forceCollide<NodeData>((n) => nodeRadius(n) + 8).iterations(3))

  const radius = (Math.min(width, height) / 2) * 0.8
  if (enableRadial) simulation.force("radial", forceRadial(radius).strength(0.2))

  // precompute style prop strings as pixi doesn't support css variables
  const cssVars = [
    "--secondary",
    "--tertiary",
    "--gray",
    "--light",
    "--lightgray",
    "--dark",
    "--darkgray",
    "--bodyFont",
  ] as const
  const computedStyleMap = cssVars.reduce(
    (acc, key) => {
      acc[key] = getComputedStyle(document.documentElement).getPropertyValue(key)
      return acc
    },
    {} as Record<(typeof cssVars)[number], string>,
  )

  // calculate color
  const color = (d: NodeData) => {
    const isCurrent = d.id === slug
    if (isCurrent) {
      return computedStyleMap["--secondary"]
    } else if (visited.has(d.id) || d.id.startsWith("tags/")) {
      return computedStyleMap["--tertiary"]
    } else {
      return computedStyleMap["--gray"]
    }
  }

  function nodeRadius(d: NodeData) {
    const numLinks = graphData.links.filter(
      (l) => l.source.id === d.id || l.target.id === d.id,
    ).length
    const base = d.id === slug ? 6.5 : 4.8
    return Math.min(14, base + Math.sqrt(numLinks) * 1.35)
  }

  let hoveredNodeId: string | null = null
  let hoveredNeighbours: Set<string> = new Set()
  const linkRenderData: LinkRenderData[] = []
  const nodeRenderData: NodeRenderData[] = []
  function updateHoverInfo(newHoveredId: string | null) {
    hoveredNodeId = newHoveredId

    if (newHoveredId === null) {
      hoveredNeighbours = new Set()
      for (const n of nodeRenderData) {
        n.active = false
      }

      for (const l of linkRenderData) {
        l.active = false
      }
    } else {
      hoveredNeighbours = new Set()
      for (const l of linkRenderData) {
        const linkData = l.simulationData
        if (linkData.source.id === newHoveredId || linkData.target.id === newHoveredId) {
          hoveredNeighbours.add(linkData.source.id)
          hoveredNeighbours.add(linkData.target.id)
        }

        l.active = linkData.source.id === newHoveredId || linkData.target.id === newHoveredId
      }

      for (const n of nodeRenderData) {
        n.active = hoveredNeighbours.has(n.simulationData.id)
      }
    }
  }

  let dragStartTime = 0
  let dragging = false

  function renderLinks() {
    tweens.get("link")?.stop()
    const tweenGroup = new TweenGroup()

    for (const l of linkRenderData) {
      let alpha = 1

      // if we are hovering over a node, we want to highlight the immediate neighbours
      // with full alpha and the rest with default alpha
      if (hoveredNodeId) {
        alpha = l.active ? 1 : 0.2
      }

      l.color = l.active ? computedStyleMap["--gray"] : computedStyleMap["--lightgray"]
      tweenGroup.add(new Tweened<LinkRenderData>(l).to({ alpha }, 200))
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("link", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  function zoomLabelAlpha(k: number): number {
    // Texto oculto por padrão no zoom 1.0 (evita embolar); aparece gradualmente ao dar zoom
    const threshold = 1.35
    if (k < threshold) return 0
    return Math.min(1, ((k - threshold) * opacityScale) / 1.2)
  }

  function renderLabels() {
    tweens.get("label")?.stop()
    const tweenGroup = new TweenGroup()

    const defaultScale = 1 / scale
    const activeScale = defaultScale * 1.08
    const zoomAlpha = zoomLabelAlpha(currentTransform.k)
    for (const n of nodeRenderData) {
      const nodeId = n.simulationData.id

      if (hoveredNodeId === nodeId) {
        tweenGroup.add(
          new Tweened<Text>(n.label).to(
            {
              alpha: 1,
              scale: { x: activeScale, y: activeScale },
            },
            100,
          ),
        )
      } else {
        tweenGroup.add(
          new Tweened<Text>(n.label).to(
            {
              alpha: hoveredNodeId ? 0 : zoomAlpha,
              scale: { x: defaultScale, y: defaultScale },
            },
            100,
          ),
        )
      }
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("label", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  function renderNodes() {
    tweens.get("hover")?.stop()

    const tweenGroup = new TweenGroup()
    for (const n of nodeRenderData) {
      let alpha = 1

      // if we are hovering over a node, we want to highlight the immediate neighbours
      if (hoveredNodeId !== null && focusOnHover) {
        alpha = n.active ? 1 : 0.2
      }

      tweenGroup.add(new Tweened<Graphics>(n.gfx, tweenGroup).to({ alpha }, 200))
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("hover", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  function renderPixiFromD3() {
    renderNodes()
    renderLinks()
    renderLabels()
  }

  tweens.forEach((tween) => tween.stop())
  tweens.clear()

  const app = new Application()
  await app.init({
    width,
    height,
    antialias: true,
    autoStart: false,
    autoDensity: true,
    backgroundAlpha: 0,
    preference: "webgpu",
    resolution: window.devicePixelRatio,
    eventMode: "static",
  })
  graph.appendChild(app.canvas)

  const stage = app.stage
  stage.interactive = false

  const labelsContainer = new Container<Text>({ zIndex: 3, isRenderGroup: true })
  const nodesContainer = new Container<Graphics>({ zIndex: 2, isRenderGroup: true })
  const linkContainer = new Container<Graphics>({ zIndex: 1, isRenderGroup: true })
  stage.addChild(nodesContainer, labelsContainer, linkContainer)

  // Labels começam ocultos (alpha 0) e aparecem apenas no hover ou ao dar zoom >= 1.35
  for (const n of graphData.nodes) {
    const nodeId = n.id
    const isCurrentNode = nodeId === slug

    const label = new Text({
      interactive: false,
      eventMode: "none",
      text: n.shortText,
      alpha: 0,
      anchor: { x: 0.5, y: 1.35 },
      style: {
        fontSize: fontSize * 15,
        fontWeight: isCurrentNode ? "700" : "500",
        fill: isCurrentNode ? computedStyleMap["--secondary"] : computedStyleMap["--dark"],
        fontFamily: computedStyleMap["--bodyFont"],
      },
      resolution: window.devicePixelRatio * 4,
    })
    label.scale.set(1 / scale)

    const isTagNode = nodeId.startsWith("tags/")
    const r = nodeRadius(n)
    const gfx = new Graphics({
      interactive: true,
      label: nodeId,
      eventMode: "static",
      hitArea: new Circle(0, 0, Math.max(r + 5, 11)),
      cursor: "pointer",
    })
      .circle(0, 0, r)
      .fill({ color: isTagNode ? computedStyleMap["--light"] : color(n) })
      .on("pointerover", (e) => {
        updateHoverInfo(e.target.label)
        if (opts.captionEl) {
          opts.captionEl.textContent = isCurrentNode ? `${n.text} (atual)` : n.text
          opts.captionEl.classList.add("is-highlighted")
        }
        if (!dragging) {
          renderPixiFromD3()
        }
      })
      .on("pointerleave", () => {
        updateHoverInfo(null)
        if (opts.captionEl) {
          opts.captionEl.textContent = opts.defaultCaption || "Passe o mouse em um nó"
          opts.captionEl.classList.remove("is-highlighted")
        }
        if (!dragging) {
          renderPixiFromD3()
        }
      })

    if (isTagNode) {
      gfx.stroke({ width: 2, color: computedStyleMap["--tertiary"] })
    }

    nodesContainer.addChild(gfx)
    labelsContainer.addChild(label)

    const nodeRenderDatum: NodeRenderData = {
      simulationData: n,
      gfx,
      label,
      color: color(n),
      alpha: 1,
      active: false,
    }

    nodeRenderData.push(nodeRenderDatum)
  }

  for (const l of graphData.links) {
    const gfx = new Graphics({ interactive: false, eventMode: "none" })
    linkContainer.addChild(gfx)

    const linkRenderDatum: LinkRenderData = {
      simulationData: l,
      gfx,
      color: computedStyleMap["--lightgray"],
      alpha: 1,
      active: false,
    }

    linkRenderData.push(linkRenderDatum)
  }

  let currentTransform = zoomIdentity
  if (enableDrag) {
    select<HTMLCanvasElement, NodeData | undefined>(app.canvas).call(
      drag<HTMLCanvasElement, NodeData | undefined>()
        .container(() => app.canvas)
        .subject(() => graphData.nodes.find((n) => n.id === hoveredNodeId))
        .on("start", function dragstarted(event) {
          if (!event.active) simulation.alphaTarget(0.25).restart()
          event.subject.fx = event.subject.x
          event.subject.fy = event.subject.y
          event.subject.__initialDragPos = {
            x: event.subject.x,
            y: event.subject.y,
            fx: event.subject.fx,
            fy: event.subject.fy,
            evX: event.x,
            evY: event.y,
          }
          dragStartTime = Date.now()
          dragging = true
        })
        .on("drag", function dragged(event) {
          const initPos = event.subject.__initialDragPos
          event.subject.fx = initPos.x + (event.x - initPos.evX) / currentTransform.k
          event.subject.fy = initPos.y + (event.y - initPos.evY) / currentTransform.k
        })
        .on("end", function dragended(event) {
          if (!event.active) simulation.alphaTarget(0)
          const initPos = event.subject.__initialDragPos
          const dist = Math.hypot(event.x - initPos.evX, event.y - initPos.evY)
          dragging = false

          // Clique curto sem arrastar -> navega para a norma
          if (Date.now() - dragStartTime < 400 && dist < 6) {
            event.subject.fx = null
            event.subject.fy = null
            const node = graphData.nodes.find((n) => n.id === event.subject.id) as NodeData
            const targ = resolveRelative(fullSlug, node.id)
            window.spaNavigate(new URL(targ, window.location.toString()))
          }
          // Se o usuário realmente arrastou (dist >= 6px), mantém o nó onde foi solto para organizar livremente!
        }),
    )
  } else {
    for (const node of nodeRenderData) {
      node.gfx.on("click", () => {
        const targ = resolveRelative(fullSlug, node.simulationData.id)
        window.spaNavigate(new URL(targ, window.location.toString()))
      })
    }
  }

  if (enableZoom) {
    select<HTMLCanvasElement, NodeData>(app.canvas).call(
      zoom<HTMLCanvasElement, NodeData>()
        .extent([
          [0, 0],
          [width, height],
        ])
        .scaleExtent([0.25, 4])
        .on("zoom", ({ transform }) => {
          currentTransform = transform
          stage.scale.set(transform.k, transform.k)
          stage.position.set(transform.x, transform.y)

          // Labels só aparecem ao dar zoom (ou no hover)
          const scaleOpacity = zoomLabelAlpha(transform.k)
          for (const n of nodeRenderData) {
            if (hoveredNodeId === n.simulationData.id) {
              n.label.alpha = 1
            } else {
              n.label.alpha = hoveredNodeId ? 0 : scaleOpacity
            }
          }
        }),
    )
  }

  let stopAnimation = false
  function animate(time: number) {
    if (stopAnimation) return
    for (const n of nodeRenderData) {
      const { x, y } = n.simulationData
      // Atenção: x === 0 e y === 0 são válidos (nó único centralizado!) — nunca usar `!x || !y`
      if (x == null || y == null) continue
      n.gfx.position.set(x + width / 2, y + height / 2)
      if (n.label) {
        n.label.position.set(x + width / 2, y + height / 2)
      }
    }

    for (const l of linkRenderData) {
      const linkData = l.simulationData
      l.gfx.clear()
      l.gfx.moveTo(linkData.source.x! + width / 2, linkData.source.y! + height / 2)
      l.gfx
        .lineTo(linkData.target.x! + width / 2, linkData.target.y! + height / 2)
        .stroke({ alpha: l.alpha, width: 1, color: l.color })
    }

    tweens.forEach((t) => t.update(time))
    app.renderer.render(stage)
    requestAnimationFrame(animate)
  }

  requestAnimationFrame(animate)
  return () => {
    stopAnimation = true
    app.destroy()
  }
}

let localGraphCleanups: (() => void)[] = []
let globalGraphCleanups: (() => void)[] = []

function cleanupLocalGraphs() {
  for (const cleanup of localGraphCleanups) {
    cleanup()
  }
  localGraphCleanups = []
}

function cleanupGlobalGraphs() {
  for (const cleanup of globalGraphCleanups) {
    cleanup()
  }
  globalGraphCleanups = []
}

document.addEventListener("nav", async (e: CustomEventMap["nav"]) => {
  const slug = e.detail.url
  addToVisited(simplifySlug(slug))

  // Tamanho de cada quadro no momento do desenho: o canvas e o centro da física usam essa medida
  const renderedSize = new WeakMap<Element, string>()
  const sizeKey = (el: Element) => {
    const box = el as HTMLElement
    return `${box.offsetWidth}x${box.offsetHeight}`
  }

  async function renderLocalGraph() {
    cleanupLocalGraphs()
    const localGraphContainers = document.getElementsByClassName("graph-container")
    for (const container of localGraphContainers) {
      renderedSize.set(container, sizeKey(container))
      const outer = container.closest(".graph-outer")
      const captionEl = outer?.querySelector(".graph-hover-caption") as HTMLElement | null
      localGraphCleanups.push(
        await renderGraph(container as HTMLElement, slug, {
          captionEl,
          defaultCaption: "Passe o mouse em um nó",
        }),
      )
    }
  }

  await renderLocalGraph()
  const handleThemeChange = () => {
    void renderLocalGraph()
  }

  // A coluna lateral pode mudar de largura depois do desenho (layout compacto, painel da IA,
  // tabela larga, janela redimensionada ou quadro antes oculto): sem redesenhar, o grafo fica
  // descentralizado e cortado. Redesenha quando o quadro muda de tamanho de verdade.
  let resizeTimer: number | null = null
  const resizeObserver = new ResizeObserver((entries) => {
    const changed = entries.some((entry) => renderedSize.get(entry.target) !== sizeKey(entry.target))
    if (!changed) return
    if (resizeTimer !== null) window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => {
      resizeTimer = null
      void renderLocalGraph()
    }, 200)
  })
  for (const container of document.getElementsByClassName("graph-container")) {
    resizeObserver.observe(container)
  }
  window.addCleanup(() => {
    resizeObserver.disconnect()
    if (resizeTimer !== null) window.clearTimeout(resizeTimer)
  })

  document.addEventListener("themechange", handleThemeChange)
  window.addCleanup(() => {
    document.removeEventListener("themechange", handleThemeChange)
  })

  const containers = [...document.getElementsByClassName("global-graph-outer")] as HTMLElement[]
  if (containers.length > 0) {
    let activeModalDepth = 1

    function updateDepthButtons(container: HTMLElement, selectedDepth: number) {
      const buttons = container.querySelectorAll<HTMLButtonElement>(".graph-depth-btn")
      buttons.forEach((b) => {
        const d = Number(b.dataset.depth || "1")
        const isSel = d === selectedDepth
        b.classList.toggle("is-active", isSel)
        b.setAttribute("aria-pressed", String(isSel))
      })
    }

    let lastFocusedEl: HTMLElement | null = null

    function attachFocusTrap(container: HTMLElement): () => void {
      const trapHandler = (e: KeyboardEvent) => {
        if (e.key !== "Tab") return
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null)
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
      container.addEventListener("keydown", trapHandler)
      return () => container.removeEventListener("keydown", trapHandler)
    }

    async function renderExpandedGraph(depthOverride?: number) {
      const wasOpen = containers.some((c) => c.classList.contains("active"))
      if (!wasOpen && document.activeElement instanceof HTMLElement) {
        lastFocusedEl = document.activeElement
      }
      cleanupGlobalGraphs()
      const currentFullSlug = getFullSlug(window)
      if (typeof depthOverride === "number") {
        activeModalDepth = depthOverride
      }

      for (const container of containers) {
        container.classList.add("active")
        const sidebar = container.closest(".sidebar") as HTMLElement
        if (sidebar) {
          sidebar.style.zIndex = "1"
        }

        const graphContainer = container.querySelector(".global-graph-container") as HTMLElement | null
        const captionEl = container.querySelector(".graph-hover-caption-modal") as HTMLElement | null
        const statsEl = container.querySelector(".global-graph-stats") as HTMLElement | null
        updateDepthButtons(container, activeModalDepth)
        registerEscapeHandler(container, hideExpandedGraph)
        globalGraphCleanups.push(attachFocusTrap(container))
        if (!wasOpen) {
          const closeBtn = container.querySelector(".global-graph-close") as HTMLElement | null
          closeBtn?.focus({ preventScroll: true })
        }
        if (graphContainer) {
          const cfg = JSON.parse(graphContainer.dataset["cfg"] || "{}") as D3Config
          const useDepth = cfg.depth === -1 ? -1 : activeModalDepth
          globalGraphCleanups.push(
            await renderGraph(graphContainer, currentFullSlug, {
              depthOverride: useDepth,
              captionEl,
              defaultCaption: "Passe o mouse em um nó · arraste para organizar · scroll para zoom · clique para abrir",
              statsEl,
            }),
          )
        }
      }
    }

    function hideExpandedGraph() {
      cleanupGlobalGraphs()
      for (const container of containers) {
        container.classList.remove("active")
        const sidebar = container.closest(".sidebar") as HTMLElement
        if (sidebar) {
          sidebar.style.zIndex = ""
        }
      }
      if (lastFocusedEl && lastFocusedEl.isConnected) {
        lastFocusedEl.focus({ preventScroll: true })
      }
      lastFocusedEl = null
    }

    async function shortcutHandler(e: HTMLElementEventMap["keydown"]) {
      if (e.key === "g" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault()
        const anyOpen = containers.some((container) => container.classList.contains("active"))
        anyOpen ? hideExpandedGraph() : void renderExpandedGraph(1)
      }
    }

    const containerIcons = document.getElementsByClassName("global-graph-icon")
    Array.from(containerIcons).forEach((icon) => {
      const openHandler = () => {
        activeModalDepth = 1
        void renderExpandedGraph(1)
      }
      icon.addEventListener("click", openHandler)
      window.addCleanup(() => icon.removeEventListener("click", openHandler))
    })

    for (const container of containers) {
      const closeBtn = container.querySelector(".global-graph-close")
      if (closeBtn) {
        closeBtn.addEventListener("click", hideExpandedGraph)
        window.addCleanup(() => closeBtn.removeEventListener("click", hideExpandedGraph))
      }

      const onBackdropClick = (ev: MouseEvent) => {
        if (ev.target === container) hideExpandedGraph()
      }
      container.addEventListener("click", onBackdropClick)
      window.addCleanup(() => container.removeEventListener("click", onBackdropClick))

      const depthBtns = container.querySelectorAll<HTMLButtonElement>(".graph-depth-btn")
      depthBtns.forEach((btn) => {
        const onDepthClick = () => {
          const d = Number(btn.dataset.depth || "1")
          if (d !== activeModalDepth) {
            void renderExpandedGraph(d)
          }
        }
        btn.addEventListener("click", onDepthClick)
        window.addCleanup(() => btn.removeEventListener("click", onDepthClick))
      })
    }

    document.addEventListener("keydown", shortcutHandler)
    window.addCleanup(() => {
      document.removeEventListener("keydown", shortcutHandler)
      hideExpandedGraph()
    })
  }

  window.addCleanup(() => {
    cleanupLocalGraphs()
  })
})
