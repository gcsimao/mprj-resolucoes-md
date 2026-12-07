"""Utilitários compartilhados pelo pipeline de resoluções do MPRJ."""

from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any

import yaml

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
RAW_DIR = DATA_DIR / "raw"
RESOLUCOES_DIR = ROOT_DIR / "resolucoes"
GRAPH_DIR = ROOT_DIR / "graph"

# Registro central de coleções normativas (usado por sync, link_graph, wiki, ai_index e validate)
COLLECTIONS: dict[str, dict[str, Any]] = {
    "gpgj": {
        "dir": "resolucoes",
        "slug_prefix": "res",
        "label": "Resoluções GPGJ",
        "tipo_ato_default": "Resolução GPGJ",
        "origem_api": ["gpgj"],
        "tipo_de_ato_api": [],
        "state_file": "state.json",
        "raw_subdir": "",
        "group_by_year": True,
        "kind": "normativa",
        "enabled": True,
    },
    "conjuntas": {
        "dir": "conjuntas",
        "slug_prefix": "conj",
        "label": "Resoluções Conjuntas MPRJ",
        "tipo_ato_default": "Resolução Conjunta GPGJ/CGMP",
        "origem_api": ["gpgjCgmp"],
        "tipo_de_ato_api": ["resolucoesConjuntas"],
        "state_file": "state_conjuntas.json",
        "raw_subdir": "conjuntas",
        "group_by_year": True,
        "kind": "normativa",
        "enabled": True,
    },
    "cnmp": {
        "dir": "cnmp",
        "slug_prefix": "cnmp",
        "label": "Atos do CNMP",
        "tipo_ato_default": "Resolução CNMP",
        "origem_api": None,
        "tipo_de_ato_api": None,
        "state_file": "state_cnmp.json",
        "raw_subdir": "cnmp",
        "group_by_year": True,
        "kind": "normativa",
        "enabled": True,
    },
    "referencia": {
        "dir": "referencia-base",
        "slug_prefix": "ref",
        "label": "Legislação Estruturante",
        "tipo_ato_default": "Legislação Estruturante",
        "origem_api": None,
        "tipo_de_ato_api": None,
        "state_file": "state_referencia.json",
        "raw_subdir": "referencia",
        "group_by_year": False,
        "kind": "referencia",
        "enabled": True,
    },
}


def active_collections() -> list[str]:
    """Retorna chaves das coleções NORMATIVAS ativas (gpgj, conjuntas, cnmp) em ordem determinística.

    A coleção de legislação de referência (`kind == "referencia"`) fica de fora de propósito:
    leis federais/estaduais não entram no grafo de alterações/revogações, no ai-index (Etapa 1)
    nem no loop de normas internas da wiki. Use `referencia_enabled()` para tratá-la à parte.
    """
    return [k for k, v in COLLECTIONS.items() if v.get("enabled") and v.get("kind", "normativa") == "normativa"]


def normative_collections() -> list[str]:
    """Alias explícito de `active_collections()` (somente coleções normativas internas)."""
    return active_collections()


def referencia_enabled() -> bool:
    """Indica se a coleção de Legislação Estruturante (`referencia-base/`) está habilitada."""
    return bool(COLLECTIONS["referencia"].get("enabled"))


def state_path_for(col_key: str) -> Path:
    """Retorna o caminho do arquivo de state JSON para uma coleção."""
    return DATA_DIR / str(COLLECTIONS[col_key]["state_file"])


def raw_dir_for(col_key: str) -> Path:
    """Retorna o diretório de arquivos brutos (PDF/HTML) de uma coleção."""
    sub = str(COLLECTIONS[col_key].get("raw_subdir") or "").strip()
    return (RAW_DIR / sub) if sub else RAW_DIR


def collection_dir(col_key: str) -> Path:
    """Retorna o diretório raiz dos arquivos .md de uma coleção."""
    return ROOT_DIR / str(COLLECTIONS[col_key]["dir"])


def iter_collection_md_files(collections: list[str] | None = None) -> list[tuple[str, dict[str, Any], Path]]:
    """Itera sobre todos os arquivos normativos .md das coleções (ignorando index.md)."""
    results: list[tuple[str, dict[str, Any], Path]] = []
    target_keys = collections if collections is not None else list(COLLECTIONS.keys())
    for col_key in target_keys:
        col_cfg = COLLECTIONS.get(col_key)
        if not col_cfg:
            continue
        col_dir = ROOT_DIR / col_cfg["dir"]
        if not col_dir.exists():
            continue
        for path in sorted(col_dir.glob("*.md")):
            if path.name.lower() == "index.md":
                continue
            results.append((col_key, col_cfg, path))
    return results

