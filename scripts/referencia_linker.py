"""Auto-linker da Legislação Estruturante: liga citações das resoluções (gpgj, conjuntas, cnmp)
aos diplomas de `referencia-base/`, com âncora `#art-X` validada no arquivo alvo.

Usado por `scripts/4_build_wiki.py` em dois pontos:
1. Links externos existentes (Planalto/ALERJ) cujo destino é um dos diplomas do catálogo → link interno
   (o recorte de span-bleed continua a cargo de `trim_bleeding_link`).
2. Menções em texto plano ("art. 129, III, da Constituição Federal", "Lei nº 8.625/93", "LGPD"...).

Salvaguardas contra falso positivo:
- Número de lei exige ano (`/93`, `/1993`, `de 12 de fevereiro de 1993`) ou qualificador de esfera.
- Esfera precisa casar ("Federal" nunca liga diploma estadual e vice-versa).
- Diplomas estaduais (RJ) sem a palavra "Estadual" só são aceitos em `resolucoes/` e `conjuntas/`;
  em `cnmp/` exigem qualificador estadual/RJ (evita leis homônimas de outros estados).
- O artigo só é anexado quando vem imediatamente antes da citação, ligado apenas por complementos
  (caput, parágrafo único, §, inciso, alínea, numerais romanos), sem cruzar `;` ou fim de frase.
- A âncora só é usada se existir no `.md` alvo; caso contrário o link aponta para o topo do diploma.
"""

from __future__ import annotations

import base64
import posixpath
import re
from collections import Counter
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from referencia import fold_text, normalize_planalto_fragment

# PDF de lei hospedado no site do MPRJ (ex.: .../lei_estadual_5891_2011.pdf, .../lei_complementar_estadual_106_2003.pdf)
MPRJ_LAW_PDF_RE = re.compile(
    r"(?:^|/)(?P<tipo>lei_complementar|lei|decreto)(?:_(?P<esfera>estadual|federal))?_(?P<num>\d+)_(?P<ano>\d{4})\.pdf$"
)


def mprj_law_pdf_ident(url: str) -> tuple[str, int, str | None, int] | None:
    """(tipo_chave, número, esfera ou None, ano) de um PDF de lei no site do MPRJ; None se não for um."""
    parsed = urlparse((url or "").strip().lower())
    if "mprj.mp.br" not in parsed.netloc:
        return None
    m = MPRJ_LAW_PDF_RE.search(unquote(parsed.path))
    if not m:
        return None
    tipo = {"lei_complementar": "lc", "lei": "lei", "decreto": "dec"}[m.group("tipo")]
    return tipo, int(m.group("num")), m.group("esfera"), int(m.group("ano"))

ANCHOR_ID_RE = re.compile(r'<span id="((?:adct-)?art-\d+(?:-[a-z])?)" class="mgp-ref-art-anchor"></span>')
ALERJ_DOC_ID_RE = re.compile(r"([0-9a-f]{32})(?:\?|$|/)")

