import { afterEach, describe, expect, it, vi } from "vitest";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { SimpleMarkdown } from "@/shared/utils/text/markdown.js";
import { renderMarkdownPreview } from "./markdownPreview.js";

const parsePreview = (html) => new DOMParser().parseFromString(html, "text/html");

describe("renderMarkdownPreview", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    "<input> عناصر نوع",
    "before <button disabled onclick=\"alert(1)\">click</button> after",
    "<div class=\"x\">content</div> middle <img src=x onerror=alert(1)/>",
    "فارسی <input type=\"text\"/> English",
    "before <!-- literal comment --> after",
    "text <input title=\"A&amp;B\"> end",
  ])("renders raw HTML literally: %s", (content) => {
    const html = renderMarkdownPreview(content);
    const document = parsePreview(html);

    expect(document.body.textContent).toContain(content);
    expect(document.body.querySelector("input, button, div:not(.simple-markdown), img")).toBeNull();
    expect(document.body.querySelector("[onclick], [onerror]")).toBeNull();
  });

  it("renders HTML-looking text at the beginning and middle without activating elements", () => {
    const html = renderMarkdownPreview("<input value='x'> start **bold** then <div title='y'>end</div>");
    const document = parsePreview(html);

    expect(document.body.textContent).toContain("<input value='x'> start");
    expect(document.body.textContent).toContain("then <div title='y'>end</div>");
    expect(document.body.querySelector("input, div:not(.simple-markdown)")).toBeNull();
    expect(document.body.querySelector("strong")?.textContent).toBe("bold");
  });

  it("preserves entities, code, Markdown formatting, safe links, and fenced code", () => {
    const html = renderMarkdownPreview("&amp; **bold** ` <input> ` [link](https://example.com)\n\n```html\n<input>\n```");
    const document = parsePreview(html);

    expect(document.body.textContent).toContain("& ");
    expect(document.body.querySelector("strong")?.textContent).toBe("bold");
    expect(document.body.querySelector("code")?.textContent).toContain("<input>");
    expect(document.body.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(document.body.querySelector("input")).toBeNull();
    expect(html).not.toContain("&amp;amp;");
  });

  it("preserves HTML entities in tags across all rendering paths", () => {
    const content = "<input title=\"&lt;name&gt;\">";
    const legacyContent = `Noun: ${content}`;

    expect(parsePreview(renderMarkdownPreview(content)).body.textContent).toBe(content);
    expect(parsePreview(renderMarkdownPreview(content, { enableMarkdown: false })).body.textContent).toBe(content);

    const parser = vi.spyOn(marked, "parse").mockImplementation(() => {
      throw new Error("parser failed");
    });
    expect(parsePreview(renderMarkdownPreview(content)).body.textContent).toBe(content);
    parser.mockRestore();

    expect(parsePreview(renderMarkdownPreview(legacyContent, { isDictionary: true })).body.textContent).toBe(legacyContent);
    vi.spyOn(SimpleMarkdown, "render").mockReturnValue("");
    expect(parsePreview(renderMarkdownPreview(legacyContent, { isDictionary: true })).body.textContent).toBe(legacyContent);
    expect(parsePreview(renderMarkdownPreview("&lt;name&gt;")).body.textContent.trim()).toBe("<name>");
    expect(parsePreview(renderMarkdownPreview("&lt;name&gt;", { enableMarkdown: false })).body.textContent).toBe("<name>");
  });

  it("preserves entities inside valid multiline tags in all rendering paths", () => {
    const tag = '<input\n  disabled\n  title="&lt;name&gt;"\ntype="text">';
    const dictionary = `Noun: ${tag}`;
    const parseText = (html) => {
      const body = parsePreview(html).body;
      body.querySelectorAll("br").forEach((lineBreak) => lineBreak.replaceWith(" "));
      return body.textContent.replace(/\s+/g, " ").trim();
    };

    const singleLineTag = '<input disabled title="&lt;name&gt;" type="text">';
    expect(parseText(renderMarkdownPreview(tag))).toBe(singleLineTag);
    expect(parseText(renderMarkdownPreview(tag, { enableMarkdown: false }))).toBe(singleLineTag);

    vi.spyOn(marked, "parse").mockImplementation(() => {
      throw new Error("parser failed");
    });
    expect(parseText(renderMarkdownPreview(tag))).toBe(singleLineTag);
    vi.restoreAllMocks();

    expect(parseText(renderMarkdownPreview(dictionary, { isDictionary: true }))).toBe(`Noun: ${singleLineTag}`);
    vi.spyOn(SimpleMarkdown, "render").mockReturnValue("");
    expect(parseText(renderMarkdownPreview(dictionary, { isDictionary: true }))).toBe(`Noun: ${singleLineTag}`);
  });

  it("preserves entities with multiline boolean attributes and closing delimiters", () => {
    const examples = [
      ['<input\n disabled title="&lt;name&gt;">', '<input disabled title="&lt;name&gt;">'],
      ['<input\n disabled\n title="&lt;name&gt;"\n/>', '<input disabled title="&lt;name&gt;" />'],
    ];

    for (const [content, expected] of examples) {
      const body = parsePreview(renderMarkdownPreview(content, { enableMarkdown: false })).body;
      body.querySelectorAll("br").forEach((lineBreak) => lineBreak.replaceWith(" "));

      expect(body.textContent.replace(/\s+/g, " ").trim()).toBe(expected);
      expect(body.querySelector("input")).toBeNull();
    }
  });

  it("keeps dictionary formatting and displays raw HTML alongside it literally", () => {
    for (const [content, label] of [
      ["Noun: <input>", "Noun"],
      ["Noun: </input>", "Noun"],
      ["Noun: <input type=\"text\"/>", "Noun"],
      ["<input> Noun: meaning", "<input> Noun"],
      ["Noun: <input title=\"$& $' $$\">", "Noun"],
    ]) {
      const html = renderMarkdownPreview(content, { isDictionary: true });
      const document = parsePreview(html);

      expect(document.body.textContent).toBe(content);
      expect(html).not.toContain("RAWHTMLMARKER");
      expect(document.body.querySelector("input")).toBeNull();
      expect(document.body.querySelector("strong")?.textContent).toBe(label);
    }

    const mixedContent = parsePreview(renderMarkdownPreview("<input> value\n\n**Noun:** item", { isDictionary: true }));
    expect(mixedContent.body.textContent).toContain("<input> value");
    expect(mixedContent.body.querySelector("input")).toBeNull();
    expect(mixedContent.body.querySelector("strong")?.textContent).toBe("Noun:");
  });

  it("restores raw HTML markers in legacy dictionary link destinations", () => {
    const html = renderMarkdownPreview(
      "Noun: [example](https://example.com/?q=<input>)",
      { isDictionary: true },
    );
    const document = parsePreview(html);
    const link = document.querySelector("a");

    expect(document.body.textContent).toBe("Noun: example");
    expect(document.body.querySelector("input")).toBeNull();
    expect(link?.getAttribute("href")).toBe("https://example.com/?q=<input>");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(html).not.toContain("RAWHTMLMARKER");
    expect(link?.getAttribute("href")).not.toContain("RAWHTMLMARKER");
  });

  it("preserves existing greater-than entities in legacy code and link destinations", () => {
    const codeDocument = parsePreview(renderMarkdownPreview("Noun: `&gt;`", { isDictionary: true }));
    expect(codeDocument.querySelector("code")?.textContent).toBe("&gt;");

    const linkDocument = parsePreview(renderMarkdownPreview(
      "Noun: [example](https://example.com/?q=&gt;)",
      { isDictionary: true },
    ));
    expect(linkDocument.querySelector("a")?.getAttribute("href")).toBe("https://example.com/?q=&gt;");
  });

  it("preserves incomplete and numerous legacy HTML tokens without leaking markers", () => {
    const incomplete = `Noun: <input title="${"x".repeat(2048)}`;
    const manyTokens = `Noun: ${Array.from({ length: 128 }, (_, index) => `<span data-index="${index}"/>`).join(" ")}`;

    for (const content of [incomplete, manyTokens]) {
      const html = renderMarkdownPreview(content, { isDictionary: true });
      const document = parsePreview(html);

      expect(document.body.textContent).toBe(content);
      expect(html).not.toContain("RAWHTMLMARKER");
      expect(document.body.querySelector("input, span[data-index]")).toBeNull();
      expect(document.body.querySelector("strong")?.textContent).toBe("Noun");
    }
  });

  it("uses bounded collision-safe placeholders with marker-like input", () => {
    const markerLikeText = `RAWHTMLMARKER${"X".repeat(1000)}`;
    const sourceMarker = "\uE0000000000000\uE001";
    const rawTagCount = 200;
    const content = `Noun: ${markerLikeText} ${"<input> ".repeat(rawTagCount)}${sourceMarker}`;
    const legacyRender = vi.spyOn(SimpleMarkdown, "render");
    const html = renderMarkdownPreview(content, { isDictionary: true });
    const internalMarkdown = legacyRender.mock.calls[0][0];
    const markers = internalMarkdown.match(/(?<!\uE000)\uE000\d{10}\uE001/g) || [];
    const document = parsePreview(html);

    expect(markers).toHaveLength(rawTagCount);
    expect(markers.every((marker) => marker.length === 12)).toBe(true);
    expect(document.body.textContent).toBe(content);
    expect(document.body.querySelector("input")).toBeNull();
  });

  it("keeps dictionary labels on separate lines after an incomplete HTML token", () => {
    const content = 'Noun: <input title="unfinished\nVerb: run\n# Heading';
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelectorAll("p")).toHaveLength(2);
    expect([...document.querySelectorAll("strong")].map((label) => label.textContent)).toEqual(["Noun", "Verb"]);
    expect(document.querySelectorAll("p")[0].textContent).toBe('Noun: <input title="unfinished');
    expect(document.querySelectorAll("p")[1].textContent).toBe("Verb: run");
    expect(document.querySelector("h1")?.textContent).toBe("Heading");
    expect(document.body.querySelector("input")).toBeNull();
  });

  it("reproduces collapsed consecutive bold dictionary labels", () => {
    const content = "پروژه ها\n\n**اسم**: پروژه, طرح, نقشه\n**فعل**: طرح ریختن, نقشه کشیدن";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect([...document.querySelectorAll("p")].map((paragraph) => paragraph.textContent)).toEqual([
      "پروژه ها",
      "اسم: پروژه, طرح, نقشهفعل: طرح ریختن, نقشه کشیدن",
    ]);
    expect(document.querySelectorAll("p br")).toHaveLength(1);
    expect(document.querySelectorAll("p span[dir='auto']")).toHaveLength(2);
  });

  it.each([
    ["Persian labels", "**اسم**: پروژه\n**فعل:** طرح"],
    ["English labels", "**Noun**: plan\n**Verb:** plan"],
    ["mixed RTL/LTR labels", "**اسم**: project\n**Verb:** نقشه"],
    ["spaced labels", "**Noun** : plan\n**Verb** : action"],
  ])("separates consecutive %s", (_name, content) => {
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    const paragraph = document.querySelector("p");
    expect(document.querySelectorAll("p")).toHaveLength(1);
    expect(paragraph?.querySelectorAll("br")).toHaveLength(1);
    expect(paragraph?.querySelectorAll("span[dir='auto']")).toHaveLength(2);
    expect(paragraph?.textContent).toBe(content.replaceAll("**", "").replace("\n", ""));
  });

  it("leaves identical consecutive bold labels unchanged outside dictionary mode", () => {
    const content = "**Noun**: plan\n**Verb:** plan";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: false }));

    expect(document.querySelectorAll("p")).toHaveLength(1);
    expect(document.querySelector("p br")).toBeNull();
    expect(document.querySelector("p")?.textContent).toContain("\n");
  });

  it("tracks source lines consumed by multiline emphasis before dictionary labels", () => {
    const content = "*first\nemphasis*\n**Noun**: item\n**Verb**: action\n**Adjective**: quality";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelectorAll("p br.dictionary-label-break")).toHaveLength(2);
    expect(document.querySelectorAll("p span[dir='auto']")).toHaveLength(3);
  });

  it("tracks source lines consumed by existing Markdown hard breaks", () => {
    const content = "Introduction  \n**Noun**: item\n**Verb**: action\n**Adjective**: quality";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelectorAll("p br")).toHaveLength(3);
    expect(document.querySelectorAll("p br.dictionary-label-break")).toHaveLength(2);
    expect(document.querySelectorAll("p span[dir='auto']")).toHaveLength(3);
  });

  it("preserves rich dictionary Markdown and standard Markdown semantics", () => {
    const dictionary = "**Noun:** item\nDefinition: a *useful* thing\nExample: [link](https://example.com)\n\n- first\n- second";
    const dictionaryDocument = parsePreview(renderMarkdownPreview(dictionary, { isDictionary: true }));
    expect(dictionaryDocument.querySelector("em")?.textContent).toBe("useful");
    expect(dictionaryDocument.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect([...dictionaryDocument.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["first", "second"]);

    const standardDocument = parsePreview(renderMarkdownPreview(
      "one\ntwo\n\n- first\n- second\n\n| left | right |\n| --- | --- |\n| A | B |\n\n~~~md\n**Noun**: kept in code\n**Verb**: kept in code\n~~~",
      { isDictionary: true },
    ));
    expect(standardDocument.querySelectorAll("p")).toHaveLength(1);
    expect(standardDocument.querySelector("p")?.textContent).toBe("one\ntwo");
    expect(standardDocument.querySelectorAll("li")).toHaveLength(2);
    expect(standardDocument.querySelectorAll("table tbody tr")).toHaveLength(1);
    expect(standardDocument.querySelector("pre code")?.textContent).toBe(
      "**Noun**: kept in code\n**Verb**: kept in code\n",
    );
  });

  it("preserves indented and nested fenced code containing dictionary labels", () => {
    const content = [
      "**Noun**: item",
      "",
      "    **Verb**: indented code",
      "",
      "> ~~~md",
      "> **Noun**: fenced code",
      "> **Verb**: fenced code",
      "> ~~~",
    ].join("\n");
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelector("pre code")?.textContent).toContain("**Verb**: indented code");
    expect(document.querySelector("blockquote pre code")?.textContent.trimEnd()).toBe(
      "**Noun**: fenced code\n**Verb**: fenced code",
    );
    expect(document.querySelectorAll("blockquote br.dictionary-label-break")).toHaveLength(0);
  });

  it("preserves inline code and emphasis after an incomplete same-line HTML token", () => {
    const content = "Noun: `<input` and *example* > 0";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelector("code")?.textContent).toBe("<input");
    expect(document.querySelector("em")?.textContent).toBe("example");
    expect(document.body.textContent).toContain("Noun: <input and example > 0");
    expect(document.body.querySelector("input")).toBeNull();
  });

  it("preserves complete tags with Markdown delimiters in unquoted attributes", () => {
    const content = "Noun: <input pattern=[a-z]*> and *example*";
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.body.textContent).toBe("Noun: <input pattern=[a-z]*> and example");
    expect(document.querySelector("em")?.textContent).toBe("example");
    expect(document.querySelector("input")).toBeNull();
  });

  it("handles repeated malformed tag fragments without losing Markdown", () => {
    const fragmentCount = 256;
    const content = `Noun: ${Array.from({ length: fragmentCount }, () => "<a`").join(" ")} *example*`;
    const html = renderMarkdownPreview(content, { isDictionary: true });
    const document = parsePreview(html);

    expect((document.body.textContent.match(/<a/g) || []).length).toBe(fragmentCount);
    expect(document.querySelector("em")?.textContent).toBe("example");
    expect(document.querySelector("a")).toBeNull();
    expect(html).not.toContain("RAWHTMLMARKER");
  });

  it("keeps later labels after many incomplete comments without timing assumptions", () => {
    const content = Array.from({ length: 128 }, (_, index) => `Noun${index}: <!-- unfinished`).join("\n");
    const document = parsePreview(renderMarkdownPreview(content, { isDictionary: true }));

    expect(document.querySelectorAll("p")).toHaveLength(128);
    expect([...document.querySelectorAll("strong")].map((label) => label.textContent)).toEqual(
      Array.from({ length: 128 }, (_, index) => `Noun${index}`),
    );
  });

  it("escapes raw HTML in Markdown-disabled and raw-text fallback paths", () => {
    const content = "<button onclick='alert(1)'>فارسی</button>\n<img src=x onerror=alert(1)>";
    const disabledHtml = renderMarkdownPreview(content, { enableMarkdown: false });

    expect(parsePreview(disabledHtml).body.textContent).toContain("<button onclick='alert(1)'>فارسی</button>");
    expect(parsePreview(disabledHtml).body.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(parsePreview(disabledHtml).body.querySelector("button, img")).toBeNull();

    vi.spyOn(marked, "parse").mockImplementation(() => {
      throw new Error("parser failed");
    });
    const errorHtml = renderMarkdownPreview(content);
    expect(parsePreview(errorHtml).body.textContent).toContain("<button onclick='alert(1)'>فارسی</button>");
    expect(parsePreview(errorHtml).body.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(parsePreview(errorHtml).body.querySelector("button, img")).toBeNull();
  });

  it("keeps the legacy parser's empty-result fallback safe", () => {
    const legacyRender = vi.spyOn(SimpleMarkdown, "render").mockReturnValue("");
    const content = "Noun: </input>";
    const html = renderMarkdownPreview(content, { isDictionary: true });
    const document = parsePreview(html);

    expect(legacyRender).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain(content);
    expect(document.body.querySelector("input")).toBeNull();
    expect(document.body.querySelector("strong")?.textContent).toBeUndefined();
  });

  it("keeps malicious HTML inert and preserves DOMPurify sanitization", () => {
    const html = renderMarkdownPreview("<img src=x onerror=alert(1)><script>alert(1)</script>");
    const document = parsePreview(html);

    expect(document.body.querySelector("img, script")).toBeNull();
    expect(document.body.textContent).toContain("<script>alert(1)</script>");
    expect(document.body.querySelector("[onerror]")).toBeNull();
    expect(DOMPurify.sanitize("<img src=x onerror=alert(1)>")).not.toContain("onerror");
  });
});
