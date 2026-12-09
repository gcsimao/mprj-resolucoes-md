"""Converte arquivos originais (PDF/HTML) de data/raw/ em Markdown estruturado por coleção.

Coleções suportadas (--collection):
  gpgj       data/state.json           -> resolucoes/
  conjuntas  data/state_conjuntas.json -> conjuntas/
  cnmp       data/state_cnmp.json      -> cnmp/
  referencia data/state_referencia.json -> referencia-base/ (Legislação Estruturante, ver scripts/referencia.py)
  all        Todas as coleções ativas com state disponível (padrão)
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from markdownify import markdownify as md_convert

from common import (
    COLLECTIONS,
    DATA_DIR,
    ERROS_PATH,
    active_collections,
    collection_dir,
    referencia_enabled,
    dump_frontmatter,
    ensure_dirs,
    format_numero_br,
    load_json,
    map_portal_situacao,
    parse_frontmatter,
    raw_dir_for,
    sort_key_numero,
    state_path_for,
    write_json_if_changed,
    write_text_if_changed,
)


_BULLETS_PATCHED = False
_BAD_PT_BULLETS = {"o", "O", "*", "¶", ">", "†", "‡"}


def _patch_pymupdf4llm_bullets() -> None:
    """Remove caracteres que corrompem português jurídico (ex.: artigo 'o ' virando '- ') de BULLETS do pymupdf4llm."""
    global _BULLETS_PATCHED
    if _BULLETS_PATCHED:
        return
    import pymupdf4llm.helpers.pymupdf_rag as rag
    import pymupdf4llm.helpers.utils as rag_utils

    clean_bullets = tuple(b for b in rag_utils.BULLETS if b not in _BAD_PT_BULLETS)
    rag_utils.BULLETS = clean_bullets
    rag.BULLETS = clean_bullets
    _BULLETS_PATCHED = True


def extract_pdf_markdown(pdf_path: Path) -> str:
    """Extrai texto estruturado de PDF usando pymupdf4llm com proteção contra perda de texto e falsos bullets."""
    import pymupdf
    import pymupdf4llm

    _patch_pymupdf4llm_bullets()
    md_default = clean_extracted_markdown(pymupdf4llm.to_markdown(str(pdf_path)))

    # Guarda de fidelidade: compara cobertura de caracteres úteis contra o texto bruto do PyMuPDF
    doc = pymupdf.open(str(pdf_path))
    raw_text = "\n".join(pg.get_text("text") for pg in doc)
    doc.close()
    # Ignora eventual bloco final 'Detalhes do Ato Normativo' do MPRJ na comparação de cobertura
    raw_main = raw_text.split("Detalhes do Ato Normativo", 1)[0]
    md_main = md_default.split("**Detalhes do Ato Normativo**", 1)[0]

    raw_useful = useful_char_count(raw_main)
    md_useful = useful_char_count(md_main)
    if raw_useful > 200 and md_useful < raw_useful * 0.92:
        md_alt = clean_extracted_markdown(
            pymupdf4llm.to_markdown(str(pdf_path), ignore_graphics=True, table_strategy="lines_strict")
        )
        alt_useful = useful_char_count(md_alt.split("**Detalhes do Ato Normativo**", 1)[0])
        if alt_useful > md_useful:
            md_default = md_alt
            md_useful = alt_useful
        # Se ainda perder >15% do texto útil (PDF com layout complexo), usa extração direta de texto do PyMuPDF
        if md_useful < raw_useful * 0.85:
            md_fallback = clean_extracted_markdown(raw_text)
            if useful_char_count(md_fallback.split("Detalhes do Ato Normativo", 1)[0]) > md_useful:
                return md_fallback

    return md_default


def extract_html_markdown(html_path: Path) -> str:
    """Extrai conteúdo limpo de HTML usando BeautifulSoup + markdownify."""
    html = html_path.read_text(encoding="utf-8", errors="replace")
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "nav", "header", "footer", "aside", "noscript"]):
        tag.decompose()
    # Botões do portal CNMP ("Imprimir conteúdo" -> ?tmpl=component&print=1) viram link relativo quebrado
    for a in soup.select('a[href*="tmpl=component"]'):
        parent = a.parent
        a.decompose()
        while parent is not None and parent.name in ("li", "ul", "ol") and not parent.get_text(strip=True):
            nxt = parent.parent
            parent.decompose()
            parent = nxt
    main = soup.select_one("#norma") or soup.find("main") or soup.find("article") or soup.body or soup
    raw_md = md_convert(str(main), heading_style="ATX")
    return clean_extracted_markdown(raw_md)


def clean_extracted_markdown(text: str) -> str:
    """Normaliza espaçamento, quebras de linha e ruídos comuns de conversão PDF/HTML."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    lines = [line.rstrip() for line in text.split("\n")]
    cleaned_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if re.match(r"^(?:p[áa]gina\s+\d+(?:\s+de\s+\d+)?|\d+\s*/\s*\d+|\d{1,3})$", stripped, flags=re.IGNORECASE):
            continue
        if re.match(r"^_?(?:Ver Resumo e Detalhes do Ato Normativo\.?|Voltar ao T[íi]tulo)_?$", stripped, flags=re.IGNORECASE):
            continue
        # Remove cabeçalhos repetidos de página dos PDFs oficiais do CNMP
        if re.match(r"^(?:#{1,3}\s*)?\*{0,2}CONSELHO NACIONAL DO MINIST[ÉE]RIO P[ÚU]BLICO\*{0,2}$", stripped, flags=re.IGNORECASE):
            continue
        cleaned_lines.append(line)
    result = "\n".join(cleaned_lines)
    # Mescla links adjacentes divididos por quebra de linha apontando para a mesma URL (artefato do pymupdf4llm)
    for pat, wrap in (
        (re.compile(r"~~\[([^\]]+)\]\(([^)\s]+)\)~~[ \t]*\n[ \t]*~~\[([^\]]+)\]\(\2\)~~"), "~~"),
        (re.compile(r"_\[([^\]]+)\]\(([^)\s]+)\)_[ \t]*\n[ \t]*_\[([^\]]+)\]\(\2\)_"), "_"),
        (re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)[ \t]*\n[ \t]*\[([^\]]+)\]\(\2\)"), ""),
    ):
        for _ in range(5):
            def _join_m(m: re.Match[str], w: str = wrap) -> str:
                a, url, b = m.group(1).rstrip(), m.group(2), m.group(3).lstrip()
                sep = "" if (a.endswith(("-", "/")) or b.startswith(("/", ",", ".", ";", ":", ")"))) else " "
                return f"{w}[{a}{sep}{b}]({url}){w}"
            new_res = pat.sub(_join_m, result)
            if new_res == result:
                break
            result = new_res
    # Colapsa mais de 2 linhas em branco consecutivas
    result = re.sub(r"\n{3,}", "\n\n", result)
    return result.strip()


