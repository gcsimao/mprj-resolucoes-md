"""Fase de coleta multi-acervo: sincroniza metadados e PDFs/HTMLs das coleções oficiais.

Coleções suportadas (--collection):
  gpgj       Resoluções GPGJ do MPRJ (API JSONWS -> data/state.json, data/raw/)
  conjuntas  Resoluções Conjuntas GPGJ/CGMP do MPRJ (API JSONWS -> data/state_conjuntas.json, data/raw/conjuntas/)
  cnmp       Resoluções e Resoluções Conjuntas do CNMP (Portal HTML -> data/state_cnmp.json, data/raw/cnmp/)
  referencia Legislação Estruturante (Planalto/ALERJ -> data/state_referencia.json, data/raw/referencia/)
  all        Todas as coleções ativas com isolamento de falhas de rede (padrão)

Modos de execução:
  --pilot        Baixa amostra piloto (10 mais recentes + 5 antigas/variadas) por coleção.
  --full         Varre todo o histórico com checkpoint item a item.
  --incremental  Varre o índice leve e baixa apenas normas novas ou atualizadas (com revalidação
                 inteligente de normas CNMP citadas em alterações/revogações recentes).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin

import httpx
from bs4 import BeautifulSoup

from common import (
    BASE_URL,
    CNMP_BASE_URL,
    CNMP_RESULTS_URL,
    COLLECTIONS,
    CONJUNTAS_PORTAL_URL,
    ERROS_PATH,
    PORTAL_URL,
    USER_AGENT,
    active_collections,
    ensure_dirs,
    referencia_enabled,
    load_json,
    normalize_numero,
    parse_cnmp_titulo_metadata,
    parse_titulo_metadata,
    raw_dir_for,
    sha256_bytes,
    slug_for_cnmp,
    slug_for_numero,
    sort_key_numero,
    state_path_for,
    write_json_if_changed,
)

BRT = timezone(timedelta(hours=-3))
DEFAULT_DELTA = 100
DEFAULT_DELAY = 0.75
HTTP_TIMEOUT = httpx.Timeout(connect=25.0, read=40.0, write=20.0, pool=20.0)
MAX_RETRIES = 5

# Padrões para classificação de documentos na tabela "Documentos" do CNMP
CNMP_AUXILIARY_RE = re.compile(
    r"\b(?:anexos?|tabelas?|quadros?|extratos?|publica[çc][ãa]o|d\.?o\.?u\.?|di[áa]rio|"
    r"erratas?|retifica[çc][ãa]o|justificativas?|votos?|relat[óo]rios?|pareceres?|"
    r"notas?\s+t[ée]cnicas?|formul[áa]rios?|modelos?|manuais?|manual|cartilhas?|ap[êe]ndices?|"
    r"reposit[óo]rio|ement[áa]rio|fluxograma|planilha)\b",
    flags=re.IGNORECASE,
)
CNMP_COMPILED_RE = re.compile(
    r"(?:compilad[oa]|consolidad[oa]|atualizad[oa]|vers[ãa]o\s*completa|verso[-_\s]*completa|"
    r"alterad[oa]\s*p(?:ela|or|/|\.)|com\s+altera[çc][õo]es|texto\s+compilado|texto\s+consolidado|"
    r"compila[çc][ãa]o|republicad[oa])",
    flags=re.IGNORECASE,
)
CNMP_MAIN_TYPE_RE = re.compile(
    r"(?:texto|ato|norma|resolu|original|integra|íntegra|arquivo)",
    flags=re.IGNORECASE,
)
CNMP_MOD_REF_RE = re.compile(
    r"(?:altera|revoga|acrescenta|modifica|d[áa]\s+nova\s+reda[çc][ãa]o|prorroga|suprime|inclui)"
    r"[^.;]{0,220}?(?:Resolu[çc](?:[ãa]o|[õo]es)|Res\.)"
    r"(?:\s+(?:Conjunta\s+)?)?(?:CNMP\s+)?n[º°o\.]*\s*([\d\.]+(?:-[A-Za-z])?)",
    flags=re.IGNORECASE,
)


class BaseHttpClient:
    """Cliente HTTP síncrono respeitoso com rate-limit fixo, timeout explícito e backoff exponencial."""

    def __init__(self, delay: float = DEFAULT_DELAY, proxy_url: str | None = None) -> None:
        self.delay = max(0.7, delay)
        self._last_req_ts = 0.0
        self.client = httpx.Client(
            headers={"User-Agent": USER_AGENT},
            timeout=HTTP_TIMEOUT,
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
        for attempt in range(1, MAX_RETRIES + 1):
            self._throttle()
            try:
                resp = self.client.request(method, url, **kwargs)
                if resp.status_code in (429, 500, 502, 503, 504):
                    if attempt == MAX_RETRIES:
                        resp.raise_for_status()
                    wait = min(30, 2**attempt)
                    print(
                        f"  [retry {attempt}/{MAX_RETRIES}] HTTP {resp.status_code} em {url} — aguardando {wait}s",
                        flush=True,
                    )
                    time.sleep(wait)
                    continue
                return resp
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                if attempt == MAX_RETRIES:
                    raise
                wait = min(30, 2**attempt)
                print(
                    f"  [retry {attempt}/{MAX_RETRIES}] Erro de rede ({exc}) — aguardando {wait}s",
                    flush=True,
                )
                time.sleep(wait)
        raise RuntimeError(f"Falha após {MAX_RETRIES} tentativas em {url}")

    def download_document(self, url: str) -> tuple[bytes, str]:
        resp = self._request("GET", url)
        resp.raise_for_status()
        content_type = (resp.headers.get("Content-Type") or "").lower()
        return resp.content, content_type


class MPRJClient(BaseHttpClient):
    """Cliente Liferay JSONWS do portal do MPRJ (Resoluções GPGJ e Resoluções Conjuntas)."""

    def __init__(self, delay: float = DEFAULT_DELAY, portal_url: str = PORTAL_URL) -> None:
        proxy_url = (os.environ.get("MPRJ_PROXY_URL") or "").strip() or None
        super().__init__(delay=delay, proxy_url=proxy_url)
        self.portal_url = portal_url
        self.p_auth = ""
        self.company_id = 20157

    def init_session(self) -> None:
        resp = self._request("GET", self.portal_url)
        resp.raise_for_status()
        html = resp.text
        m_auth = re.search(r"Liferay\.authToken\s*=\s*['\"]([^'\"]+)['\"]", html)
        m_comp = re.search(r"getCompanyId:\s*function\(\)\s*\{\s*return\s*['\"](\d+)['\"]", html)
        if not m_auth:
            raise RuntimeError(f"Não foi possível extrair Liferay.authToken de {self.portal_url}.")
        self.p_auth = m_auth.group(1)
        if m_comp:
            self.company_id = int(m_comp.group(1))

    def fetch_page(
        self,
        start: int,
        end: int,
        origem: list[str],
        tipo_do_ato: list[str] | None = None,
    ) -> tuple[int, list[dict[str, Any]]]:
        if not self.p_auth:
            self.init_session()

        payload = {
            "filtros": json.dumps([]),
            "regraCorrespondencia": "all",
            "origem": json.dumps(origem),
            "tipoDoAto": json.dumps(tipo_do_ato if tipo_do_ato is not None else []),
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


class CNMPClient(BaseHttpClient):
    """Cliente HTML server-side do portal Atos e Normas do CNMP (sem dependência de hash=)."""

    def __init__(self, delay: float = DEFAULT_DELAY) -> None:
        super().__init__(delay=delay, proxy_url=None)

    def fetch_listing_page(self, start: int = 0) -> tuple[int | None, list[dict[str, Any]]]:
        url = f"{CNMP_RESULTS_URL}&start={start}" if start > 0 else CNMP_RESULTS_URL
        resp = self._request("GET", url)
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "html.parser")

        total: int | None = None
        sr = soup.select_one("#search-results") or soup
        if sr:
            sr_text = sr.get_text(" ", strip=True)
            m_tot = re.search(r"(?:de|total:?)\s+(\d{2,5})\b", sr_text, flags=re.IGNORECASE)
            if m_tot:
                total = int(m_tot.group(1))

        items: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for h3 in soup.select("h3.result-title"):
            a = h3.find("a", href=True)
            if not a:
                continue
            href = str(a["href"]).strip()
            m_id = re.search(r"/norma/(\d+)", href)
            if not m_id:
                continue
            cnmp_id = m_id.group(1)
            if cnmp_id in seen_ids:
                continue
            seen_ids.add(cnmp_id)

            titulo = re.sub(r"\s+", " ", a.get_text(" ", strip=True).replace("\xa0", " ")).strip()
            li = h3.parent
            resumo = ""
            if li:
                desc_p = li.select_one(".descricao p, .description p")
                if desc_p:
                    resumo = re.sub(r"\s+", " ", desc_p.get_text(" ", strip=True).replace("\xa0", " ")).strip()

            items.append(
                {
                    "id": cnmp_id,
                    "titulo_listagem": titulo,
                    "resumo_listagem": resumo,
                    "detail_url": urljoin(CNMP_BASE_URL, href),
                }
            )
        return total, items

    def fetch_detail_page(self, detail_url: str) -> tuple[dict[str, Any], bytes]:
        resp = self._request("GET", detail_url)
        resp.raise_for_status()
        html_bytes = resp.content
        parsed = parse_cnmp_detail_page(resp.text, detail_url)
        return parsed, html_bytes


def parse_cnmp_detail_page(html: str, detail_url: str) -> dict[str, Any]:
    """Extrai metadados estruturados e tabela de documentos da página /portal/atos-e-normas/norma/<id>/."""
    soup = BeautifulSoup(html, "html.parser")
    norma = soup.select_one("#norma") or soup.select_one("#componente") or soup

    titulo = ""
    h2 = norma.select_one("h2[itemprop='name'], .page-header h2, h1")
    if h2:
        titulo = re.sub(r"\s+", " ", h2.get_text(" ", strip=True).replace("\xa0", " ")).strip()

    ementa_parts: list[str] = []
    info_div = norma.select_one(".infoDado")
    if info_div:
        for p in info_div.find_all("p"):
            txt = re.sub(r"\s+", " ", p.get_text(" ", strip=True).replace("\xa0", " ")).strip()
            if txt:
                ementa_parts.append(txt)
        if not ementa_parts:
            txt = re.sub(r"\s+", " ", info_div.get_text(" ", strip=True).replace("\xa0", " ")).strip()
            if txt:
                ementa_parts.append(txt)
    ementa = " ".join(ementa_parts).strip()

    publicacao = ""
    categoria = ""
    status_cnmp = ""
    situacao_cnmp = ""

    for span in norma.find_all("span"):
        txt = re.sub(r"\s+", " ", span.get_text(" ", strip=True).replace("\xa0", " ")).strip()
        if not txt or len(txt) > 500:
            continue
        low = txt.lower()
        if low.startswith("publicação:") or low.startswith("publicacao:"):
            publicacao = txt.split(":", 1)[1].strip()
        elif low.startswith("categoria:"):
            categoria = txt.split(":", 1)[1].strip()
        elif low.startswith("status:"):
            status_cnmp = txt.split(":", 1)[1].strip()
        elif low.startswith("situação:") or low.startswith("situacao:"):
            situacao_cnmp = txt.split(":", 1)[1].strip()

    documentos: list[dict[str, str]] = []
    for tr in norma.select("table.documentos tbody tr, table tbody tr"):
        tds = tr.find_all("td")
        if not tds:
            continue
        a = tr.find("a", href=True)
        if not a:
            continue
        href = urljoin(detail_url, str(a["href"]).strip())
        nome = re.sub(r"\s+", " ", tds[0].get_text(" ", strip=True)).strip() if len(tds) > 0 else ""
        tipo = re.sub(r"\s+", " ", tds[1].get_text(" ", strip=True)).strip() if len(tds) > 1 else ""
        formato = re.sub(r"\s+", " ", tds[2].get_text(" ", strip=True)).strip().lower() if len(tds) > 2 else ""
        tamanho = re.sub(r"\s+", " ", tds[3].get_text(" ", strip=True)).strip() if len(tds) > 3 else ""
        documentos.append(
            {
                "nome": nome,
                "tipo": tipo,
                "formato": formato,
                "tamanho": tamanho,
                "url": href,
            }
        )

    return {
        "titulo": titulo,
        "ementa": ementa,
        "publicacao": publicacao,
        "categoria": categoria,
        "status_cnmp": status_cnmp,
        "situacao_cnmp": situacao_cnmp,
        "documentos": documentos,
    }


def choose_cnmp_document_candidates(
    documentos: list[dict[str, str]],
    detail_url: str,
) -> list[tuple[str, str, bool]]:
    """Seleciona candidatos de download da tabela Documentos do CNMP por prioridade estrita:
      1) PDF de texto compilado / consolidado / atualizado (texto_compilado=True)
      2) PDF do texto original da resolução (texto_compilado=False)
      3) PDF auxiliar (Anexo / Tabela / Publicação) apenas se não houver texto principal
      4) Fallback HTML da página de detalhe se nenhum PDF estiver disponível.
    """
    scored: list[tuple[int, int, str, str, bool]] = []
    seen_urls: set[str] = set()

    for idx, doc in enumerate(documentos):
        url = (doc.get("url") or "").strip()
        if not url or url in seen_urls:
            continue
        seen_urls.add(url)

        nome = doc.get("nome") or ""
        tipo = doc.get("tipo") or ""
        formato = (doc.get("formato") or "").lower()
        fname = url.rsplit("/", 1)[-1]
        combined = f"{nome} {tipo} {fname}"

        is_pdf = formato == "pdf" or url.lower().endswith(".pdf")
        if not is_pdf:
            # Documentos .doc/.docx/.zip só como último recurso após PDFs
            tier = 4
            is_compiled = False
            label = f"doc_nao_pdf_{idx}"
            scored.append((tier, idx, label, url, is_compiled))
            continue

        is_aux = bool(CNMP_AUXILIARY_RE.search(nome) or CNMP_AUXILIARY_RE.search(tipo) or CNMP_AUXILIARY_RE.search(fname))
        is_compiled = bool(CNMP_COMPILED_RE.search(combined))

        if is_compiled and not is_aux:
            # Preferência máxima: texto compilado/consolidado/atualizado (se houver vários, prefere mais recente/último)
            year_matches = [int(y) for y in re.findall(r"\b(20\d{2})\b", combined)]
            recency_key = -(max(year_matches) if year_matches else 0) * 100 - idx
            scored.append((0, recency_key, "texto_compilado_cnmp", url, True))
        elif not is_aux and (CNMP_MAIN_TYPE_RE.search(tipo) or CNMP_MAIN_TYPE_RE.search(nome) or not tipo):
            # Texto original da resolução (sem ser anexo/tabela/publicação)
            scored.append((1, idx, "texto_original_cnmp", url, False))
        elif not is_aux:
            scored.append((2, idx, "pdf_geral_cnmp", url, False))
        else:
            # Anexo / Tabela / Publicação / Extrato — evita quando houver texto principal
            scored.append((3, idx, "pdf_auxiliar_cnmp", url, False))

    scored.sort(key=lambda x: (x[0], x[1]))
    candidates = [(label, url, is_comp) for _, _, label, url, is_comp in scored]
    # Fallback HTML da própria página de detalhe se nenhum arquivo funcionar
    candidates.append(("detalhe_html_cnmp", detail_url, False))
    return candidates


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


def choose_mprj_document_candidates(item: dict[str, Any]) -> list[tuple[str, str, bool]]:
    """Retorna lista ordenada de (tipo_fonte, url_absoluta, texto_compilado) para o portal MPRJ."""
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
    if "text/html" in content_type or b"<html" in content[:512].lower() or b"<!doctype html" in content[:512].lower():
        return "html"
    return "bin"


def load_collection_state(col_key: str) -> dict[str, dict[str, Any]]:
    path = state_path_for(col_key)
    raw = load_json(path, {})
    if isinstance(raw, dict) and "items" in raw and isinstance(raw["items"], dict):
        return raw["items"]
    if isinstance(raw, dict):
        return raw
    return {}


def save_collection_state(col_key: str, items_map: dict[str, dict[str, Any]]) -> bool:
    path = state_path_for(col_key)
    if col_key == "cnmp":
        sorted_keys = sorted(
            items_map.keys(),
            key=lambda slug: (
                int(items_map[slug].get("ano") or 0),
                sort_key_numero(items_map[slug].get("numero", "")),
                slug,
            ),
            reverse=True,
        )
    else:
        sorted_keys = sorted(
            items_map.keys(),
            key=lambda slug: sort_key_numero(items_map[slug].get("numero", "")),
            reverse=True,
        )
    ordered = {k: items_map[k] for k in sorted_keys}
    return write_json_if_changed(path, ordered)


def load_erros() -> dict[str, dict[str, Any]]:
    raw = load_json(ERROS_PATH, {})
    return raw if isinstance(raw, dict) else {}


def save_erros(erros_map: dict[str, dict[str, Any]]) -> bool:
    ordered = {k: erros_map[k] for k in sorted(erros_map.keys())}
    return write_json_if_changed(ERROS_PATH, ordered)


def fetch_mprj_catalog(
    client: MPRJClient,
    mode: str,
    origem: list[str],
    tipo_do_ato: list[str],
) -> list[dict[str, Any]]:
    if mode == "pilot":
        print(
            f"Consultando amostra piloto MPRJ (10 mais recentes + 5 antigas/variadas, origem={origem}, tipo={tipo_do_ato})...",
            flush=True,
        )
        total, recent = client.fetch_page(0, 10, origem=origem, tipo_do_ato=tipo_do_ato)
        print(f"  Total reportado pela API MPRJ: {total}", flush=True)
        if total <= 15:
            _, all_small = client.fetch_page(0, max(total, 15), origem=origem, tipo_do_ato=tipo_do_ato)
            return all_small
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
            _, chunk = client.fetch_page(off, off + 1, origem=origem, tipo_do_ato=tipo_do_ato)
            for it in chunk:
                if it.get("id") not in seen_ids:
                    seen_ids.add(it.get("id"))
                    sampled.append(it)
        return sampled

    print(
        f"Consultando índice completo MPRJ JSONWS (modo={mode}, origem={origem}, tipo={tipo_do_ato}, delta={DEFAULT_DELTA})...",
        flush=True,
    )
    all_items: list[dict[str, Any]] = []
    start = 0
    total = None
    while total is None or start < total:
        page_total, chunk = client.fetch_page(start, start + DEFAULT_DELTA, origem=origem, tipo_do_ato=tipo_do_ato)
        if total is None:
            total = page_total
            print(f"  Total de registros na API MPRJ: {total}", flush=True)
        if not chunk:
            break
        all_items.extend(chunk)
        start += len(chunk)
        print(f"  Índice MPRJ: {len(all_items)}/{total} registros carregados", flush=True)
    return all_items


def build_mprj_base_record(
    col_key: str,
    item: dict[str, Any],
    slug: str,
    meta: dict[str, Any],
    primary_url: str,
    primary_compiled: bool,
) -> dict[str, Any]:
    rec: dict[str, Any] = {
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
        "origem": (item.get("origemFormatada") or COLLECTIONS[col_key]["label"]).strip(),
        "modified": (item.get("modified") or "").strip(),
        "url_texto_consolidado": normalize_url(item.get("textoConsolidado")),
        "url_norma_original": normalize_url(item.get("normaOriginal")),
        "url_publicacao_oficial": normalize_url(item.get("publicacaoOficial")),
        "fonte_url": primary_url,
        "texto_compilado": primary_compiled,
    }
    if col_key != "gpgj":
        rec["colecao"] = col_key
        rec["tipo_ato"] = COLLECTIONS[col_key]["tipo_ato_default"]
    return rec


def sync_mprj_collection(col_key: str, mode: str, delay: float) -> int:
    col_cfg = COLLECTIONS[col_key]
    origem_api = list(col_cfg["origem_api"])
    tipo_do_ato = list(col_cfg.get("tipo_de_ato_api") or [])
    slug_prefix = str(col_cfg["slug_prefix"])
    portal_url = CONJUNTAS_PORTAL_URL if col_key == "conjuntas" else PORTAL_URL
    raw_dir = raw_dir_for(col_key)
    raw_dir.mkdir(parents=True, exist_ok=True)

    state = load_collection_state(col_key)
    erros = load_erros()

    client = MPRJClient(delay=delay, portal_url=portal_url)
    downloaded_count = 0
    metadata_updated_count = 0
    skipped_count = 0
    error_count = 0

    try:
        client.init_session()
        catalog = fetch_mprj_catalog(client, mode, origem=origem_api, tipo_do_ato=tipo_do_ato)
        print(f"[{col_key}] Total de itens a processar (modo={mode}): {len(catalog)}", flush=True)

        seen_slugs: set[str] = set()
        for idx, item in enumerate(catalog, start=1):
            meta = parse_titulo_metadata(item.get("titulo", ""), item.get("dataDaPublicacao"))
            slug = slug_for_numero(meta["numero"], fallback_id=item.get("id"), prefix=slug_prefix)

            if slug in seen_slugs:
                slug = f"{slug}-id-{item.get('id')}"
            seen_slugs.add(slug)

            candidates = choose_mprj_document_candidates(item)
            primary_url = candidates[0][1] if candidates else ""
            primary_compiled = candidates[0][2] if candidates else False

            base_rec = build_mprj_base_record(col_key, item, slug, meta, primary_url, primary_compiled)
            prev = state.get(slug)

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
                    save_collection_state(col_key, state)
                    metadata_updated_count += 1
                else:
                    skipped_count += 1
                continue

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
            elif mode == "pilot" and prev.get("raw_file") and not (raw_dir / prev["raw_file"]).exists():
                need_download = True

            if not need_download and prev is not None:
                merged = {
                    **prev,
                    **{k: v for k, v in base_rec.items() if k not in ("fonte_url", "texto_compilado")},
                }
                if merged != prev:
                    state[slug] = merged
                    save_collection_state(col_key, state)
                    metadata_updated_count += 1
                else:
                    skipped_count += 1
                continue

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
                print(f"  [{col_key} {idx}/{len(catalog)}] ERRO {slug}: {err_msg}", flush=True)
                state[slug] = {
                    **base_rec,
                    "formato": prev.get("formato", "") if prev else "",
                    "raw_file": prev.get("raw_file", "") if prev else "",
                    "sha256": prev.get("sha256", "") if prev else "",
                    "data_coleta": (prev.get("data_coleta") if prev and prev.get("data_coleta") else datetime.now(BRT).isoformat(timespec="seconds")),
                    "erro": err_msg,
                }
                erros[slug] = {
                    "slug": slug,
                    "colecao": col_key,
                    "numero": base_rec["numero"],
                    "titulo": base_rec["titulo"],
                    "motivo": "erro_download",
                    "detalhe": err_msg,
                    "fonte_url": primary_url,
                }
                save_collection_state(col_key, state)
                save_erros(erros)
                continue

            digest = sha256_bytes(downloaded_bytes)
            ext = "pdf" if chosen_fmt == "pdf" else ("html" if chosen_fmt == "html" else "bin")
            raw_filename = f"{slug}.{ext}"
            raw_path = raw_dir / raw_filename

            if not raw_path.exists() or prev is None or prev.get("sha256") != digest:
                raw_path.write_bytes(downloaded_bytes)

            # Preserva data_coleta se hash e URL não mudaram (zero diffs fantasma)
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

            save_collection_state(col_key, state)
            downloaded_count += 1
            if downloaded_count <= 20 or downloaded_count % 25 == 0 or idx == len(catalog):
                print(
                    f"  [{col_key} {idx}/{len(catalog)}] OK {slug} ({chosen_fmt}, {len(downloaded_bytes)} bytes, compilado={chosen_compiled})",
                    flush=True,
                )
    finally:
        client.close()

    print(
        f"Resumo sync [{col_key}] ({mode}): baixados={downloaded_count}, metadados_atualizados={metadata_updated_count}, "
        f"inalterados={skipped_count}, erros={error_count}, total_no_state={len(state)}",
        flush=True,
    )
    return 0


def fetch_cnmp_catalog(client: CNMPClient, mode: str) -> list[dict[str, Any]]:
    """Coleta a listagem leve de atos do CNMP (t[]=2758 e t[]=2761) via paginação HTML sem hash=."""
    if mode == "pilot":
        print("Consultando amostra piloto CNMP (10 mais recentes + 5 antigos/variados)...", flush=True)
        total, page0 = client.fetch_listing_page(0)
        print(f"  Total reportado pelo portal CNMP: {total}", flush=True)
        sampled: list[dict[str, Any]] = []
        seen: set[str] = set()

        # 10 mais recentes (garantindo variedade de Resoluções e Conjuntas presentes na pág. 1)
        for it in page0[:10]:
            sampled.append(it)
            seen.add(it["id"])

        # 5 antigos/variados: meio do acervo + última página (2005) + eventuais extras
        total_est = total or 363
        mid_start = max(20, ((total_est // 2) // 20) * 20)
        q3_start = max(40, (((3 * total_est) // 4) // 20) * 20)
        last_start = max(20, ((total_est - 1) // 20) * 20)

        for st_off, take_from_end in ((mid_start, False), (q3_start, False), (last_start, True)):
            _, chunk = client.fetch_listing_page(st_off)
            if not chunk:
                continue
            picks = list(reversed(chunk))[:2] if take_from_end else chunk[:2]
            for it in picks:
                if it["id"] not in seen and len(sampled) < 15:
                    seen.add(it["id"])
                    sampled.append(it)
        return sampled

    print(f"Consultando índice completo do portal CNMP (modo={mode})...", flush=True)
    all_items: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    start = 0
    total: int | None = None

    while True:
        page_total, chunk = client.fetch_listing_page(start)
        if total is None and page_total is not None:
            total = page_total
            print(f"  Total reportado pelo portal CNMP: {total}", flush=True)
        if not chunk:
            break
        added = 0
        for it in chunk:
            if it["id"] not in seen_ids:
                seen_ids.add(it["id"])
                all_items.append(it)
                added += 1
        print(f"  Índice CNMP: {len(all_items)}/{total or '?'} atos listados (start={start})", flush=True)
        if added == 0:
            break
        start += len(chunk)
        if total is not None and len(all_items) >= total:
            break
        if len(chunk) < 20:
            break
    return all_items


def sync_cnmp_collection(mode: str, delay: float) -> int:
    col_key = "cnmp"
    raw_dir = raw_dir_for(col_key)
    raw_dir.mkdir(parents=True, exist_ok=True)

    state = load_collection_state(col_key)
    erros = load_erros()

    # Mapeia id -> slug já existente para manter estabilidade de slugs entre execuções
    id_to_slug: dict[str, str] = {}
    num_to_existing_slugs: dict[str, list[str]] = {}
    for slug, rec in state.items():
        cid = str(rec.get("id") or "")
        if cid:
            id_to_slug[cid] = slug
        n = normalize_numero(str(rec.get("numero") or ""))
        if n:
            num_to_existing_slugs.setdefault(n, []).append(slug)

    client = CNMPClient(delay=delay)
    downloaded_count = 0
    metadata_updated_count = 0
    skipped_count = 0
    revalidated_count = 0
    error_count = 0

    try:
        catalog = fetch_cnmp_catalog(client, mode)
        print(f"[cnmp] Total de itens na listagem (modo={mode}): {len(catalog)}", flush=True)

        # Conjunto de slugs já ocupados (preserva slugs existentes e evita colisões no mesmo ano)
        occupied_slugs: dict[str, str] = {slug: str(rec.get("id") or "") for slug, rec in state.items()}
        catalog_by_id: dict[str, dict[str, Any]] = {it["id"]: it for it in catalog}
        revalidate_ids: set[str] = set()

        def process_cnmp_item(item: dict[str, Any], idx_label: str, force_detail: bool = False) -> None:
            nonlocal downloaded_count, metadata_updated_count, skipped_count, error_count

            cnmp_id = str(item["id"])
            existing_slug = id_to_slug.get(cnmp_id)
            prev = state.get(existing_slug) if existing_slug else None

            # Em modo incremental, decide se precisa visitar a página de detalhe
            need_detail = force_detail or mode == "full" or prev is None
            if not need_detail and prev is not None:
                if prev.get("erro") or not prev.get("sha256"):
                    need_detail = True
                elif prev.get("titulo_listagem") != item.get("titulo_listagem"):
                    need_detail = True
                elif prev.get("resumo_listagem") != item.get("resumo_listagem"):
                    need_detail = True
                elif mode == "pilot" and prev.get("raw_file") and not (raw_dir / prev["raw_file"]).exists():
                    need_detail = True

            if not need_detail and prev is not None:
                skipped_count += 1
                return

            try:
                detail, detail_html_bytes = client.fetch_detail_page(item["detail_url"])
            except Exception as exc:
                error_count += 1
                err_slug = existing_slug or f"cnmp-id-{cnmp_id}"
                err_msg = f"Erro ao consultar página de detalhe ({item['detail_url']}): {exc}"
                print(f"  [cnmp {idx_label}] ERRO {err_slug}: {err_msg}", flush=True)
                erros[err_slug] = {
                    "slug": err_slug,
                    "colecao": "cnmp",
                    "numero": prev.get("numero", "") if prev else "",
                    "titulo": item.get("titulo_listagem", ""),
                    "motivo": "erro_detalhe",
                    "detalhe": err_msg,
                    "fonte_url": item["detail_url"],
                }
                save_erros(erros)
                return

            titulo = detail["titulo"] or item["titulo_listagem"]
            categoria = detail["categoria"] or ("Resoluções Conjuntas" if "conjunta" in titulo.lower() else "Resoluções")
            ementa = detail["ementa"] or item["resumo_listagem"]
            publicacao = detail["publicacao"]
            status_cnmp = detail["status_cnmp"]
            situacao_cnmp = detail["situacao_cnmp"]
            situacao_portal = status_cnmp or situacao_cnmp or "Vigente"

            meta = parse_cnmp_titulo_metadata(titulo, categoria=categoria, publicacao=publicacao)

            if existing_slug:
                slug = existing_slug
            else:
                slug = slug_for_cnmp(categoria, meta["numero"], meta["ano"], fallback_id=cnmp_id)
                if slug in occupied_slugs and occupied_slugs[slug] != cnmp_id:
                    slug = f"{slug}-id-{cnmp_id}"
                occupied_slugs[slug] = cnmp_id
                id_to_slug[cnmp_id] = slug
                if meta["numero"]:
                    num_to_existing_slugs.setdefault(meta["numero"], []).append(slug)

            candidates = choose_cnmp_document_candidates(detail["documentos"], item["detail_url"])
            primary_url = candidates[0][1] if candidates else item["detail_url"]
            primary_compiled = candidates[0][2] if candidates else False

            base_rec: dict[str, Any] = {
                "id": cnmp_id,
                "slug": slug,
                "colecao": "cnmp",
                "tipo_ato": meta["tipo_ato"],
                "numero": meta["numero"],
                "ano": meta["ano"],
                "titulo": titulo,
                "titulo_listagem": item.get("titulo_listagem", ""),
                "ementa": ementa,
                "resumo_listagem": item.get("resumo_listagem", ""),
                "data_ato": meta["data_ato"],
                "data_publicacao": meta["data_publicacao"],
                "publicacao": publicacao,
                "categoria": categoria,
                "status_cnmp": status_cnmp,
                "situacao_cnmp": situacao_cnmp,
                "situacao_portal": situacao_portal,
                "area": categoria,
                "tema": "",
                "assunto": "",
                "origem": "Conselho Nacional do Ministério Público (CNMP)",
                "detail_url": item["detail_url"],
                "documentos_cnmp": detail["documentos"],
                "fonte_url": primary_url,
                "texto_compilado": primary_compiled,
            }

            # Verifica se o documento principal mudou em relação ao state anterior
            raw_file_prev = prev.get("raw_file", "") if prev else ""
            raw_exists = bool(raw_file_prev and (raw_dir / raw_file_prev).exists())
            same_primary_url = bool(prev and prev.get("fonte_url") == primary_url and prev.get("sha256") and not prev.get("erro"))

            if same_primary_url and (mode != "pilot" or raw_exists):
                merged = {
                    **prev,
                    **base_rec,
                    "formato": prev.get("formato", ""),
                    "raw_file": prev.get("raw_file", ""),
                    "sha256": prev.get("sha256", ""),
                    "data_coleta": prev.get("data_coleta", ""),
                    "erro": None,
                }
                if merged != prev:
                    state[slug] = merged
                    save_collection_state(col_key, state)
                    metadata_updated_count += 1
                    # Ato novo ou atualizado: agenda revalidação de normas CNMP eventualmente citadas em alteração/revogação
                    _collect_referenced_cnmp_ids(titulo, ementa, cnmp_id, state, num_to_existing_slugs, revalidate_ids)
                else:
                    skipped_count += 1
                return

            # Baixa o documento por ordem de prioridade (Compilado -> Original -> Auxiliar -> HTML detalhe)
            last_err: str | None = None
            downloaded_bytes: bytes | None = None
            chosen_url = ""
            chosen_compiled = False
            chosen_fmt = ""

            for label, cand_url, is_compiled in candidates:
                if label == "detalhe_html_cnmp":
                    downloaded_bytes = detail_html_bytes
                    chosen_url = cand_url
                    chosen_compiled = False
                    chosen_fmt = "html"
                    last_err = None
                    break
                try:
                    content, ctype = client.download_document(cand_url)
                    if not content:
                        last_err = f"Resposta vazia em {label} ({cand_url})"
                        continue
                    chosen_fmt = detect_format(content, ctype, cand_url)
                    if chosen_fmt == "bin" and not cand_url.lower().endswith(".pdf"):
                        last_err = f"Formato binário não suportado em {label} ({cand_url})"
                        continue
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
                print(f"  [cnmp {idx_label}] ERRO {slug}: {err_msg}", flush=True)
                state[slug] = {
                    **base_rec,
                    "formato": prev.get("formato", "") if prev else "",
                    "raw_file": prev.get("raw_file", "") if prev else "",
                    "sha256": prev.get("sha256", "") if prev else "",
                    "data_coleta": (prev.get("data_coleta") if prev and prev.get("data_coleta") else datetime.now(BRT).isoformat(timespec="seconds")),
                    "erro": err_msg,
                }
                erros[slug] = {
                    "slug": slug,
                    "colecao": "cnmp",
                    "numero": base_rec["numero"],
                    "titulo": titulo,
                    "motivo": "erro_download",
                    "detalhe": err_msg,
                    "fonte_url": primary_url,
                }
                save_collection_state(col_key, state)
                save_erros(erros)
                return

            digest = sha256_bytes(downloaded_bytes)
            ext = "pdf" if chosen_fmt == "pdf" else ("html" if chosen_fmt == "html" else "bin")
            raw_filename = f"{slug}.{ext}"
            raw_path = raw_dir / raw_filename

            if not raw_path.exists() or prev is None or prev.get("sha256") != digest:
                raw_path.write_bytes(downloaded_bytes)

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
            if slug in erros and erros[slug].get("motivo") in ("erro_download", "erro_detalhe"):
                del erros[slug]
                save_erros(erros)

            save_collection_state(col_key, state)
            downloaded_count += 1
            # Em incremental, se um ato novo/alterado cita outra norma CNMP, marca para revalidação
            if mode == "incremental":
                _collect_referenced_cnmp_ids(titulo, ementa, cnmp_id, state, num_to_existing_slugs, revalidate_ids)

            if downloaded_count <= 20 or downloaded_count % 20 == 0 or force_detail:
                print(
                    f"  [cnmp {idx_label}] OK {slug} ({chosen_fmt}, {len(downloaded_bytes)} bytes, compilado={chosen_compiled}, status={situacao_portal})",
                    flush=True,
                )

        for idx, item in enumerate(catalog, start=1):
            process_cnmp_item(item, f"{idx}/{len(catalog)}", force_detail=False)

        # Revalidação inteligente (Ajuste 3): normas antigas do CNMP mencionadas em alterações/revogações recentes
        if mode == "incremental" and revalidate_ids:
            print(f"[cnmp] Revalidando {len(revalidate_ids)} norma(s) anterior(es) citada(s) em alterações/revogações recentes...", flush=True)
            for r_idx, target_id in enumerate(sorted(revalidate_ids), start=1):
                item = catalog_by_id.get(target_id)
                if item:
                    revalidated_count += 1
                    process_cnmp_item(item, f"reval {r_idx}/{len(revalidate_ids)}", force_detail=True)
    finally:
        client.close()

    print(
        f"Resumo sync [cnmp] ({mode}): baixados={downloaded_count}, metadados_atualizados={metadata_updated_count}, "
        f"revalidados={revalidated_count}, inalterados={skipped_count}, erros={error_count}, total_no_state={len(state)}",
        flush=True,
    )
    return 0


def _collect_referenced_cnmp_ids(
    titulo: str,
    ementa: str,
    source_id: str,
    state: dict[str, dict[str, Any]],
    num_to_existing_slugs: dict[str, list[str]],
    out_ids: set[str],
) -> None:
    """Identifica IDs de normas CNMP já presentes no state citadas em alteração/revogação por um ato novo."""
    text = f"{titulo} {ementa}"
    for m in CNMP_MOD_REF_RE.finditer(text):
        num = normalize_numero(m.group(1))
        for slug in num_to_existing_slugs.get(num, []):
            rec = state.get(slug)
            if rec and str(rec.get("id") or "") and str(rec.get("id")) != source_id:
                out_ids.add(str(rec["id"]))


def is_network_error(exc: Exception) -> bool:
    if isinstance(exc, (httpx.TimeoutException, httpx.TransportError)):
        return True
    msg = str(exc).lower()
    return any(tok in msg for tok in ("connecttimeout", "timed out", "connection refused", "network is unreachable"))


def run_sync(mode: str, delay: float, collection: str) -> int:
    ensure_dirs()
    targets = active_collections() if collection == "all" else [collection]
    if collection == "all" and referencia_enabled():
        targets.append("referencia")

    ok_cols: list[str] = []
    net_failed_cols: list[tuple[str, str]] = []
    other_failed_cols: list[tuple[str, str]] = []

    for col in targets:
        print(f"\n=== Sincronizando coleção: {col} ({COLLECTIONS[col]['label']}) ===", flush=True)
        try:
            if col in ("gpgj", "conjuntas"):
                rc = sync_mprj_collection(col, mode=mode, delay=delay)
            elif col == "cnmp":
                rc = sync_cnmp_collection(mode=mode, delay=delay)
            elif col == "referencia":
                from sync_referencia import sync_referencia_collection

                rc = sync_referencia_collection(mode=mode, delay=delay, client_factory=lambda d: BaseHttpClient(delay=d))
            else:
                print(f"[{col}] Coleção ainda em preparação (pulando).", flush=True)
                continue

            if rc == 0:
                ok_cols.append(col)
            else:
                other_failed_cols.append((col, f"exit code {rc}"))
        except Exception as exc:
            if is_network_error(exc):
                print(f"[aviso rede] Falha de conexão na coleção '{col}': {exc}", flush=True)
                net_failed_cols.append((col, str(exc)))
                if collection == "all":
                    print(f"  -> Isolamento de falhas ativo: continuando para as demais coleções...", flush=True)
                    continue
            else:
                print(f"[erro] Falha inesperada na coleção '{col}': {exc}", flush=True)
                other_failed_cols.append((col, str(exc)))
                if collection != "all":
                    raise

    print(
        f"\nSYNC_SUMMARY: ok={len(ok_cols)} ({','.join(ok_cols) or 'nenhuma'}) | "
        f"failed_network={len(net_failed_cols)} ({','.join(c for c, _ in net_failed_cols) or 'nenhuma'}) | "
        f"failed_other={len(other_failed_cols)} ({','.join(c for c, _ in other_failed_cols) or 'nenhuma'})",
        flush=True,
    )

    if other_failed_cols:
        return 1
    if not ok_cols and net_failed_cols:
        # Todas as coleções solicitadas falharam por rede/timeout
        return 2
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Sincroniza acervos normativos (MPRJ GPGJ, Conjuntas e CNMP).")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--pilot", action="store_true", help="Baixa amostra piloto (10 recentes + 5 antigas/variadas).")
    group.add_argument("--full", action="store_true", help="Varre todo o histórico com checkpoint retomável.")
    group.add_argument(
        "--incremental",
        action="store_true",
        help="Varre o índice leve e baixa apenas normas novas ou atualizadas.",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=DEFAULT_DELAY,
        help=f"Intervalo fixo entre requisições em segundos (padrão: {DEFAULT_DELAY}).",
    )
    parser.add_argument(
        "--collection",
        choices=["all", *active_collections(), *(["referencia"] if referencia_enabled() else [])],
        default="all",
        help="Coleção a sincronizar: gpgj, conjuntas, cnmp, referencia ou all (padrão: all).",
    )
    args = parser.parse_args()

    mode = "pilot" if args.pilot else ("full" if args.full else "incremental")
    return run_sync(mode=mode, delay=args.delay, collection=args.collection)


if __name__ == "__main__":
    sys.exit(main())
