"""Gera índice estático compacto para o Chat IA client-side (BYOK) em site/quartz/static/ai-index.json.

Varre todas as coleções ativas configuradas em COLLECTIONS (resolucoes/, conjuntas/, cnmp/),
produzindo um índice JSON leve (~3 MB bruto / < 1 MB gzip) com identificação explícita do
acervo/tipo de ato (Resolução GPGJ, Resolução Conjunta GPGJ/CGMP, Resolução CNMP, Resolução Conjunta CNMP).
"""

from __future__ import annotations

import gzip
import json
import re
import sys
from pathlib import Path
from typing import Any

from common import (
    COLLECTIONS,
    DATA_DIR,
    REFERENCIA_CATALOG_PATH,
    ROOT_DIR,
    active_collections,
    format_numero_br,
    iter_collection_md_files,
    normalize_numero,
    parse_frontmatter,
    referencia_enabled,
    sort_key_numero,
)

AI_INDEX_PATH = ROOT_DIR / "site" / "quartz" / "static" / "ai-index.json"
SYNONYMS_PATH = DATA_DIR / "synonyms.json"
MAX_EXCERTO_CHARS = 380

MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
ART1_RE = re.compile(r"\bArt\.?\s*1[º°o\.]?\b", flags=re.IGNORECASE)


def extract_clean_excerto(body: str, max_chars: int = MAX_EXCERTO_CHARS) -> str:
    """Extrai excerto limpo dos primeiros dispositivos (priorizando a partir do Art. 1º)."""
    text = re.sub(r"^#\s+.+$", "", body, count=1, flags=re.MULTILINE)
    text = re.sub(r"^>\s*\*\*Situação normativa:\*\*.*$", "", text, flags=re.MULTILINE)
    text = re.split(r"\n\*\*Detalhes do Ato Normativo\*\*", text, maxsplit=1)[0]
    text = MD_LINK_RE.sub(r"\1", text)
    text = text.replace("**", "").replace("~~", "").replace("_", "").replace("`", "")
    text = re.sub(r"\s+", " ", text).strip()

    m_art = ART1_RE.search(text)
    snippet = text[m_art.start() :] if m_art else text

    if len(snippet) > max_chars:
        cut = snippet[:max_chars].rsplit(" ", 1)[0]
        snippet = cut.rstrip(",;:") + "…"
    return snippet


def wiki_slug_for_doc(col_cfg: dict[str, Any], slug: str, ano: Any) -> str:
    col_dir = col_cfg["dir"]
    ano_str = str(ano) if ano is not None else ""
    if col_cfg.get("group_by_year"):
        year_seg = ano_str if ano_str.isdigit() else "sem-ano"
        return f"{col_dir}/{year_seg}/{slug}"
    return f"{col_dir}/{slug}"


def build_explicit_title(col_key: str, tipo_ato: str, num: str, ano_str: str, slug: str) -> str:
    num_br = format_numero_br(num) if num else slug
    if col_key == "gpgj":
        return f"Resolução GPGJ nº {num_br}/{ano_str}" if num and ano_str.isdigit() else f"Resolução GPGJ nº {num_br}"
    if col_key == "conjuntas":
        return (
            f"Resolução Conjunta GPGJ/CGMP nº {num_br}/{ano_str}"
            if num and ano_str.isdigit()
            else f"Resolução Conjunta GPGJ/CGMP nº {num_br}"
        )
    if col_key == "cnmp":
        return f"{tipo_ato} nº {num_br}/{ano_str}" if num and ano_str.isdigit() else f"{tipo_ato} nº {num_br}"
    return f"{tipo_ato} {num_br}"


def load_synonyms() -> dict[str, dict[str, list[str]]]:
    """Carrega data/synonyms.json para embutir no índice estático do Chat IA."""
    if not SYNONYMS_PATH.exists():
        raise FileNotFoundError(f"Arquivo de sinônimos não encontrado: {SYNONYMS_PATH}")
    raw = json.loads(SYNONYMS_PATH.read_text(encoding="utf-8"))
    acronyms = raw.get("acronyms")
    phrases = raw.get("phrases")
    if not isinstance(acronyms, dict) or not isinstance(phrases, dict):
        raise ValueError("data/synonyms.json deve conter objetos 'acronyms' e 'phrases'.")
    return {
        "acronyms": {str(k): [str(x) for x in v] for k, v in acronyms.items()},
        "phrases": {str(k): [str(x) for x in v] for k, v in phrases.items()},
    }


# Siglas curtas usadas no dia a dia que não constam do catálogo (o catálogo traz as formas longas).
REF_EXTRA_SIGLAS: dict[str, list[str]] = {
    "ref-cf-1988": ["CF"],
    "ref-lei-7347-1985": ["ACP"],
}
REF_HEADING_RE = re.compile(r"^(#{2,4})\s+(.+?)\s*$")
REF_ANCHOR_RE = re.compile(r'<span id="((?:adct-)?art-\d+(?:-[a-z])?)" class="mgp-ref-art-anchor"></span>')


def build_ref_outline(body: str) -> list[list[Any]]:
    """Sumário estrutural leve: [nível, título, 1º artigo, último artigo] por Título/Capítulo/Seção."""
    events: list[tuple[str, Any]] = []
    for line in body.splitlines():
        m = REF_HEADING_RE.match(line)
        if m:
            text = MD_LINK_RE.sub(lambda mm: mm.group(1), m.group(2)).replace("**", "").strip()
            events.append(("h", (len(m.group(1)), text)))
            continue
        for a in REF_ANCHOR_RE.finditer(line):
            events.append(("a", a.group(1)))

    outline: list[list[Any]] = []
    for i, (kind, val) in enumerate(events):
        if kind != "h":
            continue
        level, text = val
        first = last = ""
        for kind2, val2 in events[i + 1 :]:
            if kind2 == "h" and val2[0] <= level:
                break
            if kind2 == "a":
                first = first or val2
                last = val2
        if first:
            outline.append([level, text, first, last])
    return outline


