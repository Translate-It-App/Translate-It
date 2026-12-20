import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import { SimpleMarkdown } from "@/shared/utils/text/markdown.js";

const LEGACY_PLAIN_LABEL_RE = /^[^:*#>`\-\s][^:]{0,80}:\s+\S+/;
const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const NON_RTL_STRONG_CHAR_RE = /[a-zA-Z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/g;

const countMatches = (text, regex) => (text.match(regex) || []).length;
const escapeHtmlDelimiters = (text) => text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeRawHtmlToken = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const MARKER_START = "\uE000";
const MARKER_END = "\uE001";

const createRawHtmlScanner = (content) => {
  const commentEnds = [];
  for (let index = 0; index < content.length - 2; index++) {
    if (content.startsWith("-->", index)) {
      commentEnds.push(index + 3);
      index += 2;
    }
  }

  let commentIndex = 0;
  return (start) => {
    if (content.startsWith("<!--", start)) {
      while (commentIndex < commentEnds.length && commentEnds[commentIndex] < start + 4) commentIndex++;
      if (commentIndex < commentEnds.length) return commentEnds[commentIndex];

      for (let index = start; index < content.length; index++) {
        if (content[index] === "\n" || content[index] === "\r") return index;
      }
      return content.length;
    }

    let index = start + 1;
    if (content[index] === "/") index++;
    if (!/[a-z]/i.test(content[index] || "")) return -1;

    let quote = "";
    for (; index < content.length; index++) {
      const character = content[index];
      if (character === "\n" || character === "\r") {
        const multilineEnd = findMultilineTagEnd(content, index, quote);
        return multilineEnd < 0 ? index : multilineEnd;
      }
      if (quote) {
        if (character === quote) quote = "";
      } else if (character === "`") {
        return index;
      } else if (character === "\"" || character === "'") {
        quote = character;
      } else if (character === ">") {
        return index + 1;
      }
    }

    return content.length;
  };
};

const findMultilineTagEnd = (content, newlineIndex, quote) => {
  let activeQuote = quote;
  let lineStart = newlineIndex + 1;
  if (content[newlineIndex] === "\r" && content[lineStart] === "\n") lineStart++;

  while (lineStart < content.length) {
    const indentStart = lineStart;
    while (content[lineStart] === " " || content[lineStart] === "\t") lineStart++;
    const isIndented = lineStart > indentStart;

    let lineEnd = lineStart;
    while (lineEnd < content.length && content[lineEnd] !== "\n" && content[lineEnd] !== "\r") lineEnd++;
    if (lineStart === lineEnd) return -1;

    const isClosingTag = content.startsWith(">", lineStart) || content.startsWith("/>", lineStart);
    const hasAttributeAssignment = content.slice(lineStart, lineEnd).includes("=");
    const isBooleanAttribute = isIndented && /^[a-z][\w:-]*(?:[ \t]+[a-z][\w:-]*)*[ \t]*$/i.test(
      content.slice(lineStart, lineEnd),
    );
    if (activeQuote && !isIndented) return -1;
    if (!isClosingTag && !hasAttributeAssignment && !isBooleanAttribute && !activeQuote) return -1;

    for (let cursor = lineStart; cursor < lineEnd; cursor++) {
      const character = content[cursor];
      if (character === "<") return -1;
      if (activeQuote) {
        if (character === activeQuote) activeQuote = "";
      } else if (character === "\"" || character === "'") {
        activeQuote = character;
      } else if (character === ">") {
        return cursor + 1;
      }
    }

    if (lineEnd === content.length) return -1;
    lineStart = lineEnd + 1;
    if (content[lineEnd] === "\r" && content[lineStart] === "\n") lineStart++;
  }
  return -1;
};

const transformRawHtmlTokens = (content, transformText, transformHtml) => {
  const parts = [];
  const findTokenEnd = createRawHtmlScanner(content);
  let sourceIndex = 0;
  for (let index = 0; index < content.length;) {
    if (content[index] !== "<") {
      index++;
      continue;
    }

    const tokenEnd = findTokenEnd(index);
    if (tokenEnd < 0) {
      index++;
      continue;
    }

    parts.push(transformText(content.slice(sourceIndex, index)));
    parts.push(transformHtml(content.slice(index, tokenEnd)));
    index = tokenEnd;
    sourceIndex = tokenEnd;
  }
  parts.push(transformText(content.slice(sourceIndex)));
  return parts.join("");
};

const escapeRawHtmlForText = (content) => transformRawHtmlTokens(
  content,
  escapeHtmlDelimiters,
  escapeRawHtmlToken,
);

const preserveRawHtmlForLegacy = (content) => {
  const preservedTokens = [];
  const addMarker = (literal) => {
    const marker = `${MARKER_START}${String(preservedTokens.length).padStart(10, "0")}${MARKER_END}`;
    preservedTokens.push(literal);
    return marker;
  };
  let lineHasContent = false;
  const protectText = (text) => {
    const parts = [];
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (character === MARKER_START) {
        parts.push(text.slice(start, index), MARKER_START + MARKER_START);
        start = index + 1;
        lineHasContent = true;
      } else if (character === ">" && (lineHasContent || !/\s/.test(text[index + 1] || ""))) {
        parts.push(text.slice(start, index), addMarker(character));
        start = index + 1;
        lineHasContent = true;
      } else if (character === "\n" || character === "\r") {
        lineHasContent = false;
      } else if (!/\s/.test(character)) {
        lineHasContent = true;
      }
    }
    parts.push(text.slice(start));
    return parts.join("");
  };
  const preserveHtml = (html) => {
    for (const character of html) {
      if (character === "\n" || character === "\r") lineHasContent = false;
      else if (!/\s/.test(character)) lineHasContent = true;
    }
    return addMarker(html);
  };
  const markdown = transformRawHtmlTokens(content, protectText, preserveHtml);
  const markerPattern = new RegExp(`${MARKER_START}${MARKER_START}|${MARKER_START}(\\d{10})${MARKER_END}`, "g");
  const restoreMarkers = (text) => text.replace(
    markerPattern,
    (marker, index) => index === undefined ? MARKER_START : preservedTokens[Number(index)] ?? marker,
  );

  return {
    markdown,
    restore(element) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        walker.currentNode.textContent = restoreMarkers(walker.currentNode.textContent);
      }
      element.querySelectorAll("a[href]").forEach((link) => {
        link.setAttribute("href", restoreMarkers(link.getAttribute("href")));
      });
    },
  };
};

