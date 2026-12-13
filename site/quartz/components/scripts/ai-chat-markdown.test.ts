import test, { describe } from "node:test"
import assert from "node:assert"
import { checkUrl, formatInline, formatSafeMarkdown, isSafeHref } from "./ai-chat-markdown"

// Textos 100% sintéticos.

describe("Markdown do chat — subtítulos e divisores", () => {
  test("## / ### / #### viram h2/h3/h4 escopados, com negrito e link interno", () => {
    const html = formatSafeMarkdown(
      "## Prazo **legal**\n### Ver [Res. 9.999](resolucoes/2020/res-9999)\n#### Nota `art. 1º`",
    )
    assert.match(html, /<h2 class="ai-md-h ai-md-h2">Prazo <strong>legal<\/strong><\/h2>/)
    assert.match(
      html,
      /<h3 class="ai-md-h ai-md-h3">Ver <a href="\.\/resolucoes\/2020\/res-9999\.html" class="internal" data-slug="resolucoes\/2020\/res-9999">Res\. 9\.999<\/a><\/h3>/,
    )
    assert.match(html, /<h4 class="ai-md-h ai-md-h4">Nota <code>art\. 1º<\/code><\/h4>/)
  })

  test("# vira h2 (nunca h1) e ##### não vira título", () => {
    assert.match(formatSafeMarkdown("# Título"), /^<h2 class="ai-md-h ai-md-h2">Título<\/h2>$/)
    assert.strictEqual(formatSafeMarkdown("##### x"), "<p>##### x</p>")
    assert.strictEqual(formatSafeMarkdown("#sem espaço"), "<p>#sem espaço</p>")
  })

  test("---, *** e ___ isolados viram divisor", () => {
    for (const hr of ["---", "***", "___", "- - -"]) {
      assert.strictEqual(formatSafeMarkdown(`antes\n\n${hr}\n\ndepois`), '<p>antes</p><hr class="ai-md-hr"><p>depois</p>')
    }
  })
})

describe("Markdown do chat — tabelas GFM", () => {
  test("cabeçalho, alinhamento e inline nas células", () => {
    const md = [
      "| Norma | Situação | Artigos |",
      "| :--- | :---: | ---: |",
      "| [Res. 1](resolucoes/2020/res-0001) | **vigente** | 12 |",
      "| Res. 2 | *revogada* | 3 |",
    ].join("\n")
    const html = formatSafeMarkdown(md)
    assert.ok(html.startsWith('<div class="ai-table-wrap"><table class="ai-md-table"><thead><tr>'))
    assert.match(html, /<th style="text-align:left">Norma<\/th><th style="text-align:center">Situação<\/th><th style="text-align:right">Artigos<\/th>/)
    assert.match(html, /<td style="text-align:left"><a href="\.\/resolucoes\/2020\/res-0001\.html" class="internal"[^>]*>Res\. 1<\/a><\/td>/)
    assert.match(html, /<td style="text-align:center"><strong>vigente<\/strong><\/td>/)
    assert.match(html, /<td style="text-align:center"><em>revogada<\/em><\/td><td style="text-align:right">3<\/td>/)
    assert.ok(html.endsWith("</tbody></table></div>"))
  })

  test("sem pipes nas bordas, célula faltando e pipe escapado", () => {
    const html = formatSafeMarkdown("A | B\n--- | ---\nx \\| y | z\nsó um")
    assert.match(html, /<th>A<\/th><th>B<\/th>/)
    assert.match(html, /<td>x \| y<\/td><td>z<\/td>/)
    // "só um" não tem pipe: sai da tabela e vira parágrafo
    assert.ok(html.endsWith("</table></div><p>só um</p>"))
  })

  test("linha com pipe sem separador não vira tabela (streaming no meio da tabela)", () => {
    assert.strictEqual(formatSafeMarkdown("| A | B |"), "<p>| A | B |</p>")
  })

  test("HTML dentro da célula é escapado", () => {
    const html = formatSafeMarkdown("| A |\n| - |\n| <img src=x onerror=alert(1)> |")
    assert.ok(!html.includes("<img"))
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  })
})

