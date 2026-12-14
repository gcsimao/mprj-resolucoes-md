import test, { describe } from "node:test"
import assert from "node:assert"
import {
  createSingleFlight,
  exchangeCode,
  refreshAccess,
  revokeRefresh,
  type WorkerFetch,
  type WorkerResponse,
} from "./google-auth-worker"

// Dados sintéticos: nenhum token, código ou endereço real
const BASE = "https://worker-de-teste.example"
const SEALED = "selado-sintetico-de-teste"
const ACCESS = "ya29.acesso-sintetico-de-teste"

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  keepalive?: boolean
}

const reply = (status: number, body: unknown): WorkerResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

/** fetch falso: registra as chamadas e responde com o que o teste mandar. */
function fakeFetch(answer: (call: Call) => WorkerResponse | Promise<WorkerResponse>) {
  const calls: Call[] = []
  const fetchFn: WorkerFetch = async (url, init) => {
    const call: Call = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body), keepalive: init.keepalive }
    calls.push(call)
    return answer(call)
  }
  return { calls, fetchFn }
}

describe("exchangeCode", () => {
  test("envia o código e devolve acesso + sealedRefresh", async () => {
    const { calls, fetchFn } = fakeFetch(() => reply(200, { accessToken: ACCESS, expiresIn: 3599, sealedRefresh: SEALED }))
    const grant = await exchangeCode(fetchFn, BASE + "/", "codigo-sintetico")
    assert.deepStrictEqual(grant, { accessToken: ACCESS, expiresIn: 3599, sealedRefresh: SEALED })
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].url, `${BASE}/auth/exchange`)
    assert.strictEqual(calls[0].method, "POST")
    assert.deepStrictEqual(calls[0].body, { code: "codigo-sintetico" })
  })
  test("sealedRefresh null (Google não emitiu refresh_token) segue só com o acesso", async () => {
    const { fetchFn } = fakeFetch(() => reply(200, { accessToken: ACCESS, expiresIn: 3600, sealedRefresh: null }))
    assert.strictEqual((await exchangeCode(fetchFn, BASE, "c")).sealedRefresh, null)
  })
  test("resposta de erro ou malformada lança", async () => {
    await assert.rejects(exchangeCode(fakeFetch(() => reply(400, { error: "invalid_grant" })).fetchFn, BASE, "c"), /exchange-400/)
    await assert.rejects(exchangeCode(fakeFetch(() => reply(200, { expiresIn: 10 })).fetchFn, BASE, "c"), /exchange-bad-response/)
    await assert.rejects(exchangeCode(fakeFetch(() => reply(200, [])).fetchFn, BASE, "c"), /exchange-bad-response/)
  })
  test("falha de rede sobe como TypeError (vira 'offline' no motor)", async () => {
    const fetchFn: WorkerFetch = async () => {
      throw new TypeError("rede-fora")
    }
    await assert.rejects(exchangeCode(fetchFn, BASE, "c"), TypeError)
  })
})