def useful_char_count(text: str) -> int:
    return len(re.sub(r"[^0-9A-Za-zÀ-ÿ]+", "", text))


OCR_DIR = DATA_DIR / "ocr"


def load_ocr_override(col_key: str, slug: str, sha256: str) -> str | None:
    """Texto revisado de PDF escaneado (data/ocr/<coleção>/<slug>.md), versionado no Git.

    Só vale enquanto o `hash_origem` do arquivo bater com o sha256 do PDF atual: se o portal
    trocar o PDF, volta a extração normal (e o aviso `precisa_ocr`), sinalizando refazer o OCR.
    Não depende de data/raw/, então funciona no CI e com --force.
    """
    path = OCR_DIR / col_key / f"{slug}.md"
    if not sha256 or not path.exists():
        return None
    fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
    if str(fm.get("hash_origem", "")) != sha256:
        return None
    text = clean_extracted_markdown(body)
    return text if useful_char_count(text) >= 100 else None


def format_heading(col_key: str, tipo_ato: str, numero: str, ano: int | None, titulo: str) -> str:
    if col_key == "gpgj":
        if numero and ano:
            return f"# Resolução nº {format_numero_br(numero)}/{ano}"
        if numero:
            return f"# Resolução nº {format_numero_br(numero)}"
        return f"# {titulo or 'Resolução'}"

    prefix = tipo_ato or COLLECTIONS[col_key]["tipo_ato_default"]
    if numero and ano:
        return f"# {prefix} nº {format_numero_br(numero)}/{ano}"
    if numero:
        return f"# {prefix} nº {format_numero_br(numero)}"
    return f"# {titulo or prefix}"


def default_situacao_block(col_key: str, status: str) -> str:
    org = "CNMP" if col_key == "cnmp" else "MPRJ"
    if status == "revogada":
        if col_key == "cnmp":
            return f"> **Situação normativa:** Revogada (conforme portal oficial do {org})."
        return f"> **Situação normativa:** Revogada / Eficácia exaurida (conforme portal oficial do {org})."
    if status == "inexistente":
        return f"> **Situação normativa:** Ato inexistente no portal oficial do {org}."
    return "> **Situação normativa:** Vigente."


