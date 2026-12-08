import { PageLayout, SharedLayout } from "./quartz/cfg"
import * as Component from "./quartz/components"
import { pathToRoot } from "./quartz/util/path"
import { h } from "preact"

// Botão de Home (no lugar do modo escuro, ao lado da busca — mesmo padrão do Design System MGP Pro / Integra)
const HomeButton: any = (props: any) => {
  const baseDir = pathToRoot(props?.fileData?.slug ?? "index")
  const isHome = props?.fileData?.slug === "index"
  return h(
    "a",
    {
      href: baseDir,
      class: "home-btn" + (isHome ? " is-home" : ""),
      title: "Página inicial",
      "aria-label": "Ir para a página inicial",
    },
    h(
      "svg",
      {
        xmlns: "http://www.w3.org/2000/svg",
        width: "17",
        height: "17",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      },
      h("path", { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" }),
      h("path", {
        d: "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
      }),
    ),
  )
}

// Identifica se a página atual é uma norma individual (evita exibir o Grafo em super-nós/índices)
const isNormativePage = (page: any): boolean => {
  const s = ((page?.fileData?.slug as string) ?? "").replace(/^\//, "").replace(/\/$/, "")
  if (
    !s ||
    s === "index" ||
    s === "indice" ||
    s === "404" ||
    s.startsWith("tags/") ||
    s.startsWith("areas/") ||
    s === "areas" ||
    s.endsWith("/index") ||
    s === "resolucoes" ||
    s === "conjuntas" ||
    s === "cnmp" ||
    s === "referencia-base" ||
    /^(?:resolucoes|conjuntas|cnmp)\/\d{4}$/.test(s)
  ) {
    return false
  }
  return true
}

// Diplomas da Legislação Estruturante (referencia-base/ref-*): tratados como página normativa
// (cabeçalho .mgp-norma-header, Backlinks, TOC e CleanViewToggle), mas sem Grafo Local (evita super-nó).
// O índice referencia-base/index continua como página de índice comum (isNormativePage = false).
const isReferenciaPage = (page: any): boolean => {
  const s = ((page?.fileData?.slug as string) ?? "").replace(/^\//, "").replace(/\/$/, "")
  return /^referencia-base\/ref-[a-z0-9-]+$/.test(s)
}

// Ordenação do Explorer (100% autocontida, sem variáveis externas, pois o Quartz serializa sortFn.toString())
const explorerSortFn = (a: any, b: any) => {
  const order: Record<string, number> = {
    areas: 1,
    resolucoes: 2,
    conjuntas: 3,
    cnmp: 4,
    "referencia-base": 5,
    indice: 6,
  }
  const segA = (a?.slugSegment ?? a?.displayName ?? "") as string
  const segB = (b?.slugSegment ?? b?.displayName ?? "") as string
  const ordA = order[segA]
  const ordB = order[segB]
  if (ordA !== undefined && ordB !== undefined) return ordA - ordB
  if (ordA !== undefined) return -1
  if (ordB !== undefined) return 1

  // Árvore Área → Tema: agrupadores "Geral" (atos sem tema) e "Sem classificação" sempre no fim
  const lastA = segA === "geral" || segA === "sem-classificacao"
  const lastB = segB === "geral" || segB === "sem-classificacao"
  if (lastA !== lastB) return lastA ? 1 : -1

  const isYearA = /^\d{4}$/.test(segA)
  const isYearB = /^\d{4}$/.test(segB)
  if (isYearA && isYearB) {
    return Number(segB) - Number(segA)
  }
  const isResA = /^(?:res|conj|cnmp-(?:res|conj))-\d+/.test(segA)
  const isResB = /^(?:res|conj|cnmp-(?:res|conj))-\d+/.test(segB)
  if (isResA && isResB) {
    return segB.localeCompare(segA, undefined, { numeric: true, sensitivity: "base" })
  }
  if ((!a.isFolder && !b.isFolder) || (a.isFolder && b.isFolder)) {
    return segA.localeCompare(segB, "pt-BR", { numeric: true, sensitivity: "base" })
  }
  return a.isFolder ? -1 : 1
}

// Explorer: pastas de ano (resolucoes/2026, conjuntas/2020, cnmp/2019...) mostram só o ano no menu,
// já que a pasta-mãe ("Resoluções GPGJ (por Ano)") diz de qual acervo se trata. O título completo
// da página ("Resoluções de 2026") continua no cabeçalho e na trilha. Autocontida (serializada).
const explorerMapFn = (node: any) => {
  if (node?.isFolder && /^\d{4}$/.test(node?.slugSegment ?? "")) {
    node.displayName = node.slugSegment
  }
  return node
}

export const sharedPageComponents: SharedLayout = {
  head: Component.Head(),
  header: [],
  afterBody: [Component.AiChat()],
  footer: Component.Footer({
    links: {
      "Portal Oficial MPRJ": "https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes",
      "Portal Oficial CNMP": "https://www.cnmp.mp.br/portal/atos-e-normas-separador/atos-e-normas",
      "Repositório GitHub": "https://github.com/gcsimao/mprj-resolucoes-md",
    },
  }),
}

export const defaultContentPageLayout: PageLayout = {
  beforeBody: [
    Component.ConditionalRender({
      component: Component.Breadcrumbs({ rootName: "Início" }),
      condition: (page) => page.fileData.slug !== "index",
    }),
    Component.ConditionalRender({
      component: Component.ArticleTitle(),
      condition: (page) => page.fileData.slug !== "index" && !isNormativePage(page),
    }),
    Component.ConditionalRender({
      component: Component.ContentMeta(),
      condition: (page) => page.fileData.slug !== "index",
    }),
    Component.ConditionalRender({
      component: Component.TagList(),
      condition: (page) => !isNormativePage(page),
    }),
    Component.ConditionalRender({
      component: Component.CleanViewToggle(),
      condition: isNormativePage,
    }),
    Component.PageFind(),
  ],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        {
          Component: Component.Search(),
          grow: true,
        },
        { Component: HomeButton },
      ],
    }),
    Component.Explorer({
      title: "Acervo Normativo",
      folderDefaultState: "collapsed",
      folderClickBehavior: "link",
      sortFn: explorerSortFn,
      mapFn: explorerMapFn,
    }),
  ],
  right: [
    Component.ConditionalRender({
      component: Component.Graph({
        enableGlobalGraph: false,
        enableFullscreenLocal: true,
        localGraph: {
          drag: true,
          zoom: true,
          depth: 1,
          scale: 1.0,
          repelForce: 0.65,
          centerForce: 0.05,
          linkDistance: 58,
          fontSize: 0.82,
          opacityScale: 1.6,
          showTags: false,
          focusOnHover: true,
          removeTags: ["status/vigente", "status/alterada", "status/exaurida", "status/revogada"],
          excludePatterns: ["index", "indice", "graph/INDICE", "areas/*"],
          maxNodes: 80,
        },
        globalGraph: {
          depth: 1,
          scale: 1.0,
          repelForce: 0.85,
          centerForce: 0.04,
          linkDistance: 84,
          fontSize: 0.9,
          opacityScale: 1.8,
          showTags: false,
          focusOnHover: true,
          removeTags: ["status/vigente", "status/alterada", "status/exaurida", "status/revogada"],
          excludePatterns: ["index", "indice", "graph/INDICE", "areas/*"],
          maxNodes: 140,
        },
      }),
      condition: (page) => isNormativePage(page) && !isReferenciaPage(page),
    }),
    Component.DesktopOnly(Component.TableOfContents()),
    Component.ConditionalRender({
      component: Component.Backlinks({ hideWhenEmpty: true, excludeIndexPages: true }),
      condition: isNormativePage,
    }),
  ],
}

export const defaultListPageLayout: PageLayout = {
  beforeBody: [
    Component.Breadcrumbs({ rootName: "Início" }),
    Component.ArticleTitle(),
    Component.ContentMeta(),
    Component.PageFind(),
  ],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        {
          Component: Component.Search(),
          grow: true,
        },
        { Component: HomeButton },
      ],
    }),
    Component.Explorer({
      title: "Acervo Normativo",
      folderDefaultState: "collapsed",
      folderClickBehavior: "link",
      sortFn: explorerSortFn,
      mapFn: explorerMapFn,
    }),
  ],
  // "Nesta página" nas páginas de pasta (ex.: areas/<area>/index): o TOC só aparece quando a
  // página tem seções (##); índices de ano/tag sem seções seguem com a coluna direita vazia.
  right: [Component.DesktopOnly(Component.TableOfContents())],
}
