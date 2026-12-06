"""Gera índice estático compacto para o Chat IA client-side (BYOK) em site/quartz/static/ai-index.json.

Varre todas as coleções configuradas em COLLECTIONS (resolucoes/, conjuntas/, cnmp/, referencia-base/),
produzindo um índice JSON leve (~2-3 MB bruto / < 1 MB gzip) carregado sob demanda no navegador.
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
    ROOT_DIR,
    format_numero_br,
    iter_collection_md_files,
    normalize_numero,
    parse_frontmatter,
    sort_key_numero,
)

AI_INDEX_PATH = ROOT_DIR / "site" / "quartz" / "static" / "ai-index.json"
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
    if m_art:
        snippet = text[m_art.start() :]
    else:
        snippet = text

    if len(snippet) > max_chars:
        cut = snippet[:max_chars].rsplit(" ", 1)[0]
        snippet = cut.rstrip(",;:") + "…"
    return snippet


def wiki_slug_for_doc(col_cfg: dict[str, Any], slug: str, ano: Any) -> str:
    col_dir = col_cfg["dir"]
    if col_cfg.get("group_by_year") and ano and str(ano).isdigit():
        return f"{col_dir}/{ano}/{slug}"
    return f"{col_dir}/{slug}"


def build_ai_index() -> int:
    collection_files = iter_collection_md_files()
    if not collection_files:
        print("Nenhum arquivo .md encontrado nas coleções configuradas.", flush=True)
        return 1

    entries: list[dict[str, Any]] = []
    for col_key, col_cfg, path in collection_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        num = normalize_numero(str(fm.get("numero") or ""))
        ano = fm.get("ano")
        ano_str = str(ano) if ano is not None else ""

        if col_key == "gpgj":
            titulo = (
                f"Resolução GPGJ nº {format_numero_br(num)}/{ano_str}"
                if num and ano_str.isdigit()
                else f"Resolução GPGJ nº {format_numero_br(num) or slug}"
            )
        else:
            titulo = str(fm.get("titulo") or fm.get("title") or f"{col_cfg['label']} {num or slug}").strip()

        entry: dict[str, Any] = {
            "slug": wiki_slug_for_doc(col_cfg, slug, ano),
            "colecao": col_key,
            "numero": num,
            "ano": int(ano) if ano_str.isdigit() else None,
            "titulo": titulo,
            "status": str(fm.get("status") or "vigente"),
            "area": str(fm.get("area") or ""),
            "tema": str(fm.get("tema") or ""),
            "assunto": str(fm.get("assunto") or ""),
            "ementa": re.sub(r"\s+", " ", str(fm.get("ementa") or "")).strip(),
            "altera": [str(x) for x in (fm.get("altera") or [])],
            "alterada_por": [str(x) for x in (fm.get("alterada_por") or [])],
            "revoga": [str(x) for x in (fm.get("revoga") or [])],
            "revogada_por": [str(x) for x in (fm.get("revogada_por") or [])],
            "excerto": extract_clean_excerto(body),
        }
        entries.append(entry)

    # Ordena da norma mais recente para a mais antiga
    entries.sort(
        key=lambda e: (e.get("ano") or 0, sort_key_numero(e.get("numero") or "")),
        reverse=True,
    )

    payload = {
        "version": 1,
        "collections": {k: v["label"] for k, v in COLLECTIONS.items()},
        "total": len(entries),
        "items": entries,
    }

    AI_INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    AI_INDEX_PATH.write_bytes(raw_bytes)
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)

    print(
        f"Índice IA gerado em {AI_INDEX_PATH.relative_to(ROOT_DIR)}: "
        f"{len(entries)} normas | bruto={len(raw_bytes) / (1024 * 1024):.2f} MB ({len(raw_bytes)} bytes) | "
        f"gzip={len(gz_bytes) / (1024 * 1024):.2f} MB ({len(gz_bytes)} bytes)",
        flush=True,
    )
    return 0


def main() -> int:
    return build_ai_index()


if __name__ == "__main__":
    sys.exit(main())
