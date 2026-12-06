"""Converte arquivos originais (PDF/HTML) de data/raw/ em Markdown estruturado em resolucoes/."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from markdownify import markdownify as md_convert

from common import (
    ERROS_PATH,
    RAW_DIR,
    RESOLUCOES_DIR,
    STATE_PATH,
    dump_frontmatter,
    ensure_dirs,
    format_numero_br,
    load_json,
    map_portal_situacao,
    parse_frontmatter,
    sort_key_numero,
    write_json_if_changed,
    write_text_if_changed,
)


def extract_pdf_markdown(pdf_path: Path) -> str:
    """Extrai texto estruturado de PDF usando pymupdf4llm (com fallback para pymupdf/fitz)."""
    import pymupdf4llm

    md_text = pymupdf4llm.to_markdown(str(pdf_path))
    return clean_extracted_markdown(md_text)


def extract_html_markdown(html_path: Path) -> str:
    """Extrai conteúdo limpo de HTML usando BeautifulSoup + markdownify."""
    html = html_path.read_text(encoding="utf-8", errors="replace")
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "nav", "header", "footer", "aside", "noscript"]):
        tag.decompose()
    main = soup.find("main") or soup.find("article") or soup.body or soup
    raw_md = md_convert(str(main), heading_style="ATX")
    return clean_extracted_markdown(raw_md)


def clean_extracted_markdown(text: str) -> str:
    """Normaliza espaçamento, quebras de linha e ruídos comuns de conversão PDF/HTML."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # Remove caracteres de controle invisíveis (exceto \n e \t)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    # Remove linhas isoladas que são apenas separadores de página ou espaços
    lines = [line.rstrip() for line in text.split("\n")]
    cleaned_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        # Remove marcadores isolados de número de página tipo "1", "2/3" ou "Página 1 de 2"
        if re.match(r"^(?:p[áa]gina\s+\d+(?:\s+de\s+\d+)?|\d+\s*/\s*\d+|\d{1,3})$", stripped, flags=re.IGNORECASE):
            continue
        # Remove links internos de navegação dos PDFs consolidados do MPRJ
        if re.match(r"^_?(?:Ver Resumo e Detalhes do Ato Normativo\.?|Voltar ao T[íi]tulo)_?$", stripped, flags=re.IGNORECASE):
            continue
        cleaned_lines.append(line)
    result = "\n".join(cleaned_lines)
    # Colapsa mais de 2 linhas em branco consecutivas
    result = re.sub(r"\n{3,}", "\n\n", result)
    return result.strip()


def useful_char_count(text: str) -> int:
    return len(re.sub(r"[^0-9A-Za-zÀ-ÿ]+", "", text))


def format_heading(numero: str, ano: int | None, titulo: str) -> str:
    if numero and ano:
        return f"# Resolução nº {format_numero_br(numero)}/{ano}"
    if numero:
        return f"# Resolução nº {format_numero_br(numero)}"
    return f"# {titulo or 'Resolução'}"


def default_situacao_block(status: str) -> str:
    if status == "revogada":
        return "> **Situação normativa:** Revogada / Eficácia exaurida (conforme portal oficial do MPRJ)."
    if status == "inexistente":
        return "> **Situação normativa:** Ato inexistente no portal oficial do MPRJ."
    return "> **Situação normativa:** Vigente."