STATE_PATH = DATA_DIR / "state.json"
ERROS_PATH = DATA_DIR / "erros.json"
RELACOES_PATH = GRAPH_DIR / "relacoes.json"
INDICE_PATH = GRAPH_DIR / "INDICE.md"

BASE_URL = "https://www.mprj.mp.br"
PORTAL_URL = f"{BASE_URL}/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes"
CONJUNTAS_PORTAL_URL = f"{BASE_URL}/servicos/consulta-juridica/resolucoes/resolucoes-conjuntas-gpgj-cgmp"
CNMP_BASE_URL = "https://www.cnmp.mp.br"
CNMP_RESULTS_URL = (
    f"{CNMP_BASE_URL}/portal/atos-e-normas-separador/atos-e-normas-resultados"
    "?o=l.start_date&w1=after&d1=&w2=before&d2=&t[0]=2758&t[1]=2761"
)
USER_AGENT = "MPRJ-Resolucoes-MD-Bot/1.0 (+https://github.com/gcsimao/mprj-resolucoes-md)"
# O WAF do Planalto derruba conexões cujo User-Agent não começa com "Mozilla/5.0 (compatible; ...)"
# (ver docs/DISCOVERY.md §8.1); a identificação do bot é mantida dentro do token "compatible".
REFERENCIA_USER_AGENT = "Mozilla/5.0 (compatible; MPRJ-Resolucoes-MD-Bot/1.0; +https://github.com/gcsimao/mprj-resolucoes-md)"
REFERENCIA_CATALOG_PATH = DATA_DIR / "referencia_catalog.json"

FRONTMATTER_KEY_ORDER = [
    "colecao",
    "tipo_ato",
    "numero",
    "ano",
    "data_publicacao",
    "status",
    "ementa",
    "area",
    "tema",
    "assunto",
    "altera",
    "alterada_por",
    "revoga",
    "revogada_por",
    "texto_compilado",
    "precisa_ocr",
    "fonte_url",
    "hash_origem",
]

REQUIRED_FRONTMATTER_KEYS = [
    "numero",
    "ano",
    "data_publicacao",
    "status",
    "ementa",
    "altera",
    "alterada_por",
    "revoga",
    "revogada_por",
    "texto_compilado",
    "precisa_ocr",
    "fonte_url",
    "hash_origem",
]


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    RESOLUCOES_DIR.mkdir(parents=True, exist_ok=True)
    GRAPH_DIR.mkdir(parents=True, exist_ok=True)
    for col_key in active_collections():
        collection_dir(col_key).mkdir(parents=True, exist_ok=True)
        raw_dir_for(col_key).mkdir(parents=True, exist_ok=True)


def normalize_numero(raw_num: str) -> str:
    """Normaliza número de resolução removendo pontos de milhar e zeros à esquerda."""
    cleaned = raw_num.strip().replace(".", "").replace(" ", "")
    m = re.match(r"^0*(\d+)(.*)$", cleaned)
    if not m:
        return cleaned
    digits, suffix = m.group(1), m.group(2).upper()
    return f"{int(digits)}{suffix}"


def slug_for_numero(numero: str, fallback_id: Any = None, prefix: str = "res") -> str:
    """Gera slug com zero-padding de 4 dígitos (ex.: res-0001, res-2814, conj-0056)."""
    if numero:
        norm = normalize_numero(numero)
        m = re.match(r"^(\d+)(.*)$", norm)
        if m:
            digits = int(m.group(1))
            suffix = re.sub(r"[^a-z0-9-]+", "-", m.group(2).lower()).strip("-")
            base = f"{prefix}-{digits:04d}"
            return f"{base}-{suffix}" if suffix else base
    return f"{prefix}-id-{fallback_id}"


def slug_for_cnmp(categoria: str, numero: str, ano: int | None, fallback_id: Any = None) -> str:
    """Gera slug livre de colisão para atos do CNMP (cnmp-res-XXXX-AAAA / cnmp-conj-XXXX-AAAA)."""
    cat_low = (categoria or "").lower()
    prefix = "cnmp-conj" if "conjunt" in cat_low else "cnmp-res"
    if numero:
        norm = normalize_numero(numero)
        m = re.match(r"^(\d+)(.*)$", norm)
        if m:
            digits = int(m.group(1))
            suffix = re.sub(r"[^a-z0-9-]+", "-", m.group(2).lower()).strip("-")
            base = f"{prefix}-{digits:04d}"
            if suffix:
                base = f"{base}-{suffix}"
            if ano:
                return f"{base}-{ano}"
            return base
    return f"{prefix}-id-{fallback_id}"