_NB = r"(?![a-z0-9])"
# Separador sem ambiguidade (evita backtracking exponencial: vírgula com espaços OU só espaços)
_SEP = r"(?:\s*,\s*|\s+)"
# Texto já "dobrado" (minúsculas, sem acento, mesmo comprimento)
CITATION_RE = re.compile(
    r"(?<![a-z0-9])(?P<tipo>lei\s+complementar|decreto[\s-]+lei|decreto|lei|l\.\s?c\.|lc)"
    r"(?P<q1>(?:\s+(?:federal|estadual|est\.|ordinaria|complementar))*)"
    r"\s*(?:n\s*[º°o.]*\s*|numero\s+)?"
    r"(?P<num>\d{1,3}(?:\.\d{3})+|\d{1,6})(?!\d)(?!\.\d)"
    r"(?P<date>\s*/\s*(?P<y1>\d{4}|\d{2})(?!\d)"
    r"|\s*,?\s*de\s+\d{1,2}\s*[º°o]?\s+de\s+[a-z]+\s+de\s+(?P<y2>\d{4})"
    r"|\s*,?\s*de\s+\d{1,2}[./]\d{1,2}[./](?P<y3>\d{4}|\d{2})(?!\d))?"
)
STATE_AFTER_RE = re.compile(r"^\s*,?\s*(?:\(?\s*rj\s*\)?(?![a-z])|do\s+estado\s+do\s+rio\s+de\s+janeiro|deste\s+estado|estadual)")
FEDERAL_AFTER_RE = re.compile(r"^\s*,?\s*(?:federal|da\s+uniao)(?![a-z])")
ADCT_TEXT_RE = re.compile(
    r"(?<![a-z])ato\s+das\s+disposicoes\s+constitucionais\s+transitorias"
    r"(?:\s*,?\s*(?:da|do)\s+(?:constituicao\s+(?:federal|da\s+republica)(?:\s+de\s+1988)?|cf(?:\s*/\s*(?:19)?88)?))?"
)
# ADCT da Constituição Estadual (CE-RJ) não é o ADCT da CF/88
STATE_CONST_AFTER_RE = re.compile(
    r"^\s*,?\s*(?:da|do)\s+(?:constituicao\s+(?:do\s+estado|estadual)|ce(?:\s*[-/]\s*rj)?(?![a-z])|carta\s+estadual)"
)
COMPL_TOKEN = (
    r"(?:e|ou|caput|paragrafo\s+unico|par\.\s*unico|§§?\s*\d{1,3}[º°o]?(?:-[a-z])?"
    r"|incisos?\s+[ivxlcdm]+(?:-[a-z])?|inc\.\s*[ivxlcdm]+(?:-[a-z])?|[ivxlcdm]+(?:-[a-z])?"
    r"|alineas?\s*[\"“'‘]?[a-z][\"”'’]?|[\"“'‘][a-z][\"”'’]|\d{1,4}[º°o]?(?:-[a-z])?|arts?\.\s*\d{1,4}[º°o]?(?:-[a-z])?)"
)
ART_PREFIX_RE = re.compile(
    r"(?<![a-z])art(?:igo)?s?\.?\s*(?P<num>\d{1,4})(?:-(?P<suf>[a-z]))?[º°o]?" + _NB +
    r"(?:" + _SEP + COMPL_TOKEN + _NB + r")*"
    + _SEP + r"(?:d[aoe]s?|n[ao]s?)\s+$"
)
TIPO_KEY = {"lei complementar": "lc", "lc": "lc", "l.c.": "lc", "l. c.": "lc", "decreto": "dec", "lei": "lei"}


def _tipo_key(raw: str) -> str:
    t = re.sub(r"\s+", " ", raw.strip())
    if t.startswith("decreto") and "lei" in t:
        return "dl"
    return TIPO_KEY.get(t, t)


