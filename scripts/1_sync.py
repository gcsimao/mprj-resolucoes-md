"""Fase de coleta: sincroniza metadados e PDFs/HTMLs das resoluções GPGJ do MPRJ.

Modos de execução:
  --pilot        Baixa 10 resoluções mais recentes + 5 antigas/espaçadas (gate de validação).
  --full         Varre todo o histórico (origem=['gpgj']) com checkpoint em data/state.json.
  --incremental  Varre todo o índice JSON leve (~29 reqs) e baixa apenas resoluções novas
                 ou cujo campo 'modified' ou URL do documento tenha mudado.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from common import (
    BASE_URL,
    COLLECTIONS,
    ERROS_PATH,
    PORTAL_URL,
    RAW_DIR,
    STATE_PATH,
    USER_AGENT,
    ensure_dirs,
    load_json,
    parse_titulo_metadata,
    sha256_bytes,
    slug_for_numero,
    sort_key_numero,
    write_json_if_changed,
)

BRT = timezone(timedelta(hours=-3))
DEFAULT_ORIGEM = ["gpgj"]
DEFAULT_DELTA = 100


class MPRJClient:
    """Cliente HTTP síncrono com rate-limit fixo e backoff exponencial."""

    def __init__(self, delay: float = 0.7, timeout: float = 30.0) -> None:
        self.delay = max(0.6, delay)
        self.timeout = timeout
        self._last_req_ts = 0.0
        self.p_auth = ""
        self.company_id = 20157
        proxy_url = (os.environ.get("MPRJ_PROXY_URL") or "").strip() or None
        self.client = httpx.Client(
            headers={"User-Agent": USER_AGENT},
            timeout=self.timeout,
            follow_redirects=True,
            proxy=proxy_url,
        )

    def close(self) -> None:
        self.client.close()

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_req_ts
        if self._last_req_ts > 0 and elapsed < self.delay:
            time.sleep(self.delay - elapsed)
        self._last_req_ts = time.monotonic()

    def _request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        max_attempts = 4
        for attempt in range(1, max_attempts + 1):
            self._throttle()
            try:
                resp = self.client.request(method, url, **kwargs)
                if resp.status_code in (429, 500, 502, 503, 504):
                    if attempt == max_attempts:
                        resp.raise_for_status()
                    wait = 2**attempt
                    print(f"  [retry {attempt}/{max_attempts}] HTTP {resp.status_code} em {url} — aguardando {wait}s", flush=True)
                    time.sleep(wait)
                    continue
                return resp
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if attempt == max_attempts:
                    raise
                wait = 2**attempt
                print(f"  [retry {attempt}/{max_attempts}] Erro de rede ({exc}) — aguardando {wait}s", flush=True)
                time.sleep(wait)
        raise RuntimeError(f"Falha após {max_attempts} tentativas em {url}")

    def init_session(self) -> None:
        resp = self._request("GET", PORTAL_URL)
        resp.raise_for_status()
        html = resp.text
        m_auth = re.search(r"Liferay\.authToken\s*=\s*['\"]([^'\"]+)['\"]", html)
        m_comp = re.search(r"getCompanyId:\s*function\(\)\s*\{\s*return\s*['\"](\d+)['\"]", html)
        if not m_auth:
            raise RuntimeError("Não foi possível extrair Liferay.authToken da página do MPRJ.")
        self.p_auth = m_auth.group(1)
        if m_comp:
            self.company_id = int(m_comp.group(1))

    def fetch_page(self, start: int, end: int, origem: list[str] | None = None) -> tuple[int, list[dict[str, Any]]]:
        if not self.p_auth:
            self.init_session()

        payload = {
            "filtros": json.dumps([]),
            "regraCorrespondencia": "all",
            "origem": json.dumps(origem if origem is not None else DEFAULT_ORIGEM),
            "tipoDoAto": json.dumps([]),
            "start": str(start),
            "end": str(end),
            "companyId": str(self.company_id),
        }

        for attempt in range(2):
            url = f"{BASE_URL}/api/jsonws/resolucoes.resolucao/get-resolucoes-busca-avancada?p_auth={quote(self.p_auth)}"
            resp = self._request(
                "POST",
                url,
                data=payload,
                headers={"X-Requested-With": "XMLHttpRequest"},
            )
            if resp.status_code in (401, 403) and attempt == 0:
                self.init_session()
                continue
            resp.raise_for_status()
            data = resp.json()
            if isinstance(data, dict) and data.get("exception") and attempt == 0:
                self.init_session()
                continue
            total = int(data.get("total", 0))
            items = json.loads(data.get("result", "[]")) if data.get("result") else []
            return total, items

        raise RuntimeError(f"Falha ao consultar página start={start} end={end} da API JSONWS.")

    def download_document(self, url: str) -> tuple[bytes, str]:
        resp = self._request("GET", url)
        resp.raise_for_status()
        content_type = (resp.headers.get("Content-Type") or "").lower()
        return resp.content, content_type


def normalize_url(path_or_url: str | None) -> str:
    if not path_or_url:
        return ""
    val = str(path_or_url).strip()
    if not val:
        return ""
    if val.startswith("http://"):
        val = "https://" + val[len("http://") :]
    if val.startswith("https://"):
        return val
    if not val.startswith("/"):
        val = "/" + val
    return BASE_URL + val


def choose_document_candidates(item: dict[str, Any]) -> list[tuple[str, str, bool]]:
    """Retorna lista ordenada de (tipo_fonte, url_absoluta, texto_compilado)."""
    candidates: list[tuple[str, str, bool]] = []
    for field, label, is_compiled in (
        ("textoConsolidado", "texto_consolidado", True),
        ("normaOriginal", "norma_original", False),
        ("publicacaoOficial", "publicacao_oficial", False),
    ):
        u = normalize_url(item.get(field))
        if u:
            candidates.append((label, u, is_compiled))
    return candidates


def detect_format(content: bytes, content_type: str, url: str) -> str:
    if content.startswith(b"%PDF") or "application/pdf" in content_type or url.lower().endswith(".pdf"):
        return "pdf"
    if "text/html" in content_type or b"<html" in content[:512].lower():
        return "html"
    return "bin"


def load_state() -> dict[str, dict[str, Any]]:
    raw = load_json(STATE_PATH, {})
    if isinstance(raw, dict) and "items" in raw and isinstance(raw["items"], dict):
        return raw["items"]
    if isinstance(raw, dict):
        return raw
    return {}


def save_state(items_map: dict[str, dict[str, Any]]) -> bool:
    sorted_keys = sorted(
        items_map.keys(),
        key=lambda slug: sort_key_numero(items_map[slug].get("numero", "")),
        reverse=True,
    )
    ordered = {k: items_map[k] for k in sorted_keys}
    return write_json_if_changed(STATE_PATH, ordered)


def load_erros() -> dict[str, dict[str, Any]]:
    raw = load_json(ERROS_PATH, {})
    return raw if isinstance(raw, dict) else {}


def save_erros(erros_map: dict[str, dict[str, Any]]) -> bool:
    ordered = {k: erros_map[k] for k in sorted(erros_map.keys())}
    return write_json_if_changed(ERROS_PATH, ordered)


def fetch_catalog(client: MPRJClient, mode: str, origem: list[str]) -> list[dict[str, Any]]:
    if mode == "pilot":
        print(f"Consultando amostra piloto (10 mais recentes + 5 históricas/espaçadas, origem={origem})...", flush=True)
        total, recent = client.fetch_page(0, 10, origem=origem)
        print(f"  Total reportado pela API (origem={origem}): {total}", flush=True)
        if total <= 15:
            return recent
        # 5 resoluções antigas/espaçadas: duas mais antigas (1975) + 3 intermediárias
        offsets = [
            max(10, total // 4),
            max(11, total // 2),
            max(12, (3 * total) // 4),
            total - 2,
            total - 1,
        ]
        seen_ids = {it.get("id") for it in recent}
        sampled = list(recent)
        for off in offsets:
            _, chunk = client.fetch_page(off, off + 1, origem=origem)
            for it in chunk:
                if it.get("id") not in seen_ids:
                    seen_ids.add(it.get("id"))
                    sampled.append(it)
        return sampled

    # --full e --incremental varrem todo o índice leve (~29 páginas de 100)
    print(f"Consultando índice completo da API JSONWS (modo={mode}, origem={origem}, delta={DEFAULT_DELTA})...", flush=True)
    all_items: list[dict[str, Any]] = []
    start = 0
    total = None
    while total is None or start < total:
        page_total, chunk = client.fetch_page(start, start + DEFAULT_DELTA, origem=origem)
        if total is None:
            total = page_total
            print(f"  Total de registros na API: {total}", flush=True)
        if not chunk:
            break
        all_items.extend(chunk)
        start += len(chunk)
        print(f"  Índice: {len(all_items)}/{total} registros carregados", flush=True)
    return all_items


def build_base_record(item: dict[str, Any], slug: str, meta: dict[str, Any], primary_url: str, primary_compiled: bool) -> dict[str, Any]:
    return {
        "id": item.get("id"),
        "slug": slug,
        "numero": meta["numero"],
        "ano": meta["ano"],
        "titulo": (item.get("titulo") or "").strip(),
        "ementa": re.sub(r"\s+", " ", (item.get("resumo") or "")).strip(),
        "data_ato": meta["data_ato"],
        "data_publicacao": meta["data_publicacao"],
        "situacao_portal": (item.get("situacao") or "").strip(),
        "area": (item.get("area") or "").strip(),
        "tema": (item.get("tema") or "").strip(),
        "assunto": (item.get("assunto") or "").strip(),
        "origem": (item.get("origemFormatada") or "Resoluções GPGJ").strip(),
        "modified": (item.get("modified") or "").strip(),
        "url_texto_consolidado": normalize_url(item.get("textoConsolidado")),
        "url_norma_original": normalize_url(item.get("normaOriginal")),
        "url_publicacao_oficial": normalize_url(item.get("publicacaoOficial")),
        "fonte_url": primary_url,
        "texto_compilado": primary_compiled,
    }


def sync(mode: str, delay: float, collection: str = "gpgj") -> int:
    ensure_dirs()
    col_cfg = COLLECTIONS.get(collection)
    if not col_cfg or not col_cfg.get("origem_api"):
        print(f"Coleção '{collection}' não possui origem_api configurada no portal JSONWS do MPRJ.", flush=True)
        return 1

    origem_api = list(col_cfg["origem_api"])
    slug_prefix = str(col_cfg["slug_prefix"])

    state = load_state()
    erros = load_erros()

    client = MPRJClient(delay=delay)
    downloaded_count = 0
    metadata_updated_count = 0
    skipped_count = 0
    error_count = 0

    try:
        client.init_session()
        catalog = fetch_catalog(client, mode, origem=origem_api)
        print(f"Total de itens a processar ({mode}, collection={collection}): {len(catalog)}", flush=True)

        seen_slugs: set[str] = set()
        for idx, item in enumerate(catalog, start=1):
            meta = parse_titulo_metadata(item.get("titulo", ""), item.get("dataDaPublicacao"))
            slug = slug_for_numero(meta["numero"], fallback_id=item.get("id"), prefix=slug_prefix)

            # Garante unicidade caso existam dois registros com o mesmo número
            if slug in seen_slugs:
                slug = f"{slug}-id-{item.get('id')}"
            seen_slugs.add(slug)

            candidates = choose_document_candidates(item)
            primary_url = candidates[0][1] if candidates else ""
            primary_compiled = candidates[0][2] if candidates else False

            base_rec = build_base_record(item, slug, meta, primary_url, primary_compiled)
            prev = state.get(slug)

            # Verifica se é "Ato Inexistente" sem documento associado
            is_inexistente = "inexistente" in base_rec["situacao_portal"].lower()
            if is_inexistente and not candidates:
                new_rec = {
                    **base_rec,
                    "formato": "none",
                    "raw_file": "",
                    "sha256": "",
                    "data_coleta": prev.get("data_coleta") if prev else datetime.now(BRT).isoformat(timespec="seconds"),
                    "erro": None,
                }
                if prev != new_rec:
                    state[slug] = new_rec
                    save_state(state)
                    metadata_updated_count += 1
                else:
                    skipped_count += 1
                continue

            # Decide se precisa baixar o documento
            need_download = False
            if prev is None:
                need_download = True
            elif prev.get("erro"):
                need_download = True
            elif not prev.get("sha256"):
                need_download = True
            elif prev.get("modified") != base_rec["modified"]:
                need_download = True
            elif prev.get("url_texto_consolidado") != base_rec["url_texto_consolidado"]:
                need_download = True
            elif prev.get("url_norma_original") != base_rec["url_norma_original"]:
                need_download = True
            elif mode == "pilot" and prev.get("raw_file") and not (RAW_DIR / prev["raw_file"]).exists():
                need_download = True

            if not need_download and prev is not None:
                # Preserva campos de download existentes; atualiza apenas se algum metadado mudou
                merged = {
                    **prev,
                    **{k: v for k, v in base_rec.items() if k not in ("fonte_url", "texto_compilado")},
                }
                if merged != prev:
                    state[slug] = merged
                    save_state(state)
                    metadata_updated_count += 1
                else:
                    skipped_count += 1
                continue

            # Baixa tentando os candidatos por prioridade
            last_err: str | None = None
            downloaded_bytes: bytes | None = None
            chosen_url = ""
            chosen_compiled = False
            chosen_fmt = ""

            for label, cand_url, is_compiled in candidates:
                try:
                    content, ctype = client.download_document(cand_url)
                    if not content:
                        last_err = f"Resposta vazia em {label} ({cand_url})"
                        continue
                    chosen_fmt = detect_format(content, ctype, cand_url)
                    downloaded_bytes = content
                    chosen_url = cand_url
                    chosen_compiled = is_compiled
                    last_err = None
                    break
                except Exception as exc:
                    last_err = f"Erro ao baixar {label} ({cand_url}): {exc}"

            if downloaded_bytes is None:
                error_count += 1
                err_msg = last_err or "Nenhum documento disponível para download"
                print(f"  [{idx}/{len(catalog)}] ERRO {slug}: {err_msg}", flush=True)
                state[slug] = {
                    **base_rec,
                    "formato": prev.get("formato", "") if prev else "",
                    "raw_file": prev.get("raw_file", "") if prev else "",
                    "sha256": prev.get("sha256", "") if prev else "",
                    "data_coleta": datetime.now(BRT).isoformat(timespec="seconds"),
                    "erro": err_msg,
                }
                erros[slug] = {
                    "slug": slug,
                    "numero": base_rec["numero"],
                    "titulo": base_rec["titulo"],
                    "motivo": "erro_download",
                    "detalhe": err_msg,
                    "fonte_url": primary_url,
                }
                save_state(state)
                save_erros(erros)
                continue

            digest = sha256_bytes(downloaded_bytes)
            ext = "pdf" if chosen_fmt == "pdf" else ("html" if chosen_fmt == "html" else "bin")
            raw_filename = f"{slug}.{ext}"
            raw_path = RAW_DIR / raw_filename

            # Só regrava binário se mudou ou não existe localmente
            if not raw_path.exists() or prev is None or prev.get("sha256") != digest:
                raw_path.write_bytes(downloaded_bytes)

            # Preserva data_coleta se o hash e a URL forem idênticos (evita diff desnecessário)
            if prev and prev.get("sha256") == digest and prev.get("fonte_url") == chosen_url:
                data_coleta = prev.get("data_coleta") or datetime.now(BRT).isoformat(timespec="seconds")
            else:
                data_coleta = datetime.now(BRT).isoformat(timespec="seconds")

            state[slug] = {
                **base_rec,
                "fonte_url": chosen_url,
                "texto_compilado": chosen_compiled,
                "formato": chosen_fmt,
                "raw_file": raw_filename,
                "sha256": digest,
                "data_coleta": data_coleta,
                "erro": None,
            }
            if slug in erros and erros[slug].get("motivo") == "erro_download":
                del erros[slug]
                save_erros(erros)

            # Checkpoint imediato a cada item processado
            save_state(state)
            downloaded_count += 1
            if downloaded_count <= 20 or downloaded_count % 25 == 0 or idx == len(catalog):
                print(
                    f"  [{idx}/{len(catalog)}] OK {slug} ({chosen_fmt}, {len(downloaded_bytes)} bytes, compilado={chosen_compiled})",
                    flush=True,
                )

    finally:
        client.close()

    print(
        f"\nResumo sync ({mode}): baixados={downloaded_count}, metadados_atualizados={metadata_updated_count}, "
        f"inalterados={skipped_count}, erros={error_count}, total_no_state={len(state)}",
        flush=True,
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Sincroniza resoluções GPGJ do MPRJ.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--pilot", action="store_true", help="Baixa amostra piloto (10 recentes + 5 históricas).")
    group.add_argument("--full", action="store_true", help="Varre todo o histórico com checkpoint retomável.")
    group.add_argument(
        "--incremental",
        action="store_true",
        help="Varre o índice completo leve e baixa apenas resoluções novas ou atualizadas.",
    )
    parser.add_argument("--delay", type=float, default=0.7, help="Intervalo fixo entre requisições em segundos (padrão: 0.7).")
    parser.add_argument(
        "--collection",
        choices=[k for k, v in COLLECTIONS.items() if v.get("origem_api")],
        default="gpgj",
        help="Coleção do portal JSONWS a sincronizar (padrão: gpgj).",
    )
    args = parser.parse_args()

    mode = "pilot" if args.pilot else ("full" if args.full else "incremental")
    return sync(mode=mode, delay=args.delay, collection=args.collection)


if __name__ == "__main__":
    sys.exit(main())
