"""Páginas da wiki para a Legislação Estruturante (`referencia-base/` → `site/content/referencia-base/`).

Gera uma página plana por diploma (`referencia-base/<slug>.md`, sem pasta de ano), no padrão visual da
Proposta A (`.mgp-norma-header`), e o índice `referencia-base/index.md` organizado pelos blocos A, B e C.
"""

from __future__ import annotations

import html
import re
from pathlib import Path
from typing import Any

import yaml

from common import collection_dir, parse_frontmatter

BLOCO_LABELS = {
    "A": "Bloco A — Núcleo Constitucional e Orgânico do MP",
    "B": "Bloco B — Administração, Pessoal, Finanças e Transparência",
    "C": "Bloco C — Atuação Finalística e Tutela Coletiva",
}
BLOCO_SHORT = {"A": "Bloco A · Constitucional e Orgânico", "B": "Bloco B · Administração e Pessoal", "C": "Bloco C · Atuação Finalística"}
ESFERA_LABEL = {"federal": "Federal", "estadual": "Estadual (RJ)"}


def _render(fm: dict[str, Any], body: str) -> str:
    y = yaml.safe_dump(fm, allow_unicode=True, sort_keys=False, default_flow_style=False, width=1000).strip()
    return f"---\n{y}\n---\n\n{body.strip()}\n"


def _cell(value: Any) -> str:
    """Escapa texto para célula de tabela Markdown (dentro ou fora do rótulo de link)."""
    return re.sub(r"([|\[\]])", r"\\\1", str(value or ""))


def _strip_source_header(body: str) -> str:
    """Remove o H1 e a linha '> **Texto oficial:** ...' gerados por 2_build_md (viram o cabeçalho Proposta A)."""
    body = re.sub(r"^\s*#\s+.+\n+", "", body, count=1)
    body = re.sub(r"^>\s*\*\*Texto oficial:\*\*.*\n+", "", body, count=1)
    return body.lstrip("\n")


def load_referencia_docs() -> list[dict[str, Any]]:
    ref_dir = collection_dir("referencia")
    docs: list[dict[str, Any]] = []
    if not ref_dir.exists():
        return docs
    for path in sorted(ref_dir.glob("*.md")):
        if path.name.lower() == "index.md":
            continue
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        docs.append({"slug": path.stem, "fm": fm, "body": body})
    order = {"A": 0, "B": 1, "C": 2}
    docs.sort(key=lambda d: (order.get(str(d["fm"].get("bloco")), 9), d["slug"]))
    return docs


def build_referencia_pages(content_dir: Path) -> int:
    """Gera as páginas dos diplomas e o índice por bloco. Retorna o número de diplomas publicados."""
    out_dir = content_dir / "referencia-base"
    out_dir.mkdir(parents=True, exist_ok=True)
    docs = load_referencia_docs()
    for d in docs:
        fm = d["fm"]
        titulo = str(fm.get("titulo") or d["slug"])
        apelido = str(fm.get("apelido") or "")
        ementa = str(fm.get("ementa") or "")
        esfera = str(fm.get("esfera") or "")
        bloco = str(fm.get("bloco") or "")
        fonte_url = str(fm.get("fonte_url") or "")
        orgao = "Planalto" if str(fm.get("fonte_orgao")) == "Planalto" else "ALERJ"
        display_title = f"{titulo} ({apelido})" if apelido and apelido not in titulo else titulo
        sep = '<span class="mgp-norma-meta-sep" aria-hidden="true">|</span>'
        meta_parts = [
            f"<span><strong>Esfera:</strong> {html.escape(ESFERA_LABEL.get(esfera, esfera))}</span>",
            f"<span><strong>Texto:</strong> compilado (atualizado na fonte)</span>",
        ]
        if fonte_url:
            meta_parts.append(
                f'<a href="{html.escape(fonte_url, quote=True)}" class="external" target="_blank" rel="noopener noreferrer">'
                f"Texto oficial no {orgao}</a>"
            )
        header = "\n".join(
            [
                '<div class="mgp-norma-header is-status-vigente is-referencia">',
                '  <div class="mgp-norma-header-top">',
                '    <span class="mgp-ref-badges">',
                '      <a href="./index.md" class="internal mgp-norma-acervo-badge" title="Ver toda a Legislação Estruturante">Legislação Estruturante</a>',
                f'      <span class="mgp-ref-bloco-badge">{html.escape(BLOCO_SHORT.get(bloco, bloco))}</span>',
                "    </span>",
                '    <span class="res-status-badge res-status-vigente">Vigente</span>',
                "  </div>",
                f'  <h1 class="mgp-norma-title">{html.escape(display_title)}</h1>',
                (f'  <p class="mgp-norma-ementa">{html.escape(ementa)}</p>' if ementa and ementa != titulo else ""),
                '  <div class="mgp-norma-meta">',
                f'    <div class="mgp-norma-meta-row">{sep.join(meta_parts)}</div>',
                "  </div>",
                "</div>",
            ]
        )
        header = "\n".join(line for line in header.split("\n") if line.strip())
        aviso = (
            "> [!info] Texto de referência\n"
            f"> Reprodução do texto compilado publicado {'pelo Planalto' if orgao == 'Planalto' else 'pela ALERJ'} para consulta rápida e links por artigo. "
            "Trechos tachados indicam redação revogada ou alterada (use o Modo Leitura Limpa para ocultá-los). "
            "Em caso de divergência, prevalece o texto oficial."
        )
        body = _strip_source_header(d["body"])
        quartz_fm = {
            "title": f"{apelido} — {titulo}" if apelido and apelido not in titulo else titulo,
            "description": (ementa or titulo)[:240],
            "tags": ["acervo/referencia", f"esfera/{esfera}"] if esfera else ["acervo/referencia"],
        }
        (out_dir / f"{d['slug']}.md").write_text(
            _render(quartz_fm, "\n\n".join([header, aviso, body])), encoding="utf-8", newline="\n"
        )

    # Índice por bloco
    lines = [
        "Diplomas legais mais citados pelas resoluções do MPRJ e do CNMP, com o **texto compilado oficial** "
        "(Planalto e ALERJ), âncoras por artigo e a lista de resoluções que citam cada norma.",
        "",
        f"**{len(docs)} diplomas** nesta etapa. A Constituição do Estado do Rio de Janeiro entrará no próximo lote.",
    ]
    for bloco in ("A", "B", "C"):
        bdocs = [d for d in docs if str(d["fm"].get("bloco")) == bloco]
        if not bdocs:
            continue
        lines += ["", f"## {BLOCO_LABELS[bloco]}", "", "| Diploma | Conhecido como | Esfera | Fonte oficial |", "|---|---|---|---|"]
        for d in bdocs:
            fm = d["fm"]
            orgao = "Planalto" if str(fm.get("fonte_orgao")) == "Planalto" else "ALERJ"
            lines.append(
                f"| [{_cell(fm.get('titulo'))}](./{d['slug']}.md) | {_cell(fm.get('apelido'))} | "
                f"{ESFERA_LABEL.get(str(fm.get('esfera')), '')} | [{orgao}]({fm.get('fonte_url')}) |"
            )
    (out_dir / "index.md").write_text(
        _render(
            {
                "title": "Legislação Estruturante (Referência-Base)",
                "description": "Texto compilado das leis mais citadas nas resoluções do MPRJ e do CNMP (CF/88, LOMPRJ, LONMP, LGPD etc.).",
            },
            "\n".join(lines),
        ),
        encoding="utf-8",
        newline="\n",
    )
    return len(docs)