const detectBlockDirection = (text, fallbackDir = "ltr") => {
  if (!text || typeof text !== "string") {
    return fallbackDir;
  }

  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return fallbackDir;
  }

  const labelSeparatorIndex = normalized.indexOf(":");
  const hasLabelShape = labelSeparatorIndex > -1 && !normalized.includes("://");
  const candidateText = hasLabelShape
    ? normalized.slice(labelSeparatorIndex + 1).trim() || normalized
    : normalized;

  const rtlCount = countMatches(candidateText, RTL_CHAR_RE);
  const ltrCount = countMatches(candidateText, NON_RTL_STRONG_CHAR_RE);

  if (rtlCount === 0 && ltrCount === 0) {
    return fallbackDir;
  }

  if (hasLabelShape && candidateText !== normalized) {
    if (ltrCount > rtlCount) return "ltr";
    if (rtlCount > ltrCount) return "rtl";
    return fallbackDir;
  }

  if (ltrCount === 0) return "rtl";
  if (rtlCount === 0) return "ltr";

  if (ltrCount > rtlCount && (ltrCount - rtlCount >= 2 || ltrCount >= rtlCount * 1.5)) {
    return "ltr";
  }

  if (rtlCount > ltrCount && (rtlCount - ltrCount >= 2 || rtlCount >= ltrCount * 1.5)) {
    return "rtl";
  }

  if (/^[\u0590-\u08FF]/.test(normalized)) {
    return fallbackDir;
  }

  if (/^[A-Za-z\u00C0-\u024F]/.test(normalized)) {
    return "ltr";
  }

  return fallbackDir;
};