PT_MONTHS = {
    "janeiro": 1,
    "fevereiro": 2,
    "marco": 3,
    "março": 3,
    "abril": 4,
    "maio": 5,
    "junho": 6,
    "julho": 7,
    "agosto": 8,
    "setembro": 9,
    "outubro": 10,
    "novembro": 11,
    "dezembro": 12,
}


def parse_pt_date_extenso(text: str | None) -> str | None:
    """Converte data em português ('27 de outubro de 2026', '1º de maio de 2019' ou '16/11/2026') para YYYY-MM-DD."""
    if not text:
        return None
    s = str(text).strip()
    m_br = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4})\b", s)
    if m_br:
        d, mo, y = int(m_br.group(1)), int(m_br.group(2)), int(m_br.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    m_ext = re.search(
        r"\b(\d{1,2})[º°]?\s+de\s+([a-zç]+)\s+de\s+(\d{4})\b",
        s,
        flags=re.IGNORECASE,
    )
    if m_ext:
        d = int(m_ext.group(1))
        mo = PT_MONTHS.get(m_ext.group(2).lower())
        y = int(m_ext.group(3))
        if mo and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return None


def parse_cnmp_titulo_metadata(titulo: str, categoria: str = "", publicacao: str = "") -> dict[str, Any]:
    """Extrai numero, ano, data_ato, data_publicacao e tipo_ato de um ato do CNMP."""
    titulo = re.sub(r"\s+", " ", (titulo or "").replace("\xa0", " ")).strip()
    numero = ""
    m_num = re.search(
        r"n[º°o\.]*\s*([\d\.]+(?:\s*-\s*[A-Za-z])?)",
        titulo,
        flags=re.IGNORECASE,
    )
    if m_num:
        numero = normalize_numero(m_num.group(1))

    data_ato = parse_pt_date_extenso(titulo) or ""
    # Na linha de Publicação do CNMP, prioriza "edição de DD/MM/AAAA" ou qualquer data
    data_pub = ""
    if publicacao:
        m_ed = re.search(r"edi[çc][ãa]o\s+de\s+(\d{1,2}/\d{1,2}/\d{4})", publicacao, flags=re.IGNORECASE)
        if m_ed:
            data_pub = parse_pt_date_extenso(m_ed.group(1)) or ""
        if not data_pub:
            data_pub = parse_pt_date_extenso(publicacao) or ""
    if not data_pub:
        data_pub = data_ato

    ano: int | None = None
    if data_ato:
        ano = int(data_ato[:4])
    else:
        m_slash_yr = re.search(r"/\s*(19\d{2}|20\d{2})\b", titulo)
        if m_slash_yr:
            ano = int(m_slash_yr.group(1))
        elif data_pub:
            ano = int(data_pub[:4])
        else:
            m_year = re.search(r"\b(19\d{2}|20\d{2})\b", titulo)
            if m_year:
                ano = int(m_year.group(1))

    is_conjunta = "conjunt" in (categoria or "").lower() or "conjunt" in titulo.lower()
    tipo_ato = "Resolução Conjunta CNMP" if is_conjunta else "Resolução CNMP"

    return {
        "numero": numero,
        "ano": ano,
        "data_ato": data_ato,
        "data_publicacao": data_pub,
        "tipo_ato": tipo_ato,
        "is_conjunta": is_conjunta,
    }


def format_numero_br(numero: str) -> str:
    """Formata número no padrão brasileiro com separador de milhar (ex.: 2814 -> 2.814)."""
    m = re.match(r"^(\d+)(.*)$", str(numero))
    if not m:
        return str(numero)
    digits = int(m.group(1))
    suffix = m.group(2)
    formatted = f"{digits:,}".replace(",", ".")
    return f"{formatted}{suffix}"


def sort_key_numero(numero: str) -> tuple[int, str]:
    """Chave de ordenação numérica para números de resolução."""
    m = re.match(r"^(\d+)(.*)$", normalize_numero(str(numero)))
    if not m:
        return (0, str(numero))
    return (int(m.group(1)), m.group(2))


def parse_liferay_date(value: str | None) -> str | None:
    """Converte data Liferay ('Dec 3, 2026 12:00:00 AM') ou BR ('01/12/2026') para YYYY-MM-DD."""
    if not value:
        return None
    text = str(value).strip()
    if re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        return text
    for fmt in (
        "%b %d, %Y %I:%M:%S %p",
        "%B %d, %Y %I:%M:%S %p",
        "%b %d, %Y",
        "%d/%m/%Y",
        "%Y-%m-%dT%H:%M:%S",
    ):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def parse_titulo_metadata(titulo: str, data_publicacao_raw: str | None = None) -> dict[str, Any]:
    """Extrai numero, ano e data_publicacao a partir do título e campo dataDaPublicacao."""
    titulo = (titulo or "").strip()
    numero = ""
    m_num = re.search(
        r"n[º°o\.]*\s*([\d\.]+(?:\s*-\s*[A-Za-z])?)",
        titulo,
        flags=re.IGNORECASE,
    )
    if m_num:
        numero = normalize_numero(m_num.group(1))

    data_ato = None
    m_date = re.search(r"(\d{2}/\d{2}/\d{4})", titulo)
    if m_date:
        data_ato = parse_liferay_date(m_date.group(1))

    data_pub = parse_liferay_date(data_publicacao_raw) or data_ato or ""

    ano: int | None = None
    if data_ato:
        ano = int(data_ato[:4])
    elif data_pub:
        ano = int(data_pub[:4])
    else:
        m_year = re.search(r"\b(19\d{2}|20\d{2})\b", titulo)
        if m_year:
            ano = int(m_year.group(1))

    return {
        "numero": numero,
        "ano": ano,
        "data_ato": data_ato or "",
        "data_publicacao": data_pub,
    }


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def write_text_if_changed(path: Path, content: str) -> bool:
    """Escreve texto UTF-8 (LF) apenas se o conteúdo diferir do arquivo atual."""
    normalized = content.replace("\r\n", "\n")
    if path.exists():
        existing = path.read_text(encoding="utf-8").replace("\r\n", "\n")
        if existing == normalized:
            return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with tmp_path.open("w", encoding="utf-8", newline="\n") as f:
        f.write(normalized)
    os.replace(tmp_path, path)
    return True


def write_json_if_changed(path: Path, data: Any) -> bool:
    """Serializa JSON de forma determinística e só grava em disco se houver mudança."""
    serialized = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=False) + "\n"
    return write_text_if_changed(path, serialized)