def build_collection(
    col_key: str,
    erros: dict[str, dict[str, Any]],
    force: bool = False,
    only_slugs: set[str] | None = None,
) -> tuple[int, int, int, int]:
    state_path = state_path_for(col_key)
    state: dict[str, dict[str, Any]] = load_json(state_path, {})
    if not state:
        print(f"[{col_key}] {state_path.name} ausente ou vazio — pulando.", flush=True)
        return 0, 0, 0, 0

    out_dir = collection_dir(col_key)
    raw_dir = raw_dir_for(col_key)
    out_dir.mkdir(parents=True, exist_ok=True)

    built_count = 0
    skipped_count = 0
    ocr_count = 0
    missing_raw_count = 0

    if col_key == "cnmp":
        slugs = sorted(
            state.keys(),
            key=lambda s: (int(state[s].get("ano") or 0), sort_key_numero(state[s].get("numero", "")), s),
            reverse=True,
        )
    else:
        slugs = sorted(
            state.keys(),
            key=lambda s: sort_key_numero(state[s].get("numero", "")),
            reverse=True,
        )

    for idx, slug in enumerate(slugs, start=1):
        if only_slugs is not None and slug not in only_slugs:
            continue
        rec = state[slug]
        if rec.get("erro"):
            skipped_count += 1
            continue

        md_path = out_dir / f"{slug}.md"
        existing_fm: dict[str, Any] = {}
        existing_body = ""
        if md_path.exists():
            try:
                existing_fm, existing_body = parse_frontmatter(md_path.read_text(encoding="utf-8"))
            except Exception:
                existing_fm = {}

        base_status = map_portal_situacao(rec.get("situacao_portal"))
        tipo_ato = str(rec.get("tipo_ato") or COLLECTIONS[col_key]["tipo_ato_default"])

        # Texto revisado de PDF escaneado (data/ocr/) vale antes de data/raw/, com --force e no CI.
        # Com ele, o .md é sempre recalculado (write_text_if_changed evita regravar à toa).
        ocr_text = load_ocr_override(col_key, slug, str(rec.get("sha256") or ""))

        # Verifica idempotência sem exigir data/raw/ no CI
        if not force and existing_fm and ocr_text is None:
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
            if col_key != "gpgj":
                same_meta = (
                    same_meta
                    and str(existing_fm.get("colecao", "")) == col_key
                    and str(existing_fm.get("tipo_ato", "")) == tipo_ato
                )
            if same_hash and same_meta:
                skipped_count += 1
                continue

        # Caso especial: Ato Inexistente sem arquivo
        if base_status == "inexistente" and not rec.get("raw_file"):
            fm: dict[str, Any] = {}
            if col_key != "gpgj":
                fm["colecao"] = col_key
                fm["tipo_ato"] = tipo_ato
            fm.update(
                {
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
            )
            heading = format_heading(col_key, tipo_ato, fm["numero"], fm["ano"], rec.get("titulo", ""))
            org = "CNMP" if col_key == "cnmp" else "MPRJ"
            body = (
                f"{heading}\n\n"
                f"{default_situacao_block(col_key, 'inexistente')}\n\n"
                f"_Registro classificado como **Ato Inexistente** no portal oficial do {org}._\n"
            )
            if write_text_if_changed(md_path, dump_frontmatter(fm, body)):
                built_count += 1
            else:
                skipped_count += 1
            continue

        raw_file = rec.get("raw_file") or ""
        raw_path = raw_dir / raw_file if raw_file else None

        # Se apenas metadados mudaram mas o hash do PDF não mudou e o .md já existe, preserva o corpo
        if (
            ocr_text is None
            and not force
            and existing_fm
            and str(existing_fm.get("hash_origem", "")) == str(rec.get("sha256", ""))
            and (raw_path is None or not raw_path.exists())
        ):
            fm = dict(existing_fm)
            if col_key != "gpgj":
                fm["colecao"] = col_key
                fm["tipo_ato"] = tipo_ato
            fm.update(
                {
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
            )
            if write_text_if_changed(md_path, dump_frontmatter(fm, existing_body)):
                built_count += 1
            else:
                skipped_count += 1
            continue

        if ocr_text is None and (raw_path is None or not raw_path.exists()):
            missing_raw_count += 1
            print(f"  [{col_key} aviso] Arquivo bruto ausente para {slug}: {raw_file}", flush=True)
            continue

        fmt = (rec.get("formato") or "").lower()
        precisa_ocr = False
        extracted = ""
        if ocr_text is not None:
            extracted = ocr_text
        else:
            try:
                if fmt == "pdf":
                    extracted = extract_pdf_markdown(raw_path)
                elif fmt == "html":
                    extracted = extract_html_markdown(raw_path)
                else:
                    extracted = ""
            except Exception as exc:
                print(f"  [{col_key} erro extração] {slug}: {exc}", flush=True)
                precisa_ocr = True
                erros[slug] = {
                    "slug": slug,
                    "colecao": col_key,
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
                "colecao": col_key,
                "numero": rec.get("numero", ""),
                "titulo": rec.get("titulo", ""),
                "motivo": "pdf_sem_texto_ocr",
                "detalhe": f"Texto extraído insuficiente ({useful_char_count(extracted)} caracteres úteis).",
                "fonte_url": rec.get("fonte_url", ""),
            }
        elif not precisa_ocr and slug in erros and erros[slug].get("motivo") in ("pdf_sem_texto_ocr", "erro_extracao"):
            del erros[slug]

        fm = {}
        if col_key != "gpgj":
            fm["colecao"] = col_key
            fm["tipo_ato"] = tipo_ato
        fm.update(
            {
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
        )

        heading = format_heading(col_key, tipo_ato, fm["numero"], fm["ano"], rec.get("titulo", ""))
        situacao_line = default_situacao_block(col_key, base_status)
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

        if built_count > 0 and (built_count <= 15 or built_count % 50 == 0):
            print(f"  [{col_key} {idx}/{len(slugs)}] Convertido {slug}.md (ocr={precisa_ocr})", flush=True)

    print(
        f"Resumo build_md [{col_key}]: gerados_ou_atualizados={built_count}, inalterados={skipped_count}, "
        f"precisa_ocr={ocr_count}, raw_ausente={missing_raw_count}",
        flush=True,
    )
    return built_count, skipped_count, ocr_count, missing_raw_count


def build_all(collection: str = "all", force: bool = False, only_slugs: set[str] | None = None) -> int:
    ensure_dirs()
    erros: dict[str, dict[str, Any]] = load_json(ERROS_PATH, {})
    targets = active_collections() if collection == "all" else [collection]

    tot_built = tot_skip = tot_ocr = tot_missing = 0
    for col in targets:
        if col == "referencia":
            continue
        b, s, o, m = build_collection(col, erros=erros, force=force, only_slugs=only_slugs)
        tot_built += b
        tot_skip += s
        tot_ocr += o
        tot_missing += m

    ordered_erros = {k: erros[k] for k in sorted(erros.keys())}
    write_json_if_changed(ERROS_PATH, ordered_erros)

    if referencia_enabled() and collection in ("all", "referencia"):
        from referencia import build_referencia_markdown

        rb, rs, rm = build_referencia_markdown(only_slugs=only_slugs)
        tot_built += rb
        tot_skip += rs
        tot_missing += rm

    print(
        f"\nResumo build_md (total): gerados_ou_atualizados={tot_built}, inalterados={tot_skip}, "
        f"precisa_ocr={tot_ocr}, raw_ausente={tot_missing}",
        flush=True,
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Converte arquivos brutos em Markdown estruturado.")
    parser.add_argument("--force", action="store_true", help="Reprocessa todos os arquivos ignorando cache de hash.")
    parser.add_argument(
        "--collection",
        choices=["all", *active_collections(), *(["referencia"] if referencia_enabled() else [])],
        default="all",
        help="Coleção a converter: gpgj, conjuntas, cnmp, referencia ou all (padrão: all).",
    )
    parser.add_argument(
        "--slugs-file",
        type=str,
        default="",
        help="Arquivo texto (1 slug por linha) para reprocessar seletivamente apenas esses atos.",
    )
    args = parser.parse_args()
    only_slugs: set[str] | None = None
    if args.slugs_file:
        lines = Path(args.slugs_file).read_text(encoding="utf-8").splitlines()
        only_slugs = {l.strip() for l in lines if l.strip()}
    return build_all(collection=args.collection, force=args.force, only_slugs=only_slugs)


if __name__ == "__main__":
    sys.exit(main())