describe("refreshAccess", () => {
  test("200: acesso novo, sem sealedRefresh quando não houve rotação", async () => {
    const { calls, fetchFn } = fakeFetch(() => reply(200, { accessToken: ACCESS, expiresIn: 3600 }))
    assert.deepStrictEqual(await refreshAccess(fetchFn, BASE, SEALED), { kind: "ok", accessToken: ACCESS, expiresIn: 3600 })
    assert.strictEqual(calls[0].url, `${BASE}/auth/refresh`)
    assert.deepStrictEqual(calls[0].body, { sealedRefresh: SEALED })
  })
  test("200 com sealedRefresh rotacionado devolve o novo", async () => {
    const { fetchFn } = fakeFetch(() => reply(200, { accessToken: ACCESS, expiresIn: 3600, sealedRefresh: "selado-novo" }))
    assert.deepStrictEqual(await refreshAccess(fetchFn, BASE, SEALED), {
      kind: "ok",
      accessToken: ACCESS,
      expiresIn: 3600,
      sealedRefresh: "selado-novo",
    })
  })
  test("401 invalid_grant: acesso revogado (apagar e pedir clique)", async () => {
    const { fetchFn } = fakeFetch(() => reply(401, { error: "invalid_grant" }))
    assert.deepStrictEqual(await refreshAccess(fetchFn, BASE, SEALED), { kind: "revoked" })
  })
  test("400 só é revogação se disser invalid_grant", async () => {
    assert.deepStrictEqual(await refreshAccess(fakeFetch(() => reply(400, { error: "invalid_grant" })).fetchFn, BASE, SEALED), {
      kind: "revoked",
    })
    assert.deepStrictEqual(await refreshAccess(fakeFetch(() => reply(400, { error: "bad_request" })).fetchFn, BASE, SEALED), {
      kind: "transient",
    })
  })
  test("502, 500, 429 e resposta malformada: passageiro (mantém o sealedRefresh)", async () => {
    for (const status of [502, 500, 503, 429]) {
      assert.deepStrictEqual(await refreshAccess(fakeFetch(() => reply(status, {})).fetchFn, BASE, SEALED), { kind: "transient" })
    }
    assert.deepStrictEqual(await refreshAccess(fakeFetch(() => reply(200, { accessToken: "" })).fetchFn, BASE, SEALED), {
      kind: "transient",
    })
    const semJson: WorkerFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("html no lugar de json")
      },
    })
    assert.deepStrictEqual(await refreshAccess(semJson, BASE, SEALED), { kind: "transient" })
  })
  test("falha de rede: passageiro, sem lançar", async () => {
    const fetchFn: WorkerFetch = async () => {
      throw new TypeError("rede-fora")
    }
    assert.deepStrictEqual(await refreshAccess(fetchFn, BASE, SEALED), { kind: "transient" })
  })
})

describe("revokeRefresh (botão Sair)", () => {
  test("POST /auth/revoke com o sealedRefresh e keepalive", async () => {
    const { calls, fetchFn } = fakeFetch(() => reply(200, { ok: true }))
    assert.strictEqual(await revokeRefresh(fetchFn, BASE, SEALED), true)
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].url, `${BASE}/auth/revoke`)
    assert.strictEqual(calls[0].method, "POST")
    assert.strictEqual(calls[0].keepalive, true)
    assert.deepStrictEqual(calls[0].body, { sealedRefresh: SEALED })
  })
  test("melhor esforço: erro do Worker ou rede fora não lança", async () => {
    assert.strictEqual(await revokeRefresh(fakeFetch(() => reply(502, {})).fetchFn, BASE, SEALED), false)
    const fetchFn: WorkerFetch = async () => {
      throw new TypeError("rede-fora")
    }
    assert.strictEqual(await revokeRefresh(fetchFn, BASE, SEALED), false)
  })
})

describe("createSingleFlight (renovações simultâneas)", () => {
  test("chamadas simultâneas compartilham um único pedido ao Worker", async () => {
    let release!: (r: WorkerResponse) => void
    const { calls, fetchFn } = fakeFetch(() => new Promise<WorkerResponse>((resolve) => (release = resolve)))
    const refresh = createSingleFlight(() => refreshAccess(fetchFn, BASE, SEALED))
    const a = refresh()
    const b = refresh()
    const c = refresh()
    assert.strictEqual(a, b)
    assert.strictEqual(b, c)
    await Promise.resolve()
    assert.strictEqual(calls.length, 1)
    release(reply(200, { accessToken: ACCESS, expiresIn: 3600 }))
    const results = await Promise.all([a, b, c])
    assert.strictEqual(calls.length, 1)
    for (const r of results) assert.strictEqual(r.kind, "ok")
  })
  test("depois de terminar, a próxima chamada faz um pedido novo", async () => {
    const { calls, fetchFn } = fakeFetch(() => reply(200, { accessToken: ACCESS, expiresIn: 3600 }))
    const refresh = createSingleFlight(() => refreshAccess(fetchFn, BASE, SEALED))
    await refresh()
    await refresh()
    assert.strictEqual(calls.length, 2)
  })
  test("erro libera a vez e chega a todos que esperavam", async () => {
    let n = 0
    const flight = createSingleFlight(async () => {
      n++
      throw new Error("falhou")
    })
    const a = flight()
    const b = flight()
    await assert.rejects(a, /falhou/)
    await assert.rejects(b, /falhou/)
    assert.strictEqual(n, 1)
    await assert.rejects(flight(), /falhou/)
    assert.strictEqual(n, 2)
  })
})
