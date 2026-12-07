"""Sincronização da Legislação Estruturante (`referencia-base/`) a partir do Planalto e da ALERJ.

Chamado por `1_sync.py --collection referencia` (e incluído em `--collection all`).

- `--pilot`: apenas CF/88, LC Estadual 106/2003 e LGPD.
- `--full`: baixa novamente os 24 diplomas do catálogo.
- `--incremental`: idem, mas usa `If-None-Match` (ETag do Planalto) para evitar download sem mudança.

A detecção de mudança real usa o SHA-256 do texto útil normalizado (a ALERJ devolve `Last-Modified`
sempre igual ao horário atual e não tem ETag). `data/state_referencia.json` só muda quando o
conteúdo muda: zero timestamps voláteis. Falhas de rede em um diploma preservam o arquivo bruto,
o `.md` e o registro de estado já existentes (nunca sobrescreve com conteúdo vazio).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import httpx

from common import (
    REFERENCIA_USER_AGENT,
    load_json,
    raw_dir_for,
    state_path_for,
    write_json_if_changed,
)
from referencia import convert_reference_html, load_catalog

BRT = timezone(timedelta(hours=-3))
PILOT_SLUGS = ("ref-cf-1988", "ref-lc-rj-106-2003", "ref-lei-13709-2018")
MIN_ANCHORS = 5


def _is_network_error(exc: Exception) -> bool:
    return isinstance(exc, (httpx.TimeoutException, httpx.TransportError))


def sync_referencia_collection(mode: str, delay: float, client_factory: Callable[[float], Any]) -> int:
    """Sincroniza os diplomas do catálogo. Retorna 0 (ok/parcial) ou levanta erro de rede se todos falharem."""
    catalog = load_catalog()
    if mode == "pilot":
        catalog = [d for d in catalog if d["slug"] in PILOT_SLUGS]
    raw_dir = raw_dir_for("referencia")
    raw_dir.mkdir(parents=True, exist_ok=True)
    state_path = state_path_for("referencia")
    state: dict[str, dict[str, Any]] = load_json(state_path, {})

    client = client_factory(delay)
    client.client.headers["User-Agent"] = REFERENCIA_USER_AGENT
    ok = unchanged = changed = 0
    net_failures: list[str] = []
    other_failures: list[str] = []
    last_net_exc: Exception | None = None
    try:
        for diploma in catalog:
            slug = diploma["slug"]
            url = diploma["fonte_url"]
            prev = state.get(slug) or {}
            raw_path = raw_dir / f"{slug}.html"
            headers: dict[str, str] = {}
            if mode == "incremental" and prev.get("etag") and raw_path.exists() and prev.get("fonte_url") == url:
                headers["If-None-Match"] = str(prev["etag"])
            print(f"[referencia] {slug} ← {diploma['fonte_orgao']}", flush=True)
            try:
                resp = client._request("GET", url, headers=headers)
                if resp.status_code == 304:
                    unchanged += 1
                    ok += 1
                    print("  304 Not Modified (sem mudança)", flush=True)
                    continue
                resp.raise_for_status()
            except Exception as exc:  # noqa: BLE001
                if _is_network_error(exc):
                    last_net_exc = exc
                    net_failures.append(slug)
                    print(f"  [aviso rede] {exc} — mantendo versão anterior", flush=True)
                else:
                    other_failures.append(slug)
                    print(f"  [erro] {exc} — mantendo versão anterior", flush=True)
                continue

            content = resp.content
            content_type = (resp.headers.get("Content-Type") or "").lower()
            try:
                conv = convert_reference_html(content, content_type, diploma["fonte_orgao"])
            except Exception as exc:  # noqa: BLE001
                other_failures.append(slug)
                print(f"  [erro conversão] {exc} — mantendo versão anterior", flush=True)
                continue
            if len(conv["anchors"]) < MIN_ANCHORS or conv["n_lines"] < 10:
                other_failures.append(slug)
                print(
                    f"  [erro] conteúdo suspeito ({len(conv['anchors'])} artigos, {conv['n_lines']} linhas) — mantendo versão anterior",
                    flush=True,
                )
                continue

            ok += 1
            # `same` depende só do conteúdo: no CI `data/raw/` (fora do Git) começa vazio a cada execução,
            # e exigir o arquivo bruto faria a data de coleta mudar todo dia (timestamp volátil).
            same = prev.get("hash_conteudo") == conv["hash"] and prev.get("fonte_url") == url
            if not raw_path.exists() or raw_path.read_bytes() != content:
                raw_path.write_bytes(content)
            etag = resp.headers.get("ETag") or ""
            if same:
                unchanged += 1
                data_coleta = prev.get("data_coleta") or datetime.now(BRT).isoformat(timespec="seconds")
            else:
                changed += 1
                data_coleta = datetime.now(BRT).isoformat(timespec="seconds")
            state[slug] = {
                "fonte_url": url,
                "fonte_orgao": diploma["fonte_orgao"],
                "content_type": content_type,
                # Sem mudança de conteúdo, preserva o ETag anterior (evita diff fantasma no state)
                "etag": (prev.get("etag") or etag) if same else etag,
                "hash_conteudo": conv["hash"],
                "artigos": len(conv["anchors"]),
                "data_coleta": data_coleta,
            }
            print(f"  {'sem mudança' if same else 'ATUALIZADO'} · {len(conv['anchors'])} artigos", flush=True)
    finally:
        client.close()

    ordered = {k: state[k] for k in sorted(state)}
    write_json_if_changed(state_path, ordered)
    print(
        f"[referencia] ok={ok} (atualizados={changed}, sem mudança={unchanged}) | "
        f"falha_rede={len(net_failures)} {net_failures or ''} | falha_outra={len(other_failures)} {other_failures or ''}",
        flush=True,
    )
    if ok == 0 and net_failures and last_net_exc is not None:
        raise last_net_exc
    if other_failures:
        # Não derruba o sync diário das coleções normativas: os diplomas com falha mantêm a versão anterior.
        print(f"[aviso referencia] {len(other_failures)} diploma(s) mantidos na versão anterior: {other_failures}", flush=True)
    return 0
