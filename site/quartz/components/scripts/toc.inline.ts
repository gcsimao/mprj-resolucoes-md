function toggleToc(this: HTMLElement) {
  this.classList.toggle("collapsed")
  this.setAttribute(
    "aria-expanded",
    this.getAttribute("aria-expanded") === "true" ? "false" : "true",
  )
  const content = this.nextElementSibling as HTMLElement | undefined
  if (!content) return
  content.classList.toggle("collapsed")
}

function setupToc() {
  for (const toc of document.getElementsByClassName("toc")) {
    const button = toc.querySelector(".toc-header")
    const content = toc.querySelector(".toc-content")
    if (!button || !content) return
    button.addEventListener("click", toggleToc)
    window.addCleanup(() => button.removeEventListener("click", toggleToc))
  }
}

function setupTocScrollSync() {
  const allHeaders = Array.from(
    document.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]"),
  )
  if (allHeaders.length === 0) return

  const linkMap = new Map<string, NodeListOf<Element>>()
  for (const header of allHeaders) {
    if (!header.id) continue
    const links = document.querySelectorAll(`a[data-for="${CSS.escape(header.id)}"]`)
    if (links.length > 0) linkMap.set(header.id, links)
  }
  if (linkMap.size === 0) return

  let rafId: number | null = null

  const updateTocInView = () => {
    rafId = null
    const visibleHeaders: HTMLElement[] = []

    for (const header of allHeaders) {
      const links = linkMap.get(header.id)
      if (!links) continue
      if (header.offsetParent === null) {
        links.forEach((el) => el.classList.remove("in-view"))
      } else {
        visibleHeaders.push(header)
      }
    }

    if (visibleHeaders.length === 0) return

    const viewportH = window.innerHeight || document.documentElement.clientHeight
    const atBottom =
      window.scrollY > 0 &&
      window.scrollY + viewportH >= document.documentElement.scrollHeight - 4

    let lastActiveIdx = -1
    if (atBottom) {
      lastActiveIdx = visibleHeaders.length - 1
    } else {
      for (let i = 0; i < visibleHeaders.length; i++) {
        if (visibleHeaders[i].getBoundingClientRect().top <= viewportH) {
          lastActiveIdx = i
        }
      }
    }

    // Marcação contínua de 0 até lastActiveIdx: impede qualquer "buraco" em rolagens rápidas
    for (let i = 0; i < visibleHeaders.length; i++) {
      const links = linkMap.get(visibleHeaders[i].id)
      if (!links) continue
      const isInView = i <= lastActiveIdx
      links.forEach((el) => el.classList.toggle("in-view", isInView))
    }
  }

  const scheduleUpdate = () => {
    if (rafId !== null) return
    rafId = window.requestAnimationFrame(updateTocInView)
  }

  window.addEventListener("scroll", scheduleUpdate, { passive: true })
  window.addEventListener("resize", scheduleUpdate, { passive: true })
  window.addEventListener("mgp:pagefind-updated", scheduleUpdate)

  updateTocInView()
  const initialRaf = window.requestAnimationFrame(updateTocInView)

  window.addCleanup(() => {
    window.cancelAnimationFrame(initialRaf)
    if (rafId !== null) window.cancelAnimationFrame(rafId)
    window.removeEventListener("scroll", scheduleUpdate)
    window.removeEventListener("resize", scheduleUpdate)
    window.removeEventListener("mgp:pagefind-updated", scheduleUpdate)
  })
}

document.addEventListener("nav", () => {
  setupToc()
  setupTocScrollSync()
})