describe("Markdown do chat — blocos cercados", () => {
  test("```text fechado: conteúdo literal, rótulo Texto e botão Copiar", () => {
    const md = "Segue o modelo:\n\n```text\nOFÍCIO nº **123**\n## Não é título\n[link](javascript:alert(1))\n```\n\nFim."
    const html = formatSafeMarkdown(md)
    assert.match(html, /^<p>Segue o modelo:<\/p><div class="ai-code-block is-prose" data-lang="text">/)
    assert.match(html, /<span class="ai-code-lang">Texto<\/span>/)
    assert.match(html, /<button type="button" class="ai-code-copy" aria-label="Copiar bloco" title="Copiar bloco"><svg[^>]*>.*<\/svg><span class="ai-code-copy-label">Copiar<\/span><\/button>/)
    assert.match(html, /<pre class="ai-code-pre"><code>OFÍCIO nº \*\*123\*\*\n## Não é título\n\[link\]\(javascript:alert\(1\)\)<\/code><\/pre><\/div><p>Fim\.<\/p>$/)
    assert.ok(!html.includes("<strong>123"))
    assert.ok(!html.includes('href="javascript'))
  })

  test("bloco aberto (streaming): vai até o fim sem vazar crases", () => {
    const html = formatSafeMarkdown("Modelo:\n```\nPrezado(a),\n**não negrito**")
    assert.match(html, /<div class="ai-code-block is-prose is-open" data-lang="text">/)
    assert.match(html, /<code>Prezado\(a\),\n\*\*não negrito\*\*<\/code><\/pre><\/div>$/)
    assert.ok(!html.includes("```"))
  })

  test("<script> e HTML no bloco são escapados (XSS)", () => {
    const html = formatSafeMarkdown('```html\n<script>alert("x")</script>\n<img src=x onerror=alert(1)>\n```')
    assert.ok(!/<script|<img/i.test(html))
    assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/)
    assert.match(html, /data-lang="html"/)
    assert.match(html, /<span class="ai-code-lang">HTML<\/span>/)
    assert.ok(!html.includes("is-prose"))
  })

  test("rótulo de linguagem é limpo (sem injeção no atributo)", () => {
    const html = formatSafeMarkdown('```sql"><b>\nselect 1\n```')
    assert.ok(!html.includes('"><b>'))
    assert.match(html, /data-lang="sql"/)
    assert.match(html, /<span class="ai-code-lang">SQL<\/span>/)
  })

  test("cerca de ~~~ e cerca de 4 crases (com ``` dentro)", () => {
    assert.match(formatSafeMarkdown("~~~\na\n~~~"), /<code>a<\/code>/)
    const html = formatSafeMarkdown("````md\n```\ndentro\n```\n````")
    assert.match(html, /<code>```\ndentro\n```<\/code>/)
    assert.match(html, /<span class="ai-code-lang">Markdown<\/span>/)
  })
})

describe("Markdown do chat — citações em bloco", () => {
  test("citação de uma linha, com e sem espaço depois do >", () => {
    assert.strictEqual(formatSafeMarkdown("> Art. 1º Texto."), '<blockquote class="ai-md-quote"><p>Art. 1º Texto.</p></blockquote>')
    assert.strictEqual(formatSafeMarkdown(">colado"), '<blockquote class="ai-md-quote"><p>colado</p></blockquote>')
  })

  test("linhas seguidas viram um só blockquote; > vazio separa parágrafos", () => {
    const html = formatSafeMarkdown("Antes:\n> linha 1\n> linha 2\n>\n> outro parágrafo\n\nDepois.")
    assert.strictEqual(
      html,
      '<p>Antes:</p><blockquote class="ai-md-quote"><p>linha 1<br>linha 2</p><p>outro parágrafo</p></blockquote><p>Depois.</p>',
    )
    assert.strictEqual((html.match(/<blockquote/g) ?? []).length, 1)
  })

  test("lista dentro da citação", () => {
    assert.strictEqual(
      formatSafeMarkdown("> Requisitos:\n> - um\n> - dois"),
      '<blockquote class="ai-md-quote"><p>Requisitos:</p><ul><li>um</li><li>dois</li></ul></blockquote>',
    )
  })

  test("negrito, itálico, código e link interno dentro da citação", () => {
    const html = formatSafeMarkdown("> **Art. 9º** *caput* `§ 5º` da [Res. 1](resolucoes/2020/res-0001)")
    assert.match(html, /^<blockquote class="ai-md-quote"><p><strong>Art\. 9º<\/strong> <em>caput<\/em> <code>§ 5º<\/code> da <a href="\.\/resolucoes\/2020\/res-0001\.html" class="internal"[^>]*>Res\. 1<\/a><\/p><\/blockquote>$/)
  })

  test("HTML e link perigoso na citação são neutralizados (XSS)", () => {
    const html = formatSafeMarkdown('> <script>alert(1)</script> [x](javascript:void) <img src=x onerror="y">')
    assert.ok(!/<script|<img|href="javascript/i.test(html))
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; x &lt;img/)
  })

  test("> dentro de bloco cercado continua literal", () => {
    const html = formatSafeMarkdown("```text\n> não é citação\n```")
    assert.ok(!html.includes("<blockquote"))
    assert.match(html, /<code>&gt; não é citação<\/code>/)
  })

  test("&gt; no meio da linha não vira citação", () => {
    assert.strictEqual(formatSafeMarkdown("a > b"), "<p>a &gt; b</p>")
  })
})