def parse_frontmatter(md_text: str) -> tuple[dict[str, Any], str]:
    """Separa frontmatter YAML e corpo Markdown de um arquivo .md."""
    text = md_text.replace("\r\n", "\n")
    if not text.startswith("---\n"):
        raise ValueError("Arquivo não começa com delimitador YAML '---'")
    end_idx = text.find("\n---\n", 4)
    if end_idx == -1:
        if text.endswith("\n---"):
            end_idx = len(text) - 4
            body = ""
        else:
            raise ValueError("Delimitador de fechamento YAML '---' não encontrado")
    else:
        body = text[end_idx + 5 :]
    raw_yaml = text[4:end_idx]
    fm = yaml.safe_load(raw_yaml) or {}
    if not isinstance(fm, dict):
        raise ValueError("Frontmatter YAML não é um mapeamento")
    return fm, body


def dump_frontmatter(fm: dict[str, Any], body: str) -> str:
    """Renderiza frontmatter YAML com ordem determinística de chaves + corpo Markdown."""
    ordered: dict[str, Any] = {}
    for key in FRONTMATTER_KEY_ORDER:
        if key in fm:
            ordered[key] = fm[key]
    for key, val in fm.items():
        if key not in ordered:
            ordered[key] = val

    yaml_str = yaml.safe_dump(
        ordered,
        allow_unicode=True,
        sort_keys=False,
        default_flow_style=False,
        width=1000,
    ).strip()
    body_clean = body.lstrip("\n").rstrip() + "\n"
    return f"---\n{yaml_str}\n---\n\n{body_clean}"


def map_portal_situacao(situacao_portal: str | None) -> str:
    """Mapeia a situação oficial (MPRJ ou CNMP) para o status base."""
    s = (situacao_portal or "").strip().lower()
    if not s:
        return "vigente"
    if "inexistente" in s:
        return "inexistente"
    if "não consta revogação" in s or "nao consta revogacao" in s:
        return "vigente"
    if s == "vigente" or s.startswith("vigente"):
        return "vigente"
    if "revogad" in s or "exaurida" in s or "sem efeito" in s or "cancelad" in s:
        return "revogada"
    return "vigente"
