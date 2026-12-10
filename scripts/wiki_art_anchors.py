"""Âncoras por artigo (#art-X) nas páginas de resoluções geradas em site/content/ (FEAT-026).

Funções puras usadas por 4_build_wiki.py. Nada aqui toca os .md canônicos da raiz:
- `inject_article_anchors` põe `<span id="art-N" class="mgp-ref-art-anchor"></span>` no início do
  parágrafo que abre cada artigo (mesmo padrão da Legislação Estruturante), sem criar headings;
- `link_article_fragments` anexa `#art-N` a links internos precedidos de "art. N da ...", somente
  quando o id existe na página alvo.
"""
from __future__ import annotations

import posixpath
import re
from bisect import bisect_right

ANCHOR_SPAN = '<span id="{id}" class="mgp-ref-art-anchor"></span>'

# Início de parágrafo: marcações de ênfase/tachado opcionais + "Art. 8º", "Art. 12-A", "Art. 1o", "Art.3º"
_ART_START_RE = re.compile(
    r"^(?P<marks>(?:~~|\*\*|__)*)\s*Art(?:igo)?\s*\.?\s*"
    r"(?P<num>\d{1,3}(?:\.\d{3})*)"
    r"(?:\s?[º°]|o(?![A-Za-zÀ-ÿ0-9]))?"
    r"(?:-(?P<suf>[A-Z])(?![A-Za-zÀ-ÿ0-9]))?"
    r"(?![A-Za-zÀ-ÿ0-9])"
)
_FENCE_RE = re.compile(r"^\s*(```|~~~)")


def _candidate(paragraph: str) -> tuple[int, str, bool] | None:
    """(número, sufixo, tachado) quando o parágrafo abre um artigo da própria norma; senão None.

    Itálico ou aspas no início indicam nota ("_Art. 4º alterado pela..._") ou artigo de outra
    norma transcrito entre aspas: não recebem âncora.
    """
    first = paragraph.lstrip()
    m = _ART_START_RE.match(first)
    if not m:
        return None
    num = int(m.group("num").replace(".", ""))
    if num < 1:
        return None
    return num, (m.group("suf") or "").lower(), "~~" in m.group("marks")


def _longest_ordered_chain(keys: list[tuple[int, str]]) -> list[int]:
    """Índices da maior subsequência não decrescente (os artigos da própria norma, em ordem).

    Artigo transcrito fora de ordem (ex.: o novo "Art. 30" citado entre o Art. 1º e o Art. 2º de
    uma resolução alteradora) fica fora da cadeia e não disputa o id.
    """
    tails: list[tuple[int, str]] = []
    tails_idx: list[int] = []
    prev = [-1] * len(keys)
    for i, key in enumerate(keys):
        pos = bisect_right(tails, key)
        if pos > 0:
            prev[i] = tails_idx[pos - 1]
        if pos == len(tails):
            tails.append(key)
            tails_idx.append(i)
        else:
            tails[pos] = key
            tails_idx[pos] = i
    out: list[int] = []
    i = tails_idx[-1] if tails_idx else -1
    while i != -1:
        out.append(i)
        i = prev[i]
    return out[::-1]


def inject_article_anchors(body: str) -> tuple[str, set[str]]:
    """Devolve o corpo com as âncoras e o conjunto de ids criados.

    Redação anterior tachada seguida da vigente: o id vai para a primeira ocorrência NÃO tachada;
    só fica na tachada quando o artigo foi revogado sem nova redação.
    """
    paragraphs = body.split("\n\n")
    found: list[tuple[int, tuple[int, str], bool]] = []  # (índice do parágrafo, chave, tachado)
    in_fence = False
    for idx, para in enumerate(paragraphs):
        fences = sum(1 for line in para.split("\n") if _FENCE_RE.match(line))
        if in_fence or fences:
            if fences % 2 == 1:
                in_fence = not in_fence
            continue
        cand = _candidate(para)
        if cand:
            found.append((idx, (cand[0], cand[1]), cand[2]))
    if not found:
        return body, set()

    chain = [found[i] for i in _longest_ordered_chain([f[1] for f in found])]
    chosen: dict[tuple[int, str], tuple[int, bool]] = {}
    for idx, key, struck in chain:
        current = chosen.get(key)
        if current is None or (current[1] and not struck):
            chosen[key] = (idx, struck)

    ids: set[str] = set()
    for (num, suf), (idx, _struck) in chosen.items():
        anchor_id = f"art-{num}" + (f"-{suf}" if suf else "")
        para = paragraphs[idx]
        lead = len(para) - len(para.lstrip())
        paragraphs[idx] = para[:lead] + ANCHOR_SPAN.format(id=anchor_id) + para[lead:]
        ids.add(anchor_id)
    return "\n\n".join(paragraphs), ids


