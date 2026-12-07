import { QuartzConfig } from "./quartz/cfg"
import * as Plugin from "./quartz/plugins"

/**
 * Quartz 4 Configuration — Acervo Público de Resoluções GPGJ do MPRJ
 * Design System baseado no MGP Pro / Integra (areia quente + vinho institucional + Inter local)
 */
const config: QuartzConfig = {
  configuration: {
    pageTitle: "Resoluções MPRJ",
    pageTitleSuffix: " · Acervo GPGJ",
    enableSPA: true,
    enablePopovers: true,
    analytics: null,
    locale: "pt-BR",
    baseUrl: "gcsimao.github.io/mprj-resolucoes-md",
    ignorePatterns: ["private", "templates", ".obsidian"],
    defaultDateType: "created",
    theme: {
      fontOrigin: "local",
      cdnCaching: false,
      typography: {
        header: "Inter",
        body: "Inter",
        code: "IBM Plex Mono",
      },
      colors: {
        lightMode: {
          light: "#F6F4F1",                        // --ds-canvas (fundo quente areia MGP Pro)
          lightgray: "#E5E0DA",                    // --ds-line-warm
          gray: "#706964",                         // --ds-text-label
          darkgray: "#2B2A29",                     // --ds-text
          dark: "#2B2A29",                         // --ds-text
          secondary: "#702826",                    // --ds-brand (vinho institucional)
          tertiary: "#4A1A19",                     // --ds-brand-dark
          highlight: "rgba(246, 241, 235, 0.95)",  // --ds-secondary-bg
          textHighlight: "#FEF08A",                // Amarelo pastel para busca
        },
        darkMode: {
          light: "#1C1A19",                        // Canvas escuro quente (chumbo)
          lightgray: "#332F2C",                    // Divisórias quentes no escuro
          gray: "#A39B93",                         // Metadados no escuro
          darkgray: "#E7E2DC",                     // Texto de leitura quente
          dark: "#F6F3EE",                         // Títulos claros quentes
          secondary: "#8AB7D1",                    // Azul petróleo claro para links
          tertiary: "#D0B89B",                     // Dourado areia no hover
          highlight: "rgba(183, 146, 102, 0.14)",  // Destaque suave dourado
          textHighlight: "rgba(186, 93, 1, 0.35)", // Marca-texto âmbar no escuro
        },
      },
    },
  },
  plugins: {
    transformers: [
      Plugin.FrontMatter(),
      Plugin.CreatedModifiedDate({
        priority: ["frontmatter", "filesystem"],
      }),
      Plugin.SyntaxHighlighting({
        theme: {
          light: "github-light",
          dark: "github-dark",
        },
        keepBackground: false,
      }),
      Plugin.ObsidianFlavoredMarkdown({ enableInHtmlEmbed: false, mermaid: false }),
      Plugin.GitHubFlavoredMarkdown(),
      Plugin.TableOfContents({
        maxDepth: 3,
        minEntries: 1,
        showByDefault: true,
        collapseByDefault: false,
      }),
      Plugin.CrawlLinks({
        markdownLinkResolution: "relative",
        prettyLinks: false,
        openLinksInNewTab: true,
      }),
      Plugin.Description(),
    ],
    filters: [Plugin.RemoveDrafts()],
    emitters: [
      Plugin.AliasRedirects(),
      Plugin.ComponentResources(),
      Plugin.ContentPage(),
      Plugin.FolderPage(),
      Plugin.TagPage(),
      Plugin.ContentIndex({
        enableSiteMap: true,
        enableRSS: true,
      }),
      Plugin.Assets(),
      Plugin.Static(),
      Plugin.Favicon(),
      Plugin.NotFoundPage(),
      // CustomOgImages desativado para manter o build rápido com 2.800+ páginas
    ],
  },
}

export default config