class ReferenciaLinker:
    def __init__(self, catalog: list[dict[str, Any]], ref_dir: Path, wiki_dir: str = "referencia-base") -> None:
        self.wiki_dir = wiki_dir
        self.diplomas: dict[str, dict[str, Any]] = {}
        self.anchors: dict[str, set[str]] = {}
        self.by_num: dict[tuple[str, int], list[dict[str, Any]]] = {}
        self.url_keys: dict[str, str] = {}
        self.alerj_ids: dict[str, str] = {}
        alias_parts: list[tuple[str, str]] = []
        sigla_parts: list[tuple[str, str]] = []
        for d in catalog:
            path = ref_dir / f"{d['slug']}.md"
            if not path.exists():
                continue  # Só liga diplomas efetivamente presentes em referencia-base/
            slug = d["slug"]
            self.diplomas[slug] = d
            self.anchors[slug] = set(ANCHOR_ID_RE.findall(path.read_text(encoding="utf-8")))
            if d.get("numero"):
                self.by_num.setdefault((d["tipo_chave"], int(d["numero"])), []).append(d)
            for k in d.get("url_keys") or []:
                self.url_keys[k.lower()] = slug
            for k in d.get("alerj_doc_ids") or []:
                self.alerj_ids[k.lower()] = slug
            for a in d.get("aliases") or []:
                alias_parts.append((a, slug))
            for s in d.get("siglas") or []:
                sigla_parts.append((s, slug))
        alias_parts.sort(key=lambda x: -len(x[0]))
        sigla_parts.sort(key=lambda x: -len(x[0]))
        self.alias_slug = {a: s for a, s in alias_parts}
        self.sigla_slug = {a: s for a, s in sigla_parts}
        self.alias_re = (
            re.compile(
                r"(?<![a-z0-9])(?P<a>" + "|".join(re.escape(a).replace(r"\ ", r"\s+") for a, _ in alias_parts) + r")"
                r"(?![a-z0-9])(?!\s+de\s+19[0-7]\d)(?!\s+do\s+estado)"
            )
            if alias_parts
            else None
        )
        self.sigla_re = (
            re.compile(r"(?<![\w/])(?P<s>" + "|".join(re.escape(s) for s, _ in sigla_parts) + r")(?![\w/])")
            if sigla_parts
            else None
        )
        self.has_cf = "ref-cf-1988" in self.diplomas

    # ------------------------------------------------------------------
    # URLs
    # ------------------------------------------------------------------
    def resolve_url(self, url: str) -> tuple[str, str | None] | None:
        """Mapeia URL oficial (Planalto/ALERJ/PDF de lei no site do MPRJ) para (slug, âncora do fragmento normalizada)."""
        raw = (url or "").strip()
        low = raw.lower()
        law_pdf = mprj_law_pdf_ident(raw)
        if law_pdf:
            tipo, num, esfera, ano = law_pdf
            for d in self.by_num.get((tipo, num), []):
                if (esfera is None or d.get("esfera") == esfera) and str(d.get("ano") or ano) == str(ano):
                    return d["slug"], None
            return None
        if "planalto.gov.br" in low:
            parsed = urlparse(raw)
            host = (parsed.netloc or "").lower().removeprefix("www.")
            path = unquote(parsed.path or "").lower().rstrip("/")
            slug = self.url_keys.get(f"{host}{path}")
            if not slug:
                base = re.sub(r"compilad[oa](?=\.htm)", "", path)
                for cand in (base, base.replace(".htm", "compilado.htm"), base.replace(".htm", "compilada.htm")):
                    slug = self.url_keys.get(f"{host}{cand}")
                    if slug:
                        break
            if not slug:
                return None
            anchor = normalize_planalto_fragment(unquote(parsed.fragment)) if parsed.fragment else None
            return slug, anchor
        if "alerj.rj.gov.br" in low:
            target = low
            if "lotus_notes" in low and "url=" in low:
                qs = parse_qs(urlparse(raw).query)
                enc = (qs.get("url") or [""])[0]
                try:
                    target = base64.b64decode(enc + "=" * (-len(enc) % 4)).decode("latin-1", "ignore").lower()
                except Exception:  # noqa: BLE001
                    target = low
            ids = ALERJ_DOC_ID_RE.findall(target.split("#", 1)[0])
            for doc_id in reversed(ids):
                if doc_id in self.alerj_ids:
                    return self.alerj_ids[doc_id], None
        return None

    # ------------------------------------------------------------------
    # Âncoras e hrefs
    # ------------------------------------------------------------------
    def valid_anchor(self, slug: str, anchor: str | None) -> str | None:
        if not anchor:
            return None
        ids = self.anchors.get(slug) or set()
        if anchor in ids:
            return anchor
        return None

    def href(self, from_dir: str, slug: str, anchor: str | None) -> str:
        target = f"{self.wiki_dir}/{slug}.md"
        rel = posixpath.relpath(target, from_dir) if from_dir and from_dir != "." else target
        if not rel.startswith("."):
            rel = f"./{rel}"
        return f"{rel}#{anchor}" if anchor else rel

    # ------------------------------------------------------------------
    # Citações em texto
    # ------------------------------------------------------------------
    def _numeric_candidate(self, folded: str, m: re.Match[str], current_col: str) -> dict[str, Any] | None:
        tipo = _tipo_key(m.group("tipo"))
        num = int(re.sub(r"\D", "", m.group("num")) or 0)
        cands = self.by_num.get((tipo, num)) or []
        if not cands:
            return None
        q1 = (m.group("q1") or "").strip()
        after = folded[m.end(): m.end() + 60]
        is_est = bool(re.search(r"estadual|est\.", q1)) or bool(STATE_AFTER_RE.match(after))
        is_fed = "federal" in q1 or bool(FEDERAL_AFTER_RE.match(after))
        yr_raw = m.group("y1") or m.group("y2") or m.group("y3")
        for d in cands:
            if is_est and d["esfera"] != "estadual":
                continue
            if is_fed and d["esfera"] != "federal":
                continue
            if yr_raw:
                y = int(yr_raw)
                if (len(yr_raw) == 2 and y != d["ano"] % 100) or (len(yr_raw) == 4 and y != d["ano"]):
                    continue
            elif not (is_est or is_fed):
                continue  # sem ano e sem qualificador: ambíguo demais
            if d["esfera"] == "estadual" and not is_est and current_col == "cnmp":
                continue
            return d
        return None

    def find_citations(self, text: str, current_col: str) -> list[dict[str, Any]]:
        """Retorna citações não sobrepostas: {start, end, slug, anchor} (anchor = candidato, não validado)."""
        folded = fold_text(text)
        found: list[dict[str, Any]] = []
        for m in CITATION_RE.finditer(folded):
            d = self._numeric_candidate(folded, m, current_col)
            if d:
                found.append({"start": m.start(), "end": m.end(), "slug": d["slug"], "adct": False})
        if self.has_cf:
            for m in ADCT_TEXT_RE.finditer(folded):
                if STATE_CONST_AFTER_RE.match(folded[m.end(): m.end() + 60]):
                    continue
                found.append({"start": m.start(), "end": m.end(), "slug": "ref-cf-1988", "adct": True})
            for m in re.finditer(r"(?<![\w/])ADCT(?![\w/])", text):
                if STATE_CONST_AFTER_RE.match(folded[m.end(): m.end() + 60]):
                    continue
                found.append({"start": m.start(), "end": m.end(), "slug": "ref-cf-1988", "adct": True})
        if self.alias_re:
            for m in self.alias_re.finditer(folded):
                found.append({"start": m.start(), "end": m.end(), "slug": self.alias_slug[re.sub(r"\s+", " ", m.group("a"))], "adct": False})
        if self.sigla_re:
            for m in self.sigla_re.finditer(text):
                found.append({"start": m.start(), "end": m.end(), "slug": self.sigla_slug[m.group("s")], "adct": False})
        # Remove sobreposições (mais à esquerda e mais longa vence)
        found.sort(key=lambda c: (c["start"], -(c["end"] - c["start"])))
        result: list[dict[str, Any]] = []
        last_end = -1
        for c in found:
            if c["start"] < last_end:
                continue
            # ADCT seguido de "da Constituição Federal" já foi absorvido pelo regex do ADCT
            window_start = max(0, c["start"] - 160)
            if result:
                window_start = max(window_start, result[-1]["end"])
            window = folded[window_start: c["start"]]
            am = ART_PREFIX_RE.search(window)
            c["anchor"] = None
            if am:
                c["anchor"] = ("adct-" if c["adct"] else "") + f"art-{int(am.group('num'))}" + (f"-{am.group('suf')}" if am.group("suf") else "")
                c["start"] = window_start + am.start()
            result.append(c)
            last_end = c["end"]
        return result

    def anchor_from_label(self, label: str, slug: str, current_col: str) -> str | None:
        for c in self.find_citations(label, current_col):
            if c["slug"] == slug and c["anchor"]:
                return c["anchor"]
        return None

    def resolve_anchor(self, slug: str, anchor: str | None, stats: Counter[str]) -> str | None:
        if not anchor:
            return None
        ok = self.valid_anchor(slug, anchor)
        if ok:
            return ok
        stats["referencia_anchor_fallbacks"] += 1
        return None

    def link_plain(self, segment: str, from_dir: str, current_col: str, stats: Counter[str]) -> str:
        """Converte menções em texto plano (sem links/código) em links internos para referencia-base/."""
        cits = self.find_citations(segment, current_col)
        if not cits:
            return segment
        out: list[str] = []
        pos = 0
        for c in cits:
            label = segment[c["start"]: c["end"]]
            if "\n\n" in label or "[" in label or "]" in label:
                continue
            anchor = self.resolve_anchor(c["slug"], c["anchor"], stats)
            out.append(segment[pos: c["start"]])
            out.append(f"[{label}]({self.href(from_dir, c['slug'], anchor)})")
            pos = c["end"]
            stats["referencia_plaintext"] += 1
            if anchor:
                stats["referencia_anchor_links"] += 1
        out.append(segment[pos:])
        return "".join(out)

    def rewrite_existing_link(
        self, label: str, slug: str, frag_anchor: str | None, from_dir: str, current_col: str, stats: Counter[str]
    ) -> str | None:
        """Reescreve `[label](url oficial)` para o diploma interno, recortando o span-bleed.

        Retorna None quando o rótulo é longo e não contém citação reconhecível deste diploma
        (o chamador mantém o link oficial externo, como antes).
        """
        cits = [c for c in self.find_citations(label, "gpgj") if c["slug"] == slug]
        anchor = self.valid_anchor(slug, frag_anchor)
        if cits:
            c = cits[0]
            if not anchor:
                anchor = self.resolve_anchor(slug, c["anchor"], stats)
            span = label[c["start"]: c["end"]]
            prefix, suffix = label[: c["start"]], label[c["end"]:]
            if prefix.strip() or len(suffix.strip()) > 1:
                stats["bleeding_links_trimmed"] += 1
            if suffix.startswith(".") and len(suffix) > 1 and suffix[1].isalpha():
                suffix = ". " + suffix[1:]
            stats["referencia_links_rewritten"] += 1
            if anchor:
                stats["referencia_anchor_links"] += 1
            return f"{prefix}[{span}]({self.href(from_dir, slug, anchor)}){suffix}"
        if len(label.strip()) < 28:
            stats["referencia_links_rewritten"] += 1
            if anchor:
                stats["referencia_anchor_links"] += 1
            return f"[{label}]({self.href(from_dir, slug, anchor)})"
        return None
