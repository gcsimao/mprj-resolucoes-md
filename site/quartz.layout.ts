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

// Ordenação do Explorer: pastas de anos do mais recente para o mais antigo; demais em ordem alfabética
const explorerSortFn = (a: any, b: any) => {
  const segA = (a?.slugSegment ?? a?.displayName ?? "") as string
  const segB = (b?.slugSegment ?? b?.displayName ?? "") as string
  const isYearA = /^\d{4}$/.test(segA)
  const isYearB = /^\d{4}$/.test(segB)
  if (isYearA && isYearB) {
    return Number(segB) - Number(segA)
  }
  const isResA = /^res-\d+/.test(segA)
  const isResB = /^res-\d+/.test(segB)
  if (isResA && isResB) {
    return segB.localeCompare(segA, undefined, { numeric: true, sensitivity: "base" })
  }
  if ((!a.isFolder && !b.isFolder) || (a.isFolder && b.isFolder)) {
    return segA.localeCompare(segB, "pt-BR", { numeric: true, sensitivity: "base" })
  }
  return a.isFolder ? -1 : 1
}

export const sharedPageComponents: SharedLayout = {
  head: Component.Head(),
  header: [],
  afterBody: [],
  footer: Component.Footer({
    links: {
      "Portal Oficial MPRJ": "https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes",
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
      condition: (page) => page.fileData.slug !== "index",
    }),
    Component.ConditionalRender({
      component: Component.ContentMeta(),
      condition: (page) => page.fileData.slug !== "index",
    }),
    Component.TagList(),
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
      title: "Acervo de Resoluções",
      folderDefaultState: "collapsed",
      folderClickBehavior: "link",
      sortFn: explorerSortFn,
    }),
  ],
  right: [
    Component.Graph({
      localGraph: {
        drag: true,
        zoom: true,
        depth: 1,
        scale: 1.1,
        repelForce: 0.5,
        centerForce: 0.3,
        linkDistance: 30,
        fontSize: 0.6,
        opacityScale: 1,
        showTags: false,
      },
      globalGraph: {
        drag: true,
        zoom: true,
        depth: -1,
        scale: 0.9,
        repelForce: 0.5,
        centerForce: 0.3,
        linkDistance: 30,
        fontSize: 0.6,
        opacityScale: 1,
        showTags: false,
      },
    }),
    Component.DesktopOnly(Component.TableOfContents()),
    Component.Backlinks(),
  ],
}

export const defaultListPageLayout: PageLayout = {
  beforeBody: [
    Component.Breadcrumbs({ rootName: "Início" }),
    Component.ArticleTitle(),
    Component.ContentMeta(),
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
      title: "Acervo de Resoluções",
      folderDefaultState: "collapsed",
      folderClickBehavior: "link",
      sortFn: explorerSortFn,
    }),
  ],
  right: [],
}
