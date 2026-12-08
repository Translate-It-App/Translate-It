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
