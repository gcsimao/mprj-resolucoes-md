import { QuartzTransformerPlugin } from "../types"
import {
  FullSlug,
  RelativeURL,
  SimpleSlug,
  TransformOptions,
  stripSlashes,
  simplifySlug,
  splitAnchor,
  transformLink,
} from "../../util/path"
import path from "path"
import fs from "fs"
import { visit } from "unist-util-visit"
import isAbsoluteUrl from "is-absolute-url"
import { Root } from "hast"

const imgDimCache = new Map<string, { width: number; height: number } | null>()

function readImageDimensions(filePath: string): { width: number; height: number } | null {
  if (imgDimCache.has(filePath)) return imgDimCache.get(filePath)!
  let result: { width: number; height: number } | null = null
  try {
    if (fs.existsSync(filePath)) {
      const fd = fs.openSync(filePath, "r")
      try {
        const buf = Buffer.alloc(65536)
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0)
        // PNG signature: 89 50 4E 47 0D 0A 1A 0A
        if (bytesRead >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
          result = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
        } else if (bytesRead >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
          // GIF
          result = { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
        } else if (bytesRead >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
          // JPEG: scan SOF0..SOF3 markers
          let offset = 2
          while (offset + 8 < bytesRead) {
            if (buf[offset] !== 0xff) {
              offset++
              continue
            }
            const marker = buf[offset + 1]
            if (marker >= 0xc0 && marker <= 0xc3) {
              result = { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) }
              break
            }
            if (offset + 3 >= bytesRead) break
            const segLen = buf.readUInt16BE(offset + 2)
            if (segLen < 2) break
            offset += 2 + segLen
          }
        }
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch {
    result = null
  }
  imgDimCache.set(filePath, result)
  return result
}

interface Options {
  /** How to resolve Markdown paths */
  markdownLinkResolution: TransformOptions["strategy"]
  /** Strips folders from a link so that it looks nice */
  prettyLinks: boolean
  openLinksInNewTab: boolean
  lazyLoad: boolean
  externalLinkIcon: boolean
}

const defaultOptions: Options = {
  markdownLinkResolution: "absolute",
  prettyLinks: true,
  openLinksInNewTab: false,
  lazyLoad: false,
  externalLinkIcon: true,
}

export const CrawlLinks: QuartzTransformerPlugin<Partial<Options>> = (userOpts) => {
  const opts = { ...defaultOptions, ...userOpts }
  return {
    name: "LinkProcessing",
    htmlPlugins(ctx) {
      return [
        () => {
          return (tree: Root, file) => {
            const curSlug = simplifySlug(file.data.slug!)
            const outgoing: Set<SimpleSlug> = new Set()

            const transformOptions: TransformOptions = {
              strategy: opts.markdownLinkResolution,
              allSlugs: ctx.allSlugs,
            }

            visit(tree, "element", (node, _index, _parent) => {
              // rewrite all links
              if (
                node.tagName === "a" &&
                node.properties &&
                typeof node.properties.href === "string"
              ) {
                let dest = node.properties.href as RelativeURL
                const classes = (node.properties.className ?? []) as string[]
                const isExternal = isAbsoluteUrl(dest, { httpOnly: false })
                classes.push(isExternal ? "external" : "internal")

                if (isExternal && opts.externalLinkIcon) {
                  node.children.push({
                    type: "element",
                    tagName: "svg",
                    properties: {
                      "aria-hidden": "true",
                      class: "external-icon",
                      style: "max-width:0.8em;max-height:0.8em",
                      viewBox: "0 0 512 512",
                    },
                    children: [
                      {
                        type: "element",
                        tagName: "path",
                        properties: {
                          d: "M320 0H288V64h32 82.7L201.4 265.4 178.7 288 224 333.3l22.6-22.6L448 109.3V192v32h64V192 32 0H480 320zM32 32H0V64 480v32H32 456h32V480 352 320H424v32 96H64V96h96 32V32H160 32z",
                        },
                        children: [],
                      },
                    ],
                  })
                }

                // Check if the link has alias text
                if (
                  node.children.length === 1 &&
                  node.children[0].type === "text" &&
                  node.children[0].value !== dest
                ) {
                  // Add the 'alias' class if the text content is not the same as the href
                  classes.push("alias")
                }
                node.properties.className = classes

                if (isExternal && opts.openLinksInNewTab) {
                  node.properties.target = "_blank"
                  node.properties.rel = "noopener noreferrer"
                }

                // don't process external links or intra-document anchors
                const isInternal = !(
                  isAbsoluteUrl(dest, { httpOnly: false }) || dest.startsWith("#")
                )
                if (isInternal) {
                  dest = node.properties.href = transformLink(
                    file.data.slug!,
                    dest,
                    transformOptions,
                  )

                  // url.resolve is considered legacy
                  // WHATWG equivalent https://nodejs.dev/en/api/v18/url/#urlresolvefrom-to
                  const url = new URL(dest, "https://base.com/" + stripSlashes(curSlug, true))
                  const canonicalDest = url.pathname
                  let [destCanonical, _destAnchor] = splitAnchor(canonicalDest)
                  if (destCanonical.endsWith("/")) {
                    destCanonical += "index"
                  }

                  // need to decodeURIComponent here as WHATWG URL percent-encodes everything
                  const full = decodeURIComponent(stripSlashes(destCanonical, true)) as FullSlug
                  const simple = simplifySlug(full)
                  outgoing.add(simple)
                  node.properties["data-slug"] = full
                }

                // rewrite link internals if prettylinks is on
                if (
                  opts.prettyLinks &&
                  isInternal &&
                  node.children.length === 1 &&
                  node.children[0].type === "text" &&
                  !node.children[0].value.startsWith("#")
                ) {
                  node.children[0].value = path.basename(node.children[0].value)
                }
              }

              // transform all other resources that may use links
              if (
                ["img", "video", "audio", "iframe"].includes(node.tagName) &&
                node.properties &&
                typeof node.properties.src === "string"
              ) {
                if (opts.lazyLoad) {
                  node.properties.loading = "lazy"
                }

                if (!isAbsoluteUrl(node.properties.src, { httpOnly: false })) {
                  let dest = node.properties.src as RelativeURL
                  dest = node.properties.src = transformLink(
                    file.data.slug!,
                    dest,
                    transformOptions,
                  )
                  node.properties.src = dest

                  // Injeta width/height intrínsecos para zerar CLS e evitar deslocamento em saltos de âncora/TOC
                  const wProp = node.properties.width
                  const hProp = node.properties.height
                  if (
                    node.tagName === "img" &&
                    (!wProp || wProp === "auto") &&
                    (!hProp || hProp === "auto")
                  ) {
                    const cleanDest = decodeURIComponent(dest.split(/[?#]/)[0])
                    const baseName = path.basename(cleanDest)
                    const candidates = [
                      path.join(ctx.argv.directory, cleanDest.replace(/^(\.\.\/)+|^\.\//, "")),
                      path.join(ctx.argv.directory, "assets", baseName),
                    ]
                    for (const candidate of candidates) {
                      const dims = readImageDimensions(candidate)
                      if (dims && dims.width > 0 && dims.height > 0) {
                        node.properties.width = dims.width
                        node.properties.height = dims.height
                        break
                      }
                    }
                  }
                }
              }
            })

            file.data.links = [...outgoing]
          }
        },
      ]
    },
  }
}

declare module "vfile" {
  interface DataMap {
    links: SimpleSlug[]
  }
}
