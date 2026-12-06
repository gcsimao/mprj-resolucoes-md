"""Gera o conteúdo da wiki Quartz 4 em site/content/ a partir de resolucoes/ e graph/relacoes.json.

Não altera nenhum arquivo versionado em resolucoes/ nem duplica .md no Git (site/content/ é gitignored).
"""

from __future__ import annotations

import re
import shutil
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import yaml

from common import (
    RELACOES_PATH,
    RESOLUCOES_DIR,
    ROOT_DIR,
    format_numero_br,
    load_json,
    parse_frontmatter,
    sort_key_numero,
)

WIKI_CONTENT_DIR = ROOT_DIR / "site" / "content"

STATUS_LABELS = {
    "vigente": "Vigente",
    "alterada": "Vigente (alterada)",
    "revogada": "Revogada / Eficácia exaurida",
    "parcial": "Revogada parcialmente",
    "inexistente": "Ato inexistente",
}


def slugify_tag(text: str) -> str:
    """Converte rótulo em tag válida para Quartz (minúsculas, ASCII, hífens)."""
    norm = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    norm = re.sub(r"[^a-zA-Z0-9]+", "-", norm.lower()).strip("-")
    return norm


def escape_cell(val: str) -> str:
    return re.sub(r"\s+", " ", (val or "")).strip().replace("|", "\\|")


def render_md_with_frontmatter(fm: dict[str, Any], body: str) -> str:
    yaml_str = yaml.safe_dump(
        fm,
        allow_unicode=True,
        sort_keys=False,
        default_flow_style=False,
        width=1000,
    ).strip()
    return f"---\n{yaml_str}\n---\n\n{body.strip()}\n"


