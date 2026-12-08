// Cache único do static/ai-index.json (~3,3 MB) compartilhado entre o Assistente IA e o Filtro do
// Acervo (FEAT-013). Cada script inline é empacotado à parte, então o cache mora no `window`:
// quem pedir primeiro baixa; o outro reaproveita a mesma promessa. Em erro, libera nova tentativa.

declare global {
  interface Window {
    __mprjAiIndexPromise?: Promise<unknown> | null
  }
}

export function loadSharedAiIndex<T>(url: string): Promise<T> {
  if (!window.__mprjAiIndexPromise) {
    const absolute = new URL(url, window.location.href).toString()
    window.__mprjAiIndexPromise = fetch(absolute)
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        return resp.json()
      })
      .catch((err) => {
        window.__mprjAiIndexPromise = null
        throw err
      })
  }
  return window.__mprjAiIndexPromise as Promise<T>
}