describe("Markdown do chat — regressão", () => {
  test("parágrafos com quebra de linha e listas", () => {
    assert.strictEqual(formatSafeMarkdown("linha 1\nlinha 2\n\nnovo"), "<p>linha 1<br>linha 2</p><p>novo</p>")
    assert.strictEqual(formatSafeMarkdown("- um\n* dois\n• três"), "<ul><li>um</li><li>dois</li><li>três</li></ul>")
    assert.strictEqual(formatSafeMarkdown("Itens:\n- a\n- b"), "<p>Itens:</p><ul><li>a</li><li>b</li></ul>")
  })

  test("negrito, itálico, código inline literal e link https", () => {
    assert.strictEqual(
      formatInline("**a** *b* _c_ `**d**` [site](https://exemplo.org/x)"),
      '<strong>a</strong> <em>b</em> <em>c</em> <code>**d**</code> <a href="https://exemplo.org/x" target="_blank" rel="noopener noreferrer">site</a>',
    )
  })

  test("javascript:, data: e vbscript: não viram link", () => {
    for (const url of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x"]) {
      const html = formatSafeMarkdown(`[clique](${url})`)
      assert.ok(!html.includes("<a"), `${url} → ${html}`)
      assert.ok(html.includes("clique"))
    }
  })

  test("resolvedor que devolve esquema perigoso é barrado", () => {
    const html = formatSafeMarkdown("[x](resolucoes/2020/res-1)", () => ({ href: "javascript:alert(1)", external: false }))
    assert.strictEqual(html, "<p>x</p>")
  })

  test("HTML solto no texto é escapado", () => {
    assert.strictEqual(formatSafeMarkdown("<b>oi</b> & tal"), "<p>&lt;b&gt;oi&lt;/b&gt; &amp; tal</p>")
  })

  test("texto vazio", () => {
    assert.strictEqual(formatSafeMarkdown(""), "")
  })
})