def build_wiki_content() -> int:
    md_files = sorted(RESOLUCOES_DIR.glob("*.md"))
    if not md_files:
        print("Nenhum arquivo .md encontrado em resolucoes/.", flush=True)
        return 1

    relacoes = load_json(RELACOES_PATH, {})

    # Limpa site/content/ antes de gerar
    if WIKI_CONTENT_DIR.exists():
        shutil.rmtree(WIKI_CONTENT_DIR)
    WIKI_CONTENT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Carrega todas as resoluções e mapeia slug -> ano e numero -> (slug, ano)
    docs: list[dict[str, Any]] = []
    slug_to_year: dict[str, str] = {}
    num_to_ref: dict[str, tuple[str, str]] = {}

    for path in md_files:
        slug = path.stem
        fm, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        ano = str(fm.get("ano") or "sem-ano")
        num = str(fm.get("numero") or "")
        docs.append({"slug": slug, "ano": ano, "numero": num, "fm": fm, "body": body})
        slug_to_year[slug] = ano
        if num and num not in num_to_ref:
            num_to_ref[num] = (slug, ano)

    docs.sort(key=lambda d: sort_key_numero(d["numero"]), reverse=True)

    by_year: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_area: dict[str, list[dict[str, Any]]] = defaultdict(list)
    status_counter: Counter[str] = Counter()

    # 2. Gera cada página de resolução em site/content/anos/<ano>/<slug>.md
    link_re = re.compile(r"\(\./(res-[^)]+)\.md\)")

    for doc in docs:
        slug = doc["slug"]
        ano = doc["ano"]
        num = doc["numero"]
        fm = doc["fm"]
        body = doc["body"]

        status = str(fm.get("status") or "vigente")
        status_counter[status] += 1
        area = str(fm.get("area") or "Sem classificação")
        tema = str(fm.get("tema") or "")
        assunto = str(fm.get("assunto") or "")
        ementa = str(fm.get("ementa") or "")
        data_pub = str(fm.get("data_publicacao") or "")
        fonte_url = str(fm.get("fonte_url") or "")

        by_year[ano].append(doc)
        by_area[area].append(doc)

        # Monta tags ricas para navegação no Quartz
        tags = [f"status/{slugify_tag(status)}"]
        if ano.isdigit():
            tags.append(f"ano/{ano}")
        area_slug = slugify_tag(area)
        if area_slug:
            tags.append(f"area/{area_slug}")
        tema_slug = slugify_tag(tema)
        if tema_slug:
            tags.append(f"tema/{tema_slug}")

        title = f"Resolução GPGJ nº {format_numero_br(num)}/{ano}" if num and ano.isdigit() else f"Resolução GPGJ nº {format_numero_br(num) or slug}"

        quartz_fm: dict[str, Any] = {
            "title": title,
            "description": ementa[:240] if ementa else title,
            "date": data_pub or f"{ano}-01-01" if ano.isdigit() else "",
            "tags": tags,
            "aliases": [slug, f"{num}/{ano}"] if num and ano.isdigit() else [slug],
        }
        if not quartz_fm["date"]:
            del quartz_fm["date"]

        # Remove o H1 inicial (Quartz já renderiza o título via ArticleTitle)
        clean_body = re.sub(r"^#\s+.+\n+", "", body.lstrip("\n"), count=1)

        # Reescreve links relativos ./res-XXXX.md -> ../<ano_destino>/res-XXXX.md
        def _rewrite_link(m: re.Match[str]) -> str:
            target_slug = m.group(1)
            target_year = slug_to_year.get(target_slug, ano)
            return f"(../{target_year}/{target_slug}.md)"

        clean_body = link_re.sub(_rewrite_link, clean_body)

        # Bloco de metadados e relações de saída (altera / revoga) para enriquecer Graph View & Backlinks
        meta_lines = [
            f"- **Status:** {STATUS_LABELS.get(status, status)}",
            f"- **Publicação:** {data_pub or '-'}",
            f"- **Classificação:** {' / '.join(x for x in (area, tema, assunto) if x) or '-'}",
        ]
        if fonte_url:
            tipo_texto = "Texto Consolidado (PDF)" if fm.get("texto_compilado") else "Documento Oficial (PDF)"
            meta_lines.append(f"- **Fonte oficial:** [{tipo_texto}]({fonte_url})")

        altera_list = fm.get("altera") or []
        if altera_list:
            links = []
            for n in altera_list:
                ref = num_to_ref.get(str(n))
                label = f"Resolução nº {format_numero_br(str(n))}"
                links.append(f"[{label}](../{ref[1]}/{ref[0]}.md)" if ref else label)
            meta_lines.append(f"- **Altera:** {', '.join(links)}")

        revoga_list = fm.get("revoga") or []
        if revoga_list:
            links = []
            for n in revoga_list:
                ref = num_to_ref.get(str(n))
                label = f"Resolução nº {format_numero_br(str(n))}"
                links.append(f"[{label}](../{ref[1]}/{ref[0]}.md)" if ref else label)
            meta_lines.append(f"- **Revoga:** {', '.join(links)}")

        header_box = "\n".join(meta_lines)
        page_body = f"{header_box}\n\n---\n\n{clean_body}"

        out_path = WIKI_CONTENT_DIR / "anos" / ano / f"{slug}.md"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(render_md_with_frontmatter(quartz_fm, page_body), encoding="utf-8", newline="\n")

    # 3. Gera índices por ano: site/content/anos/<ano>/index.md e site/content/anos/index.md
    sorted_years = sorted(by_year.keys(), key=lambda y: (0, -int(y)) if y.isdigit() else (1, y))
    anos_overview_lines = [
        "Navegue pelas resoluções da Procuradoria-Geral de Justiça agrupadas por ano de edição.",
        "",
        "| Ano | Total | Vigentes | Alteradas | Revogadas |",
        "|---|---:|---:|---:|---:|",
    ]
    for ano in sorted_years:
        year_docs = by_year[ano]
        c = Counter(str(d["fm"].get("status") or "vigente") for d in year_docs)
        anos_overview_lines.append(
            f"| [{ano}](./{ano}/index.md) | {len(year_docs)} | {c['vigente']} | {c['alterada']} | {c['revogada']} |"
        )

        year_lines = [
            f"Total de resoluções em **{ano}**: **{len(year_docs)}** "
            f"({c['vigente']} vigentes, {c['alterada']} alteradas, {c['revogada']} revogadas).",
            "",
            "| Nº | Publicação | Status | Tema / Assunto | Ementa |",
            "|---|---|---|---|---|",
        ]
        for d in year_docs:
            fm = d["fm"]
            num_lbl = format_numero_br(d["numero"]) or d["slug"]
            tema_assunto = " / ".join(x for x in (str(fm.get("tema") or ""), str(fm.get("assunto") or "")) if x) or "-"
            year_lines.append(
                f"| [Res. nº {num_lbl}](./{d['slug']}.md) | {escape_cell(str(fm.get('data_publicacao') or ''))} | "
                f"{escape_cell(str(fm.get('status') or ''))} | {escape_cell(tema_assunto)} | {escape_cell(str(fm.get('ementa') or ''))} |"
            )

        (WIKI_CONTENT_DIR / "anos" / ano / "index.md").write_text(
            render_md_with_frontmatter(
                {"title": f"Resoluções de {ano}", "description": f"Resoluções GPGJ do MPRJ editadas em {ano}."},
                "\n".join(year_lines),
            ),
            encoding="utf-8",
            newline="\n",
        )

    (WIKI_CONTENT_DIR / "anos" / "index.md").write_text(
        render_md_with_frontmatter(
            {"title": "Resoluções por Ano", "description": "Índice cronológico anual das Resoluções GPGJ do MPRJ."},
            "\n".join(anos_overview_lines),
        ),
        encoding="utf-8",
        newline="\n",
    )

    # 4. Gera páginas por Área Temática: site/content/areas/<slug>.md e site/content/areas/index.md
    areas_dir = WIKI_CONTENT_DIR / "areas"
    areas_dir.mkdir(parents=True, exist_ok=True)
    areas_overview_lines = [
        "Consulte o acervo organizado pela taxonomia oficial do portal do MPRJ (**Área → Tema**).",
        "",
        "| Área | Total | Vigentes | Alteradas | Revogadas |",
        "|---|---:|---:|---:|---:|",
    ]

    for area_name in sorted(by_area.keys()):
        area_docs = by_area[area_name]
        area_slug = slugify_tag(area_name) or "sem-classificacao"
        c = Counter(str(d["fm"].get("status") or "vigente") for d in area_docs)
        areas_overview_lines.append(
            f"| [{area_name}](./{area_slug}.md) | {len(area_docs)} | {c['vigente']} | {c['alterada']} | {c['revogada']} |"
        )

        by_tema: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for d in area_docs:
            by_tema[str(d["fm"].get("tema") or "Geral")].append(d)

        area_lines = [
            f"Total nesta área: **{len(area_docs)}** resoluções "
            f"({c['vigente']} vigentes, {c['alterada']} alteradas, {c['revogada']} revogadas).",
            "",
        ]
        for tema_name in sorted(by_tema.keys()):
            t_docs = by_tema[tema_name]
            area_lines.append(f"## {tema_name} ({len(t_docs)})")
            area_lines.append("")
            area_lines.append("| Nº | Data | Status | Ementa |")
            area_lines.append("|---|---|---|---|")
            for d in t_docs:
                fm = d["fm"]
                num_lbl = f"{format_numero_br(d['numero'])}/{d['ano']}" if d["ano"].isdigit() else format_numero_br(d["numero"])
                area_lines.append(
                    f"| [Res. nº {num_lbl}](../anos/{d['ano']}/{d['slug']}.md) | "
                    f"{escape_cell(str(fm.get('data_publicacao') or ''))} | "
                    f"{escape_cell(str(fm.get('status') or ''))} | {escape_cell(str(fm.get('ementa') or ''))} |"
                )
            area_lines.append("")

        (areas_dir / f"{area_slug}.md").write_text(
            render_md_with_frontmatter(
                {"title": area_name, "description": f"Resoluções GPGJ do MPRJ na área {area_name}."},
                "\n".join(area_lines),
            ),
            encoding="utf-8",
            newline="\n",
        )

    (areas_dir / "index.md").write_text(
        render_md_with_frontmatter(
            {"title": "Resoluções por Área Temática", "description": "Navegação temática das Resoluções GPGJ do MPRJ."},
            "\n".join(areas_overview_lines),
        ),
        encoding="utf-8",
        newline="\n",
    )

    # 5. Gera Índice Completo: site/content/indice.md
    indice_lines = [
        f"Tabela completa das **{len(docs)}** resoluções GPGJ do MPRJ ordenadas da mais recente para a mais antiga.",
        "",
        "| Nº | Data | Status | Área | Tema | Ementa |",
        "|---|---|---|---|---|---|",
    ]
    for d in docs:
        fm = d["fm"]
        num_lbl = f"{format_numero_br(d['numero'])}/{d['ano']}" if d["ano"].isdigit() else format_numero_br(d["numero"])
        indice_lines.append(
            f"| [Res. nº {num_lbl}](./anos/{d['ano']}/{d['slug']}.md) | "
            f"{escape_cell(str(fm.get('data_publicacao') or ''))} | "
            f"{escape_cell(str(fm.get('status') or ''))} | "
            f"{escape_cell(str(fm.get('area') or '-'))} | "
            f"{escape_cell(str(fm.get('tema') or '-'))} | "
            f"{escape_cell(str(fm.get('ementa') or ''))} |"
        )
    (WIKI_CONTENT_DIR / "indice.md").write_text(
        render_md_with_frontmatter(
            {"title": "Índice Completo de Resoluções", "description": "Tabela única com todas as Resoluções GPGJ do MPRJ."},
            "\n".join(indice_lines),
        ),
        encoding="utf-8",
        newline="\n",
    )

    # 6. Gera Página Inicial: site/content/index.md
    total_alt = relacoes.get("total_relacoes_altera", 0)
    total_rev = relacoes.get("total_relacoes_revoga", 0)
    recent_rows = []
    for d in docs[:15]:
        fm = d["fm"]
        num_lbl = f"{format_numero_br(d['numero'])}/{d['ano']}" if d["ano"].isdigit() else format_numero_br(d["numero"])
        recent_rows.append(
            f"| [Res. nº {num_lbl}](./anos/{d['ano']}/{d['slug']}.md) | "
            f"{escape_cell(str(fm.get('data_publicacao') or ''))} | "
            f"{escape_cell(str(fm.get('status') or ''))} | "
            f"{escape_cell(str(fm.get('ementa') or ''))} |"
        )

    area_links = [
        f"- [{area_name}](./areas/{slugify_tag(area_name) or 'sem-classificacao'}.md) ({len(by_area[area_name])} resoluções)"
        for area_name in sorted(by_area.keys())
    ]

    year_quick = " · ".join(f"[{y}](./anos/{y}/index.md)" for y in sorted_years[:12])

    home_body = "\n".join(
        [
            "# Resoluções GPGJ do MPRJ",
            "",
            "> **Aviso legal:** Esta wiki é um **projeto independente** de organização de dados públicos em formato aberto, **sem vínculo oficial com o Ministério Público do Estado do Rio de Janeiro (MPRJ)**, desenvolvido por **Gustavo C. Simão**. O texto com validade jurídica é sempre o publicado no [portal institucional do MPRJ](https://www.mprj.mp.br/servicos/consulta-juridica/resolucoes/consulta-de-resolucoes) e no DOe-MPRJ.",
            "",
            "## Panorama do Acervo",
            "",
            f"- **Total de resoluções:** **{len(docs)}** (1975–2026)",
            f"- **Situação:** **{status_counter['vigente']}** vigentes · **{status_counter['alterada']}** vigentes com alterações · **{status_counter['revogada']}** revogadas / eficácia exaurida",
            f"- **Grafo normativo:** **{total_alt}** alterações e **{total_rev}** revogações mapeadas bidirecionalmente",
            "- **Busca instantânea:** use a barra de pesquisa na lateral esquerda (`Ctrl+K`) para pesquisar no texto integral de todas as resoluções.",
            "",
            "## Navegação Rápida",
            "",
            "- [Índice Completo (todas as resoluções)](./indice.md)",
            "- [Navegar por Área Temática](./areas/index.md)",
            "- [Navegar por Ano (1975–2026)](./anos/index.md)",
            "",
            f"**Anos recentes:** {year_quick} · [ver todos](./anos/index.md)",
            "",
            "## Áreas Temáticas",
            "",
            *area_links,
            "",
            "## 15 Resoluções Mais Recentes",
            "",
            "| Nº | Publicação | Status | Ementa |",
            "|---|---|---|---|",
            *recent_rows,
        ]
    )

    (WIKI_CONTENT_DIR / "index.md").write_text(
        render_md_with_frontmatter(
            {
                "title": "Resoluções GPGJ do MPRJ",
                "description": "Acervo público, pesquisável e autoatualizável das Resoluções GPGJ do MPRJ em Markdown.",
            },
            home_body,
        ),
        encoding="utf-8",
        newline="\n",
    )

    print(
        f"Wiki content gerado em site/content/: {len(docs)} resoluções, "
        f"{len(sorted_years)} anos, {len(by_area)} áreas.",
        flush=True,
    )
    return 0


def main() -> int:
    return build_wiki_content()


if __name__ == "__main__":
    sys.exit(main())
