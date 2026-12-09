#!/usr/bin/env python3
"""Árvore temática única da wiki (MPRJ: GPGJ + Conjuntas) em 2 níveis: Área → Tema.

Gera em `site/content/areas/`:
- `index.md`                 → "Resoluções por Área e Tema" (tabela de áreas + tabela de todos os temas);
- `<area-slug>/index.md`     → resumo da área, com uma seção por tema (pasta da área no Explorer);
- `<area-slug>/<tema>.md`    → página do tema dentro da área, agrupada por assunto (seções `##`).

Regra de contagem: agrupamento **estrito por (area, tema)**, respeitando a área oficial do cadastro.
Um tema cujos atos estão em mais de uma área aparece em cada área só com os atos daquela área e
recebe um aviso com link direto para o mesmo tema na outra área. Assim, o número da seção do tema
na página da área é sempre igual ao total da página dedicada do tema.

Links antigos (`temas/<tema>`, `areas/<area>` e `temas/index`) continuam funcionando por meio de
`aliases` no frontmatter, transformados em páginas de redirecionamento pelo plugin AliasRedirects.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

SEM_CLASSIFICACAO = "Sem classificação"
GERAL = "Geral"
AREAS_DIR = "areas"

# Grafias variantes do mesmo tema no cadastro oficial → nome único na wiki (os .md canônicos não mudam).
# Chave e valor comparados após normalizar espaços; acrescente aqui novas variantes quando surgirem.
TEMA_ALIASES: dict[str, str] = {
    "Planejamento, Governança, Eficiência e Modernização Institucionais": "Planejamento, Governança e Modernização Institucionais",
}


def canonical_temas(temas: list[str]) -> list[str]:
    """Troca variantes pelo nome único, sem repetir o tema quando as duas grafias vierem no mesmo ato."""
    out: list[str] = []
    for tema in temas:
        name = TEMA_ALIASES.get(tema, tema)
        if name not in out:
            out.append(name)
    return out


@dataclass(frozen=True)
class AreaPageHelpers:
    """Funções de formatação reaproveitadas de `4_build_wiki.py` (evita duplicar regras de exibição)."""

    slugify: Callable[[str], str]
    rel_link: Callable[[str, str], str]
    render: Callable[[dict[str, Any], str], str]
    row_label: Callable[[dict[str, Any]], str]
    status_pill: Callable[[str], str]
    escape_cell: Callable[[str], str]
    split_multi: Callable[[str], list[str]]
    format_date: Callable[[str], str]  # ISO AAAA-MM-DD -> DD/MM/AAAA (só exibição; a ordem vem da ISO)


@dataclass
class AreaTemaTree:
    """Agrupamento estrito (area, tema) dos atos do MPRJ."""

    slugify: Callable[[str], str]
    by_area: dict[str, list[dict[str, Any]]] = field(default_factory=lambda: defaultdict(list))
    by_area_tema: dict[str, dict[str, list[dict[str, Any]]]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(list))
    )
    tema_areas: dict[str, Counter[str]] = field(default_factory=lambda: defaultdict(Counter))
    _slug_names: dict[str, str] = field(default_factory=dict)

    def _check_slug(self, kind: str, name: str, slug: str) -> None:
        """Barra dois nomes diferentes que virariam o mesmo arquivo (evita sobrescrita silenciosa)."""
        key = f"{kind}:{slug}"
        prev = self._slug_names.setdefault(key, name)
        if prev != name:
            raise ValueError(f"Colisão de slug '{slug}' entre {kind}s '{prev}' e '{name}' na árvore Área → Tema.")

    def add(self, doc: dict[str, Any], area: str, temas: list[str]) -> None:
        area = area or SEM_CLASSIFICACAO
        self._check_slug("área", area, self.area_slug(area))
        self.by_area[area].append(doc)
        for tema in temas or [GERAL]:
            self._check_slug("tema", tema, self.tema_slug(tema))
            self.by_area_tema[area][tema].append(doc)
            self.tema_areas[tema][area] += 1

    # --- slugs e caminhos -------------------------------------------------
    def area_slug(self, area: str) -> str:
        return self.slugify(area) or "sem-classificacao"

    def tema_slug(self, tema: str) -> str:
        return self.slugify(tema) or "geral"

    def area_index_rel(self, area: str) -> str:
        return f"{AREAS_DIR}/{self.area_slug(area)}/index.md"

    def tema_rel(self, area: str, tema: str) -> str:
        return f"{AREAS_DIR}/{self.area_slug(area)}/{self.tema_slug(tema)}.md"

    # --- ordenação e consultas -------------------------------------------
    def sorted_areas(self) -> list[str]:
        return sorted(self.by_area.keys(), key=lambda a: (a == SEM_CLASSIFICACAO, self.area_slug(a)))

    def sorted_temas(self, area: str) -> list[str]:
        return sorted(self.by_area_tema[area].keys(), key=lambda t: (t == GERAL, self.tema_slug(t)))

    def main_area(self, tema: str) -> str:
        counts = self.tema_areas.get(tema) or Counter()
        if not counts:
            return ""
        return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0] == SEM_CLASSIFICACAO, self.area_slug(kv[0])))[0][0]

    def official_temas(self) -> list[str]:
        """Temas oficiais (exclui o agrupador 'Geral' de atos sem tema)."""
        return sorted((t for t in self.tema_areas if t != GERAL), key=self.tema_slug)


def _status_counts(docs: list[dict[str, Any]]) -> Counter[str]:
    return Counter(str(d["fm"].get("status") or "vigente") for d in docs)


def _totals_phrase(n: int, c: Counter[str]) -> str:
    exaur = f", {c['exaurida']} eficácia exaurida" if c["exaurida"] else ""
    return f"**{n}** atos ({c['vigente']} vigentes, {c['alterada']} alteradas{exaur}, {c['revogada']} revogadas)."


def _write(path: Path, fm: dict[str, Any], body: str, h: AreaPageHelpers) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(h.render(fm, body), encoding="utf-8", newline="\n")


def _tema_display(tema: str) -> str:
    return "Geral (sem tema definido)" if tema == GERAL else tema


def _build_tema_page(tree: AreaTemaTree, area: str, tema: str, h: AreaPageHelpers, content_dir: Path) -> None:
    area_dir = f"{AREAS_DIR}/{tree.area_slug(area)}"
    t_docs = tree.by_area_tema[area][tema]
    c = _status_counts(t_docs)
    lines = [
        f"- **Área:** [{area}](./index.md)",
        f"- **Total neste tema (nesta área):** {_totals_phrase(len(t_docs), c)}",
        "",
    ]

    others = [(a, n) for a, n in sorted(tree.tema_areas[tema].items(), key=lambda kv: tree.area_slug(kv[0])) if a != area]
    if others:
        lines.append("> [!note] Mesmo tema em outra área")
        for o_area, n in others:
            plural = "ato" if n == 1 else "atos"
            lines.append(
                f"> Este tema também tem **{n}** {plural} em "
                f"[{o_area} › {_tema_display(tema)}](../{tree.area_slug(o_area)}/{tree.tema_slug(tema)}.md), "
                "conforme a classificação oficial de cada ato."
            )
            lines.append(">")
        lines.pop()
        lines.append("")

    by_assunto: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for d in t_docs:
        for s_name in h.split_multi(str(d["fm"].get("assunto") or "")) or [GERAL]:
            by_assunto[s_name].append(d)
    sorted_assuntos = sorted(
        by_assunto.keys(),
        key=lambda x: (1 if x == GERAL else 0, -len(by_assunto[x]), h.slugify(x)),
    )
    if len(sorted_assuntos) > 1 or (sorted_assuntos and sorted_assuntos[0] != GERAL):
        quick = " · ".join(
            f"[{s_name}](#assunto-{h.slugify(s_name)}) ({len(by_assunto[s_name])})" for s_name in sorted_assuntos
        )
        lines += [f"**Assuntos neste tema:** {quick}", ""]

    for s_name in sorted_assuntos:
        s_docs = by_assunto[s_name]
        lines += [
            f'<a id="assunto-{h.slugify(s_name)}"></a>',
            "",
            f"## {s_name} ({len(s_docs)})",
            "",
            "| Ato | Data | Status | Ementa |",
            "|---|---|---|---|",
        ]
        for d in s_docs:
            fm = d["fm"]
            lines.append(
                f"| [{h.row_label(d)}]({h.rel_link(area_dir, d['wiki_rel'])}) | "
                f"{h.escape_cell(h.format_date(str(fm.get('data_publicacao') or '')))} | "
                f"{h.status_pill(str(fm.get('status') or 'vigente'))} | "
                f"{h.escape_cell(str(fm.get('ementa') or ''))} |"
            )
        lines.append("")

    page_fm: dict[str, Any] = {
        "title": _tema_display(tema),
        "description": f"Atos normativos do MPRJ no tema {_tema_display(tema)} (área {area}), agrupados por assunto.",
    }
    if tema != GERAL and tree.main_area(tema) == area:
        # URL antiga do tema + URLs antigas das grafias variantes unificadas neste tema
        variants = [v for v, canon in TEMA_ALIASES.items() if canon == tema]
        page_fm["aliases"] = [f"temas/{tree.tema_slug(name)}" for name in [tema, *variants]]
    _write(content_dir / tree.tema_rel(area, tema), page_fm, "\n".join(lines), h)


def _build_area_index(tree: AreaTemaTree, area: str, h: AreaPageHelpers, content_dir: Path) -> None:
    area_dir = f"{AREAS_DIR}/{tree.area_slug(area)}"
    area_docs = tree.by_area[area]
    c = _status_counts(area_docs)
    temas = tree.sorted_temas(area)
    lines = [f"Total nesta área: {_totals_phrase(len(area_docs), c)}", ""]

    soma = sum(len(tree.by_area_tema[area][t]) for t in temas)
    if soma > len(area_docs):
        lines += [
            f"*A soma dos temas ({soma}) passa do total da área porque "
            f"{soma - len(area_docs)} ato(s) têm mais de um tema e aparecem em cada um deles.*",
            "",
        ]
    # Atalhos do topo pulam para a seção/tabela do tema nesta mesma página (âncora #tema-<slug>);
    # a página dedicada continua acessível pelo link "→ Abrir página dedicada" de cada seção e pelo menu.
    quick = " · ".join(
        f"[{_tema_display(t)}](#tema-{tree.tema_slug(t)}) ({len(tree.by_area_tema[area][t])})" for t in temas
    )
    lines += [f"**Temas nesta área:** {quick}", ""]

    for tema in temas:
        t_docs = tree.by_area_tema[area][tema]
        lines += [
            f'<a id="tema-{tree.tema_slug(tema)}"></a>',
            "",
            f"## {_tema_display(tema)} ({len(t_docs)})",
            "",
            f"→ [Abrir página dedicada do tema (agrupada por assunto)](./{tree.tema_slug(tema)}.md)",
            "",
            "| Ato | Data | Status | Assunto | Ementa |",
            "|---|---|---|---|---|",
        ]
        for d in t_docs:
            fm = d["fm"]
            lines.append(
                f"| [{h.row_label(d)}]({h.rel_link(area_dir, d['wiki_rel'])}) | "
                f"{h.escape_cell(h.format_date(str(fm.get('data_publicacao') or '')))} | "
                f"{h.status_pill(str(fm.get('status') or 'vigente'))} | "
                f"{h.escape_cell(str(fm.get('assunto') or '-'))} | "
                f"{h.escape_cell(str(fm.get('ementa') or ''))} |"
            )
        lines.append("")

    _write(
        content_dir / tree.area_index_rel(area),
        {
            "title": area,
            "description": f"Atos normativos do MPRJ na área {area}, organizados por tema.",
            "aliases": [f"{AREAS_DIR}/{tree.area_slug(area)}"],
        },
        "\n".join(lines),
        h,
    )


def _build_root_index(tree: AreaTemaTree, h: AreaPageHelpers, content_dir: Path) -> None:
    lines = [
        "Consulte o acervo do MPRJ (Resoluções GPGJ e Resoluções Conjuntas) organizado pela taxonomia oficial "
        "(**Área → Tema**). Cada tema tem uma página própria dentro da sua área, detalhada por **Assunto**.",
        "",
        "| Área | Temas | Total | Vigentes | Alteradas | Exauridas | Revogadas |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for area in tree.sorted_areas():
        docs = tree.by_area[area]
        c = _status_counts(docs)
        n_temas = sum(1 for t in tree.by_area_tema[area] if t != GERAL)
        lines.append(
            f"| [{area}](./{tree.area_slug(area)}/index.md) | {n_temas} | {len(docs)} | "
            f"{c['vigente']} | {c['alterada']} | {c['exaurida']} | {c['revogada']} |"
        )

    lines += [
        "",
        '<a id="temas"></a>',
        "",
        f"## Temas ({len(tree.official_temas())})",
        "",
        "Temas presentes em mais de uma área aparecem uma vez por área, cada um com os atos daquela área.",
        "",
        "| Tema | Área | Total | Vigentes | Alteradas | Exauridas | Revogadas |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    pairs = [(a, t) for a in tree.sorted_areas() for t in tree.by_area_tema[a]]
    pairs.sort(key=lambda p: (p[1] == GERAL, tree.tema_slug(p[1]), p[0] == SEM_CLASSIFICACAO, tree.area_slug(p[0])))
    for area, tema in pairs:
        docs = tree.by_area_tema[area][tema]
        c = _status_counts(docs)
        lines.append(
            f"| [{_tema_display(tema)}](./{tree.area_slug(area)}/{tree.tema_slug(tema)}.md) | "
            f"[{area}](./{tree.area_slug(area)}/index.md) | {len(docs)} | "
            f"{c['vigente']} | {c['alterada']} | {c['exaurida']} | {c['revogada']} |"
        )

    _write(
        content_dir / AREAS_DIR / "index.md",
        {
            "title": "Resoluções por Área e Tema",
            "description": "Navegação temática do acervo normativo do MPRJ: Área → Tema → Assunto.",
            "aliases": ["temas/index"],
        },
        "\n".join(lines),
        h,
    )


def build_area_tema_pages(tree: AreaTemaTree, h: AreaPageHelpers, content_dir: Path) -> int:
    """Gera índice raiz, pastas de área e páginas de tema. Retorna o número de páginas de tema."""
    n_tema_pages = 0
    for area in tree.sorted_areas():
        _build_area_index(tree, area, h, content_dir)
        for tema in tree.sorted_temas(area):
            _build_tema_page(tree, area, tema, h, content_dir)
            n_tema_pages += 1
    _build_root_index(tree, h, content_dir)
    return n_tema_pages