describe("Markdown do chat — endurecimento de segurança", () => {
  const RAW_HTML = ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<svg/onload=alert(1)>", '<iframe src="https://x.test"></iframe>', '<a href="javascript:alert(1)">x</a>']
  const NO_ELEMENT = /<(?:script|img|svg|iframe)\b|<a href="javascript/i

  test("HTML cru vira texto em parágrafo, subtítulo, lista, tabela, citação e bloco cercado", () => {
    for (const tag of RAW_HTML) {
      const md = [
        `Texto ${tag} fim`,
        "",
        `## Título ${tag}`,
        "",
        `- item ${tag}`,
        "",
        "| A | B |",
        "|---|---|",
        `| ${tag} | ok |`,
        "",
        `> citado ${tag}`,
        "",
        "```text",
        tag,
        "```",
      ].join("\n")
      // O ícone SVG do botão Copiar é do próprio módulo (estático): sai antes de procurar tags do modelo
      const html = formatSafeMarkdown(md).replace(/<button type="button" class="ai-code-copy"[\s\S]*?<\/button>/g, "")
      assert.ok(!NO_ELEMENT.test(html), `${tag} → ${html}`)
      assert.ok(!/\son(?:error|load)=/i.test(html.replace(/&[a-z]+;|&#\d+;/g, "")) || html.includes("&lt;"), tag)
      assert.ok(html.includes("&lt;"), "o texto da tag aparece escapado")
    }
  })

  test("imagem Markdown nunca vira <img> nem link quebrado: fica só o texto alternativo", () => {
    for (const md of ["![pixel](https://evil.test/p.png)", "![x](data:image/svg+xml,<svg onload=alert(1)>)", "Veja ![logo](resolucoes/2020/res-1) aqui"]) {
      const html = formatSafeMarkdown(md)
      assert.ok(!/<img|<a\b|<svg/i.test(html), `${md} → ${html}`)
    }
    assert.strictEqual(formatSafeMarkdown("![pixel](https://evil.test/p.png)"), "<p>pixel</p>")
    assert.strictEqual(formatSafeMarkdown("Veja ![logo](x.png) e [site](https://exemplo.org)"),
      '<p>Veja logo e <a href="https://exemplo.org" target="_blank" rel="noopener noreferrer">site</a></p>')
  })

  test("links com esquema perigoso, disfarçado ou protocol-relative ficam só texto", () => {
    for (const url of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java&#x09;script:alert(1)",
      "java&#9;script:alert(1)",
      "javascript&colon;alert(1)",
      "&#106;avascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "blob:https://x.test/1",
      "//evil.test/x",
      "\\\\evil.test\\x",
    ]) {
      const html = formatSafeMarkdown(`[clique](${url})`)
      assert.ok(!html.includes("<a"), `${url} → ${html}`)
      assert.ok(html.includes("clique"))
      assert.strictEqual(checkUrl(url), null, url)
    }
  })

  test("caracteres de controle e espaços no esquema não escapam da checagem", () => {
    assert.strictEqual(checkUrl("java\u0000script:alert(1)"), null)
    assert.strictEqual(checkUrl(" jav\u0001ascript:alert(1)"), null)
    assert.strictEqual(checkUrl("java\nscript:alert(1)"), null)
    assert.strictEqual(isSafeHref("java\tscript:alert(1)"), false)
    assert.strictEqual(isSafeHref("//evil.test"), false)
    assert.strictEqual(isSafeHref("./resolucoes/2026/res-2814.html"), true)
  })

  test("asterisco ou sublinhado na URL não entram no href como <em>", () => {
    const html = formatInline("[pág](https://exemplo.org/a*b*c) e **negrito** [**Res. 1**](resolucoes/2020/res-1)")
    assert.ok(html.includes('href="https://exemplo.org/a*b*c"'), html)
    assert.ok(html.includes("<strong>negrito</strong>"))
    assert.ok(html.includes('data-slug="resolucoes/2020/res-1"><strong>Res. 1</strong></a>'), html)
  })

  test("regressão: links internos da wiki, âncora de artigo e http(s) externos", () => {
    assert.strictEqual(
      formatInline("[Res. 2.814](resolucoes/2026/res-2814.html)"),
      '<a href="./resolucoes/2026/res-2814.html" class="internal" data-slug="resolucoes/2026/res-2814">Res. 2.814</a>',
    )
    assert.strictEqual(
      formatInline("[Art. 35](referencia-base/ref-lc-rj-106-2003.html#art-35)"),
      '<a href="./referencia-base/ref-lc-rj-106-2003.html#art-35" class="internal" data-slug="referencia-base/ref-lc-rj-106-2003">Art. 35</a>',
    )
    assert.strictEqual(
      formatInline("[CNMP](https://www.cnmp.mp.br/portal/x?a=1&b=2)"),
      '<a href="https://www.cnmp.mp.br/portal/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">CNMP</a>',
    )
    assert.strictEqual(
      formatInline("[antigo](http://exemplo.org/p)"),
      '<a href="http://exemplo.org/p" target="_blank" rel="noopener noreferrer">antigo</a>',
    )
    // caminho com ".." no meio ou esquema dentro do slug não vira link interno
    assert.strictEqual(checkUrl("resolucoes/../../x"), null)
  })

  test("regressão: subtítulo, tabela, lista e bloco ```text com Copiar seguem iguais", () => {
    const html = formatSafeMarkdown("## Título\n\n| A |\n|---|\n| 1 |\n\n- um\n- dois\n\n```text\nOFÍCIO\n```")
    assert.match(html, /<h2 class="ai-md-h ai-md-h2">Título<\/h2>/)
    assert.match(html, /<table class="ai-md-table">/)
    assert.match(html, /<ul><li>um<\/li><li>dois<\/li><\/ul>/)
    assert.match(html, /class="ai-code-copy"/)
    assert.match(html, /<code>OFÍCIO<\/code>/)
  })
})