def build_all(force: bool = False) -> int:
    ensure_dirs()
    state: dict[str, dict[str, Any]] = load_json(STATE_PATH, {})
    erros: dict[str, dict[str, Any]] = load_json(ERROS_PATH, {})

    if not state:
        print("data/state.json está vazio. Execute scripts/1_sync.py primeiro.", flush=True)
        return 1

    built_count = 0
    skipped_count = 0
    ocr_count = 0
    missing_raw_count = 0

    slugs = sorted(
        state.keys(),
        key=lambda s: sort_key_numero(state[s].get("numero", "")),
        reverse=True,
    )

    for idx, slug in enumerate(slugs, start=1):
        rec = state[slug]
        if rec.get("erro"):
            skipped_count += 1
            continue

        md_path = RESOLUCOES_DIR / f"{slug}.md"
        existing_fm: dict[str, Any] = {}
        existing_body = ""
        if md_path.exists():
            try:
                existing_fm, existing_body = parse_frontmatter(md_path.read_text(encoding="utf-8"))
            except Exception:
                existing_fm = {}

        base_status = map_portal_situacao(rec.get("situacao_portal"))

        # Verifica se o .md já está atualizado (idempotência sem exigir data/raw/ presente no CI)
        if not force and existing_fm:
            same_hash = str(existing_fm.get("hash_origem", "")) == str(rec.get("sha256", ""))
            same_meta = (
                str(existing_fm.get("ementa", "")) == str(rec.get("ementa", ""))
                and str(existing_fm.get("area", "")) == str(rec.get("area", ""))
                and str(existing_fm.get("tema", "")) == str(rec.get("tema", ""))
                and str(existing_fm.get("assunto", "")) == str(rec.get("assunto", ""))
                and str(existing_fm.get("data_publicacao", "")) == str(rec.get("data_publicacao", ""))
                and str(existing_fm.get("fonte_url", "")) == str(rec.get("fonte_url", ""))
                and bool(existing_fm.get("texto_compilado", False)) == bool(rec.get("texto_compilado", False))
            )
            if same_hash and same_meta:
                skipped_count += 1
                continue

        # Caso especial: Ato Inexistente sem arquivo
        if base_status == "inexistente" and not rec.get("raw_file"):
            fm = {
                "numero": str(rec.get("numero") or ""),
                "ano": rec.get("ano"),
                "data_publicacao": rec.get("data_publicacao") or "",
                "status": "inexistente",
                "ementa": rec.get("ementa") or "",
                "area": rec.get("area") or "",
                "tema": rec.get("tema") or "",
                "assunto": rec.get("assunto") or "",
                "altera": existing_fm.get("altera", []),
                "alterada_por": existing_fm.get("alterada_por", []),
                "revoga": existing_fm.get("revoga", []),
                "revogada_por": existing_fm.get("revogada_por", []),
                "texto_compilado": False,
                "precisa_ocr": False,
                "fonte_url": rec.get("fonte_url") or "",
                "hash_origem": "",
            }
            heading = format_heading(fm["numero"], fm["ano"], rec.get("titulo", ""))
            body = (
                f"{heading}\n\n"
                f"{default_situacao_block('inexistente')}\n\n"
                f"_Registro classificado como **Ato Inexistente** no portal oficial do MPRJ._\n"
            )
            if write_text_if_changed(md_path, dump_frontmatter(fm, body)):
                built_count += 1
            else:
                skipped_count += 1
            continue

        raw_file = rec.get("raw_file") or ""
        raw_path = RAW_DIR / raw_file if raw_file else None

        # Se apenas metadados mudaram mas o hash do PDF não mudou e o .md já existe, preserva o texto do corpo
        if (
            not force
            and existing_fm
            and str(existing_fm.get("hash_origem", "")) == str(rec.get("sha256", ""))
            and (raw_path is None or not raw_path.exists())
        ):
            fm = {
                **existing_fm,
                "numero": str(rec.get("numero") or existing_fm.get("numero") or ""),
                "ano": rec.get("ano") if rec.get("ano") is not None else existing_fm.get("ano"),
                "data_publicacao": rec.get("data_publicacao") or "",
                "ementa": rec.get("ementa") or "",
                "area": rec.get("area") or "",
                "tema": rec.get("tema") or "",
                "assunto": rec.get("assunto") or "",
                "texto_compilado": bool(rec.get("texto_compilado", False)),
                "fonte_url": rec.get("fonte_url") or "",
                "hash_origem": rec.get("sha256") or "",
            }
            if write_text_if_changed(md_path, dump_frontmatter(fm, existing_body)):
                built_count += 1
            else:
                skipped_count += 1
            continue

        if raw_path is None or not raw_path.exists():
            missing_raw_count += 1
            print(f"  [aviso] Arquivo bruto ausente para {slug}: {raw_file}", flush=True)
            continue

        fmt = (rec.get("formato") or "").lower()
        precisa_ocr = False
        extracted = ""
        try:
            if fmt == "pdf":
                extracted = extract_pdf_markdown(raw_path)
            elif fmt == "html":
                extracted = extract_html_markdown(raw_path)
            else:
                extracted = ""
        except Exception as exc:
            print(f"  [erro extração] {slug}: {exc}", flush=True)
            precisa_ocr = True
            erros[slug] = {
                "slug": slug,
                "numero": rec.get("numero", ""),
                "titulo": rec.get("titulo", ""),
                "motivo": "erro_extracao",
                "detalhe": str(exc),
                "fonte_url": rec.get("fonte_url", ""),
            }

        if not precisa_ocr and useful_char_count(extracted) < 100:
            precisa_ocr = True
            ocr_count += 1
            erros[slug] = {
                "slug": slug,
                "numero": rec.get("numero", ""),
                "titulo": rec.get("titulo", ""),
                "motivo": "pdf_sem_texto_ocr",
                "detalhe": f"Texto extraído insuficiente ({useful_char_count(extracted)} caracteres úteis).",
                "fonte_url": rec.get("fonte_url", ""),
            }
        elif not precisa_ocr and slug in erros and erros[slug].get("motivo") in ("pdf_sem_texto_ocr", "erro_extracao"):
            del erros[slug]

        fm = {
            "numero": str(rec.get("numero") or ""),
            "ano": rec.get("ano"),
            "data_publicacao": rec.get("data_publicacao") or "",
            "status": existing_fm.get("status", base_status) if existing_fm else base_status,
            "ementa": rec.get("ementa") or "",
            "area": rec.get("area") or "",
            "tema": rec.get("tema") or "",
            "assunto": rec.get("assunto") or "",
            "altera": existing_fm.get("altera", []),
            "alterada_por": existing_fm.get("alterada_por", []),
            "revoga": existing_fm.get("revoga", []),
            "revogada_por": existing_fm.get("revogada_por", []),
            "texto_compilado": bool(rec.get("texto_compilado", False)),
            "precisa_ocr": precisa_ocr,
            "fonte_url": rec.get("fonte_url") or "",
            "hash_origem": rec.get("sha256") or "",
        }

        heading = format_heading(fm["numero"], fm["ano"], rec.get("titulo", ""))
        situacao_line = default_situacao_block(base_status)
        if precisa_ocr:
            body_text = (
                f"_Documento original em PDF sem camada de texto pesquisável (`precisa_ocr: true`). "
                f"Consulte a [fonte oficial]({fm['fonte_url']})._"
            )
            if extracted:
                body_text += f"\n\n{extracted}"
        else:
            body_text = extracted

        full_body = f"{heading}\n\n{situacao_line}\n\n{body_text}\n"
        if write_text_if_changed(md_path, dump_frontmatter(fm, full_body)):
            built_count += 1
        else:
            skipped_count += 1

        if built_count > 0 and (built_count <= 15 or built_count % 100 == 0):
            print(f"  [{idx}/{len(slugs)}] Convertido {slug}.md (ocr={precisa_ocr})", flush=True)

    ordered_erros = {k: erros[k] for k in sorted(erros.keys())}
    write_json_if_changed(ERROS_PATH, ordered_erros)

    print(
        f"\nResumo build_md: gerados_ou_atualizados={built_count}, inalterados={skipped_count}, "
        f"precisa_ocr={ocr_count}, raw_ausente={missing_raw_count}",
        flush=True,
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Converte arquivos brutos em Markdown estruturado.")
    parser.add_argument("--force", action="store_true", help="Reprocessa todos os arquivos ignorando cache de hash.")
    args = parser.parse_args()
    return build_all(force=args.force)


if __name__ == "__main__":
    sys.exit(main())
