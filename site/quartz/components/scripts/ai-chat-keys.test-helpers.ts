// Armazenamento falso (localStorage/sessionStorage) para os testes do chat.
export function memoryStore() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

export function memoryStores() {
  return { local: memoryStore(), session: memoryStore() }
}