# "art. 8º da [Resolução GPGJ nº 2.227/2018](../2018/res-2227.md)", com complementos curtos no meio
# ("art. 8º, § 1º, da ..."). Só singular: "arts. 8º e 9º" não aponta para um único artigo.
_QUALIFIER = (
    r"(?:\s*,\s*(?:caput|§\s*\d+\s*[º°o]?|par[áa]grafo\s+[úu]nico|inc(?:iso|\.)\s+[IVXLC]+|"
    r"al[íi]nea\s+[\"“”']?[a-z][\"“”']?|[IVXLC]+))*"
)
_ART_LINK_RE = re.compile(
    r"(?<![A-Za-zÀ-ÿ0-9])art(?:igo)?\s*\.?\s*"
    r"(?P<num>\d{1,3}(?:\.\d{3})*)(?:\s?[º°]|o(?![A-Za-zÀ-ÿ0-9]))?(?:-(?P<suf>[A-Z])(?![A-Za-zÀ-ÿ0-9]))?"
    + _QUALIFIER
    + r"\s*,?\s+d[ao]\s+"
    r"(?:(?:referid|citad|mencionad)[ao]\s+)?"
    r"(?:Resolu[çc][ãa]o(?:\s+Conjunta)?(?:\s+[A-Z]{2,}(?:/[A-Z]{2,})*)?\s+(?:n[º°o]?\.?\s*)?)?"
    r"\[(?P<label>[^\]\n]+)\]\((?P<href>[^)\s#]+\.md)\)",
    re.IGNORECASE,
)
_NORM_REL_RE = re.compile(r"^(?:resolucoes|conjuntas|cnmp)/\d{4}/[^/]+\.md$")


def link_article_fragments(
    page_body: str,
    from_dir: str,
    self_rel: str,
    anchors_by_rel: dict[str, set[str]],
) -> tuple[str, int]:
    """Anexa `#art-N` aos links internos para outra norma quando o texto cita o artigo e o id existe lá."""
    count = 0

    def _sub(m: re.Match[str]) -> str:
        nonlocal count
        href = m.group("href")
        if "://" in href:
            return m.group(0)
        target = posixpath.normpath(posixpath.join(from_dir, href))
        if target == self_rel or not _NORM_REL_RE.match(target):
            return m.group(0)
        anchor = f"art-{int(m.group('num').replace('.', ''))}" + (f"-{m.group('suf').lower()}" if m.group("suf") else "")
        if anchor not in anchors_by_rel.get(target, ()):
            return m.group(0)
        count += 1
        return m.group(0)[: m.end("href") - m.start()] + f"#{anchor})"

    return _ART_LINK_RE.sub(_sub, page_body), count


def _self_check() -> None:
    """Checagem rápida com texto sintético: `python scripts/wiki_art_anchors.py`."""
    body = "\n\n".join(
        [
            "## Resolve",
            "**Art. 1º** - O art. 30 passa a vigorar assim:",
            '"Art. 30 - texto citado entre aspas"',
            "**Art. 30** - transcrito sem aspas, fora de ordem",
            "~~**Art. 2º**~~ ~~- redação antiga~~",
            "**Art. 2º** - redação vigente",
            "_Art. 2º alterado pela Res. X._",
            "~~Art. 3º - revogado sem nova redação~~",
            "Art. 3º-A. acrescido",
            "**Art. 4º** - A notícia de fato",
            "Art. 1.234 - milhar",
            "Artigos diversos não contam",
        ]
    )
    out, ids = inject_article_anchors(body)
    assert ids == {"art-1", "art-2", "art-3", "art-3-a", "art-4", "art-1234"}, ids
    assert "</span>**Art. 2º** - redação vigente" in out and "</span>~~**Art. 2º**" not in out
    assert "</span>~~Art. 3º" in out and "</span>**Art. 30**" not in out and '</span>"Art' not in out
    assert "</span>_Art" not in out and out.count("mgp-ref-art-anchor") == len(ids)
    assert inject_article_anchors("sem artigos") == ("sem artigos", set())
    assert inject_article_anchors("") == ("", set())

    anchors = {"resolucoes/2018/res-2227.md": {"art-8"}}
    text = (
        "ver art. 8º, § 1º, da [Resolução GPGJ nº 2.227/2018](../2018/res-2227.md) e "
        "art. 9º da [Res](../2018/res-2227.md); arts. 8º da [R](../2018/res-2227.md); "
        "art. 8º da [fora](https://exemplo.invalid/a.md)"
    )
    linked, n = link_article_fragments(text, "resolucoes/2020", "resolucoes/2020/res-0001.md", anchors)
    assert n == 1 and linked.count("#art-8") == 1 and "(../2018/res-2227.md#art-8)" in linked
    same, n = link_article_fragments("art. 8º da [eu](./res-2227.md)", "resolucoes/2018", "resolucoes/2018/res-2227.md", anchors)
    assert n == 0 and "#art" not in same
    print("wiki_art_anchors: OK")


if __name__ == "__main__":
    _self_check()