const applyBlockDirection = (element, fallbackDir) => {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) {
    return;
  }

  const direction = detectBlockDirection(element.textContent || "", fallbackDir);
  element.setAttribute("dir", direction);
};

const normalizeRenderedHtml = (html, wrapWithSimpleMarkdown = false, fallbackDir = "ltr") => {
  if (!html || typeof html !== "string") {
    return "";
  }

  const sanitizedHtml = DOMPurify.sanitize(html);
  if (!sanitizedHtml) {
    return "";
  }

  const parsedDocument = new DOMParser().parseFromString(
    wrapWithSimpleMarkdown
      ? `<div class="simple-markdown">${sanitizedHtml}</div>`
      : sanitizedHtml,
    "text/html",
  );

  const root = parsedDocument.querySelector(".simple-markdown")
    || parsedDocument.body.firstElementChild
    || parsedDocument.body;

  if (!root) {
    return "";
  }

  root.querySelectorAll("p").forEach((paragraph) => {
    const nextElement = paragraph.nextElementSibling;
    const isLabelParagraph = (
      paragraph.textContent?.trim().endsWith(":") &&
      paragraph.querySelector("strong") &&
      nextElement &&
      ["UL", "OL"].includes(nextElement.tagName)
    );

    if (!isLabelParagraph) {
      return;
    }

    const group = document.createElement("div");
    group.className = "md-label-list-group";
    paragraph.classList.add("md-label-paragraph");
    nextElement.classList.add("md-label-list");

    Array.from(nextElement.childNodes).forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) {
        node.remove();
      }
    });

    paragraph.parentNode.insertBefore(group, paragraph);
    group.appendChild(paragraph);
    group.appendChild(nextElement);
  });

  root
    .querySelectorAll("p, h1, h2, h3, h4, h5, h6, blockquote, pre, ul, ol, li, .md-label-list-group, .md-label-paragraph, .md-label-list")
    .forEach((element) => {
      applyBlockDirection(element, fallbackDir);
    });

  const dictionaryLabelBreaks = Array.from(root.querySelectorAll("br.dictionary-label-break"));
  const parents = new Set(dictionaryLabelBreaks.map((lineBreak) => lineBreak.parentNode));
  for (const parent of parents) {
    let firstNode = parent.firstChild;
    const wrapLine = (endNode) => {
      if (!firstNode || firstNode === endNode) return;
      const line = document.createElement("span");
      line.setAttribute("dir", "auto");
      parent.insertBefore(line, firstNode);
      let node = firstNode;
      while (node && node !== endNode) {
        const nextNode = node.nextSibling;
        line.appendChild(node);
        node = nextNode;
      }
    };

    dictionaryLabelBreaks
      .filter((lineBreak) => lineBreak.parentNode === parent)
      .forEach((lineBreak) => {
        wrapLine(lineBreak);
        firstNode = lineBreak.nextSibling;
      });
    wrapLine(null);
  }

  root.querySelectorAll("a").forEach((link) => {
    const href = (link.getAttribute("href") || "").trim();

    if (!/^https?:\/\//i.test(href)) {
      const textNode = document.createTextNode(link.textContent || "");
      link.replaceWith(textNode);
      return;
    }

    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  });

  if (root.classList && !root.classList.contains("simple-markdown")) {
    root.classList.add("simple-markdown");
  }

  const renderedHtml = root === parsedDocument.body
    ? parsedDocument.body.innerHTML
    : root.outerHTML;

  return DOMPurify.sanitize(renderedHtml, {
    ADD_ATTR: ["target", "rel"],
  });
};

