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
        "origem_api": ["gpgj"],
        "group_by_year": True,
    },
    "conjuntas": {
        "dir": "conjuntas",
        "slug_prefix": "conj",
        "label": "Resoluções Conjuntas",
        "origem_api": ["gpgjCgmp", "gpgjPre"],
        "group_by_year": True,
    },
    "cnmp": {
        "dir": "cnmp",
        "slug_prefix": "cnmp",
        "label": "Resoluções CNMP",
        "origem_api": None,
        "group_by_year": False,
    },
    "referencia": {
        "dir": "referencia-base",
        "slug_prefix": "ref",
        "label": "Legislação Estruturante",
        "origem_api": None,
        "group_by_year": False,
    },
}


def iter_collection_md_files() -> list[tuple[str, dict[str, Any], Path]]:
    """Itera sobre todos os arquivos normativos .md de todas as coleções (ignorando index.md)."""
    results: list[tuple[str, dict[str, Any], Path]] = []
    for col_key, col_cfg in COLLECTIONS.items():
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
USER_AGENT = "MPRJ-Resolucoes-MD-Bot/1.0 (+https://github.com/gcsimao/mprj-resolucoes-md)"

FRONTMATTER_KEY_ORDER = [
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
    """Mapeia a situação oficial da API do MPRJ para o status base."""
    s = (situacao_portal or "").strip().lower()
    if "inexistente" in s:
        return "inexistente"
    if "revogada" in s or "exaurida" in s:
        return "revogada"
    return "vigente"