def build_referencias() -> list[dict[str, Any]]:
    """Diplomas da referencia-base/ (Etapa 2 / FEAT-008): só metadados + sumário; o texto é lido sob demanda."""
    if not referencia_enabled() or not REFERENCIA_CATALOG_PATH.exists():
        return []
    catalog = json.loads(REFERENCIA_CATALOG_PATH.read_text(encoding="utf-8"))
    ref_dir = ROOT_DIR / COLLECTIONS["referencia"]["dir"]
    refs: list[dict[str, Any]] = []
    for d in catalog.get("diplomas", []):
        slug = str(d.get("slug") or "")
        path = ref_dir / f"{slug}.md"
        if not slug or not path.exists():
            continue
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        siglas = [str(x) for x in (d.get("siglas") or [])] + REF_EXTRA_SIGLAS.get(slug, [])
        refs.append(
            {
                "slug": f"{COLLECTIONS['referencia']['dir']}/{slug}",
                "id": slug,
                "titulo": str(d.get("titulo") or fm.get("titulo") or slug),
                "tipo_ato": str(d.get("tipo_ato") or ""),
                "tipo_chave": str(d.get("tipo_chave") or ""),
                "numero": str(d.get("numero") or ""),
                "ano": d.get("ano"),
                "esfera": str(d.get("esfera") or ""),
                "apelido": str(d.get("apelido") or ""),
                "siglas": siglas,
                "aliases": [str(x) for x in (d.get("aliases") or [])],
                "ementa": re.sub(r"\s+", " ", str(d.get("ementa") or fm.get("ementa") or "")).strip(),
                "estrutura": build_ref_outline(body),
            }
        )
    return refs


def build_ai_index() -> int:
    collection_files = iter_collection_md_files(active_collections())
    if not collection_files:
        print("Nenhum arquivo .md encontrado nas coleções ativas.", flush=True)
        return 1

    entries: list[dict[str, Any]] = []
    counts_by_col: dict[str, int] = {}

    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        num = normalize_numero(str(fm.get("numero") or ""))
        ano = fm.get("ano")
        ano_str = str(ano) if ano is not None else ""
        tipo_ato = str(fm.get("tipo_ato") or col_cfg["tipo_ato_default"]).strip()
        titulo = build_explicit_title(col_key, tipo_ato, num, ano_str, slug)

        counts_by_col[col_key] = counts_by_col.get(col_key, 0) + 1

        tema_clean = " · ".join(p.strip() for p in str(fm.get("tema") or "").split(";") if p.strip())
        assunto_clean = " · ".join(p.strip() for p in str(fm.get("assunto") or "").split(";") if p.strip())
        raw_pub = fm.get("data_publicacao")
        data_pub = str(raw_pub).strip()[:10] if raw_pub not in (None, "") else ""

        entry: dict[str, Any] = {
            "slug": wiki_slug_for_doc(col_cfg, slug, ano),
            "id": slug,
            "colecao": col_key,
            "tipo_ato": tipo_ato,
            "numero": num,
            "ano": int(ano) if ano_str.isdigit() else None,
            "data_publicacao": data_pub,
            "titulo": titulo,
            "status": str(fm.get("status") or "vigente"),
            "area": str(fm.get("area") or ""),
            "tema": tema_clean,
            "assunto": assunto_clean,
            "ementa": re.sub(r"\s+", " ", str(fm.get("ementa") or "")).strip(),
            "altera": [str(x) for x in (fm.get("altera") or [])],
            "alterada_por": [str(x) for x in (fm.get("alterada_por") or [])],
            "revoga": [str(x) for x in (fm.get("revoga") or [])],
            "revogada_por": [str(x) for x in (fm.get("revogada_por") or [])],
            "excerto": extract_clean_excerto(body),
        }
        entries.append(entry)

    entries.sort(
        key=lambda e: (e.get("ano") or 0, sort_key_numero(e.get("numero") or ""), e.get("slug") or ""),
        reverse=True,
    )

    synonyms = load_synonyms()
    referencias = build_referencias()

    payload = {
        "version": 3,
        "collections": {k: COLLECTIONS[k]["label"] for k in active_collections()},
        "counts": counts_by_col,
        "total": len(entries),
        "synonyms": synonyms,
        "items": entries,
        "referencias": referencias,
    }

    AI_INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    AI_INDEX_PATH.write_bytes(raw_bytes)
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)

    print(
        f"Índice IA gerado em {AI_INDEX_PATH.relative_to(ROOT_DIR)}: "
        f"{len(entries)} normas ({counts_by_col}) | "
        f"sinônimos: {len(synonyms['acronyms'])} acronyms, {len(synonyms['phrases'])} phrases | "
        f"referência: {len(referencias)} diplomas | "
        f"bruto={len(raw_bytes) / (1024 * 1024):.2f} MB ({len(raw_bytes)} bytes) | "
        f"gzip={len(gz_bytes) / (1024 * 1024):.2f} MB ({len(gz_bytes)} bytes)",
        flush=True,
    )
    return 0


def main() -> int:
    return build_ai_index()


if __name__ == "__main__":
    sys.exit(main())