export function renderMarkdownPreview(content, options = {}) {
  const {
    fallbackDir = "ltr",
    isDictionary = false,
    enableMarkdown = true,
  } = options;

  if (!content || typeof content !== "string") {
    return "";
  }

  if (enableMarkdown) {
    try {
      if (shouldUseLegacySimpleMarkdown(content, isDictionary)) {
        const legacyContent = preserveRawHtmlForLegacy(content);
        const markdownElement = SimpleMarkdown.render(legacyContent.markdown, fallbackDir, {
          enableLabelFormatting: isDictionary,
        });

        if (markdownElement) {
          legacyContent.restore(markdownElement);
          return normalizeRenderedHtml(markdownElement.outerHTML, false, fallbackDir);
        }

        return normalizeRenderedHtml(escapeRawHtmlForText(content).replace(/\n/g, "<br>"), true, fallbackDir);
      }

      const renderer = new Renderer();
      renderer.html = ({ text }) => escapeRawHtmlToken(text);
      renderer.br = (token) => token.dictionaryLabelBreak
        ? '<br class="dictionary-label-break">'
        : "<br>\n";
      const markedHtml = marked.parse(content, {
        gfm: true,
        breaks: false,
        mangle: false,
        renderer,
        walkTokens: isDictionary ? addDictionaryLabelBreaks : undefined,
      });

      return normalizeRenderedHtml(markedHtml, true, fallbackDir);
    } catch {
      return normalizeRenderedHtml(escapeRawHtmlForText(content).replace(/\n/g, "<br>"), true, fallbackDir);
    }
  }

  return normalizeRenderedHtml(escapeRawHtmlForText(content).replace(/\n/g, "<br>"), true, fallbackDir);
}

function addDictionaryLabelBreaks(token) {
  if (token.type !== "paragraph" || !token.tokens?.length) {
    return;
  }

  const lines = token.text.split("\n");
  const labelLine = /^\*\*[^*\n]+?\*\*\s*:|^\*\*[^*\n]+?:\*\*/;
  const breakAfterLines = new Set(
    lines.slice(0, -1).flatMap((line, index) =>
      labelLine.test(line) && labelLine.test(lines[index + 1]) ? [index] : []),
  );
  let lineIndex = 0;

  for (let index = 0; index < token.tokens.length; index += 1) {
    const current = token.tokens[index];
    const newlines = (current.raw?.match(/\n/g) || []).length;

    if (current.type === "text") {
      if (
        newlines > 0 &&
        current.text.endsWith("\n") &&
        breakAfterLines.has(lineIndex + newlines - 1) &&
        token.tokens[index + 1]?.type === "strong"
      ) {
        current.text = current.text.slice(0, -1);
        current.raw = current.raw.slice(0, -1);
        token.tokens.splice(index + 1, 0, { type: "br", dictionaryLabelBreak: true });
        index += 1;
      }
    }

    lineIndex += newlines;
  }
}

function shouldUseLegacySimpleMarkdown(content, isDictionary) {
  const normalized = content.trim();
  if (!normalized) {
    return false;
  }

  const lines = normalized.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    return false;
  }

  if (lines.length === 1) {
    const line = lines[0];

    const oneLineLabelMatch = line.match(/^(.*?)\*\*.*?\*\*.*:(?!\/\/)/);
    if (oneLineLabelMatch && oneLineLabelMatch[1].trim().length > 0) {
      return true;
    }

    const boldLabelMatches = line.match(/\*\*[^*]+?\*\*/g) || [];
    if (boldLabelMatches.length > 1 && line.includes(':')) {
      return true;
    }

    if (isDictionary && !line.includes('**') && LEGACY_PLAIN_LABEL_RE.test(line)) {
      return true;
    }

    return false;
  }

  if (isDictionary && !normalized.includes('**')) {
    return lines.some((line) => LEGACY_PLAIN_LABEL_RE.test(line));
  }

  return false;
}
