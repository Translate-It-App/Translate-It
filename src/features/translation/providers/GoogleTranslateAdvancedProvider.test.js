import { describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/google-advanced-bank.json";
import capturedResponse from "./fixtures/google-advanced-bank.network-response.txt?raw";
import capturedUnframedResponse from "./fixtures/google-advanced-bank-unframed.network-response.txt?raw";
import page25BoundaryFixture from "./fixtures/google-advanced-page-25-row-boundary.json";
import readmeBoundaryFixture from "./fixtures/google-advanced-row-boundary.json";
import { GoogleTranslateAdvancedProvider, MODEL_ADVANCED, parseRpcResponse, reconstruct } from "./GoogleTranslateAdvancedProvider.js";
import { ErrorTypes } from "@/shared/error-management/ErrorTypes.js";
import { ProviderNames } from "./ProviderConstants.js";

vi.mock("@/shared/logging/logger.js", () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), init: vi.fn(), operation: vi.fn(), performance: vi.fn() }),
}));
vi.mock("@/shared/config/config.js", async importOriginal => ({
  ...await importOriginal(),
  getProviderOptimizationLevelAsync: vi.fn(() => Promise.resolve(3)),
}));
vi.mock("@/utils/i18n/i18n.js", () => ({ getTranslationString: vi.fn(key => Promise.resolve(key)) }));

function framedResponse(payload, rpcId = "MkEWBc") {
  const json = JSON.stringify([["wrb.fr", rpcId, JSON.stringify(payload), null, null, null, "generic"]]);
  return `)]}'\n${new TextEncoder().encode(json).length}\n${json}`;
}

describe("Google Translate Advanced RPC", () => {
  it("has an independent traditional provider identity", () => {
    const provider = new GoogleTranslateAdvancedProvider();
    expect(provider.providerName).toBe(ProviderNames.GOOGLE_TRANSLATE_ADVANCED);
    expect(GoogleTranslateAdvancedProvider.supportsDictionary).toBe(false);
    expect(MODEL_ADVANCED).toBe(1);
  });

  it("parses a sanitized captured MkEWBc response", () => {
    expect(parseRpcResponse(framedResponse(fixture.payload)).detectedLanguage).toBe("en");
    expect(() => parseRpcResponse(framedResponse(fixture.payload, "otherRpc"))).toThrow(
      expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }),
    );
    expect(() => parseRpcResponse(")]}'\n2\n[]")).toThrow(
      expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }),
    );
  });

  it("parses the sanitized captured response with its original XSSI and byte-length framing", () => {
    expect(parseRpcResponse(capturedResponse).detectedLanguage).toBe("en");
  });

  it("parses a sanitized captured XSSI-prefixed unframed response", () => {
    expect(parseRpcResponse(capturedUnframedResponse).detectedLanguage).toBe("en");
  });

  it("returns a single translation and records valid detected-language metadata", async () => {
    const provider = new GoogleTranslateAdvancedProvider();
    vi.spyOn(provider, "_executeApiCall").mockImplementation(async options => options.extractResponse({
      text: async () => capturedUnframedResponse,
    }));
    const providerMetadataRef = { metadata: {} };

    const result = await provider._translateChunk(["bank"], "en", "fr", "page", null, 0, 1, 0, 1, {
      providerMetadataRef,
    });

    expect(result).toBe("banque");
    expect(providerMetadataRef.metadata.detectedLanguage).toBe("en");
  });

  it("reconstructs ordered delimiter-separated translations and rejects echo drift", () => {
    expect(reconstruct(["A", "B"], [{ source: "A\n[[---]]\nB", translated: "الف\n[[---]]\nب" }]))
      .toEqual(["الف", "ب"]);
    expect(() => reconstruct(["A", "B"], [{ source: "B\n[[---]]\nA", translated: "ب\n[[---]]\nالف" }]))
      .toThrow(expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }));
  });

  it("reconstructs the archived mixed-script Google batch with delimiter whitespace variation", () => {
    const sources = [
      "這是一個用於測試翻譯的繁體中文句子。它描述了如何翻譯網站上的內容，並且應該保留句子的原意。 10.",
      "這是一個用於測試翻譯的繁體中文句子。它描述了如何翻譯網站上的內容，並且應該保留句子的原意。 11.",
      "这是一个用于测试翻译的简体中文句子。它描述了如何翻译网站上的内容，并且应该保留句子的原意。 12.",
    ];
    const translations = [
      "این یک جمله چینی سنتی است که برای آزمایش ترجمه استفاده می شود. 10.",
      "این یک جمله چینی سنتی است که برای آزمایش ترجمه استفاده می شود. 11.",
      "این یک جمله چینی ساده شده است که برای تست ترجمه استفاده می شود. 12.",
    ];

    expect(reconstruct(sources, [{
      source: sources.join("\n[[---]]\n"),
      translated: `${translations[0]} [[---]]\n${translations[1]} [[---]]\n${translations[2]}`,
    }])).toEqual([`${translations[0]} `, `${translations[1]} `, translations[2]]);
  });

  it("keeps a mixed English/French batch targeted to a different language", async () => {
    const provider = new GoogleTranslateAdvancedProvider();
    let request;
    vi.spyOn(provider, "_executeApiCall").mockImplementation(async options => {
      request = options;
      return { translatedText: ["こんにちは", "ごきげんよう"] };
    });

    const result = await provider._translateChunk(["Hello", "Bonjour"], "auto", "ja", "page", null, 0, 2, 0, 1, {});

    expect(result).toEqual(["こんにちは", "ごきげんよう"]);
    const envelope = JSON.parse(new URLSearchParams(request.fetchOptions.body).get("f.req"));
    expect(JSON.parse(envelope[0][0][1])[0]).toEqual([
      "Hello\n[[---]]\nBonjour", "auto", "ja", MODEL_ADVANCED, null, 1,
    ]);
  });

  it("reconstructs a 12-item response collapsed into three rows", () => {
    const sources = Array.from({ length: 12 }, (_, index) => `item ${index + 1}`);
    const translations = Array.from({ length: 12 }, (_, index) => `translation ${index + 1}`);
    const delimiter = "\n[[---]]\n";
    const rows = [0, 4, 8].map(start => {
      const end = start + 4;
      const source = sources.slice(start, end).join(delimiter);
      const translated = translations.slice(start, end).join(delimiter);
      return {
        source: source + (end < sources.length ? delimiter : ""),
        translated: translated + (end < sources.length ? delimiter : ""),
      };
    });

    expect(reconstruct(sources, rows)).toEqual(translations);
  });

  it("reconstructs the sanitized 25-item capture when Google omits whitespace at a source row join", () => {
    expect(page25BoundaryFixture.sourceTexts).toHaveLength(25);
    expect(page25BoundaryFixture.rows).toHaveLength(50);
    expect(reconstruct(page25BoundaryFixture.sourceTexts, page25BoundaryFixture.rows))
      .toEqual(page25BoundaryFixture.expectedTranslations);
  });

  it("restores only evidenced sentence spaces at verified row joins", () => {
    expect(reconstruct([readmeBoundaryFixture.source], readmeBoundaryFixture.rows, "fa"))
      .toEqual([readmeBoundaryFixture.expected]);
    const source = "philosophy. Designed to stay lightweight.";
    const rows = [
      { source: "philosophy.", translated: "\nفلسفه" },
      { source: " Designed to stay lightweight.", translated: "طراحی شده" },
    ];
    expect(reconstruct([source], rows, "fa")).toEqual(["\nفلسفه طراحی شده"]);
    expect(reconstruct([` ${source}`], rows, "fa")).toEqual(["\nفلسفه طراحی شده"]);
    expect(reconstruct(["The idea. It works."], [
      { source: "The idea.", translated: "The idea." },
      { source: " It works.", translated: "It works." },
    ], "en")).toEqual(["The idea. It works."]);
    expect(reconstruct([source], rows, "ja")).toEqual(["\nفلسفهطراحی شده"]);
    expect(reconstruct([source], rows, "zh-cn")).toEqual(["\nفلسفهطراحی شده"]);
    expect(reconstruct([source], rows, "th")).toEqual(["\nفلسفهطراحی شده"]);
    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "Done.  " },
      { source: " Next.", translated: "Next." },
    ], "en")).toEqual(["Done.  Next."]);
    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "Done.\n" },
      { source: " Next.", translated: "\nNext." },
    ], "en")).toEqual(["Done.\n\nNext."]);
    expect(reconstruct(["Done. Next.", "Else."], [
      { source: "Done.", translated: "Done.  " },
      { source: " Next.", translated: "Next." },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "Else.", translated: "Else." },
    ], "en")).toEqual(["Done.  Next.", "Else."]);
    expect(reconstruct([" philosophy. Designed to stay lightweight.", "Next."], [
      { source: "philosophy.", translated: "\nفلسفه" },
      { source: "Designed to stay lightweight.", translated: "طراحی شده" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "Next.", translated: "بعدی" },
    ], "fa")).toEqual(["\nفلسفه طراحی شده", "بعدی"]);

    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "انجام شد. " },
      { source: " Next.", translated: " بعدی." },
    ], "fa")).toEqual(["انجام شد.  بعدی."]);
    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "انجام شد." },
      { source: " Next.", translated: "\nبعدی." },
    ], "fa")).toEqual(["انجام شد.\nبعدی."]);
    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "کلمه\u200c" },
      { source: " Next.", translated: "ها" },
    ], "fa")).toEqual(["کلمه\u200cها"]);
    expect(reconstruct(["Done. Next."], [
      { source: "Done.", translated: "word\u200d" },
      { source: " Next.", translated: "\u0301word" },
    ], "fa")).toEqual(["word\u200d\u0301word"]);
    expect(reconstruct(["Done, next."], [
      { source: "Done,", translated: "انجام" },
      { source: " next.", translated: "بعدی" },
    ], "fa")).toEqual(["انجامبعدی"]);
  });

  it("aligns sentence-boundary evidence across cumulative omitted source whitespace", () => {
    const sentenceRows = [
      { source: "A.", translated: "One." },
      { source: "B.", translated: "Two." },
      { source: "C.", translated: "Three." },
    ];
    expect(reconstruct(["A. B. C."], sentenceRows, "en")).toEqual(["One. Two. Three."]);
    expect(reconstruct(["A. B. C.", "Other."], [
      ...sentenceRows,
      { source: "[[---]]", translated: "[[---]]" },
      { source: "Other.", translated: "Other." },
    ], "en")).toEqual(["One. Two. Three.", "Other."]);

    const nonBoundaryRows = [
      { source: "X", translated: "X" },
      { source: "Y", translated: "Y" },
      { source: "A. B", translated: "A. B" },
      { source: "C", translated: "C" },
    ];
    expect(reconstruct(["X Y A. BC"], nonBoundaryRows, "en")).toEqual(["XYA. BC"]);
    expect(reconstruct(["X Y A. BC", "Other."], [
      ...nonBoundaryRows,
      { source: "[[---]]", translated: "[[---]]" },
      { source: "Other.", translated: "Other." },
    ], "en")).toEqual(["XYA. BC", "Other."]);
  });

  it("accepts only expected source whitespace omitted at an actual row join", () => {
    expect(reconstruct(["A B", "C"], [
      { source: "A", translated: "a" },
      { source: "B", translated: "b" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "C", translated: "c" },
    ])).toEqual(["ab", "c"]);
    expect(reconstruct([" A", "C"], [
      { source: "", translated: "" },
      { source: "A", translated: "a" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "C", translated: "c" },
    ])).toEqual(["a", "c"]);

    const invalid = [
      [["A B", "C"], [
        { source: "AB", translated: "ab" },
        { source: "[[---]]", translated: "[[---]]" },
        { source: "C", translated: "c" },
      ]],
      [["A B", "C"], [
        { source: "A", translated: "a" },
        { source: "X", translated: "b" },
        { source: "[[---]]", translated: "[[---]]" },
        { source: "C", translated: "c" },
      ]],
      [["A B", "C"], [
        { source: "B", translated: "b" },
        { source: "A", translated: "a" },
        { source: "[[---]]", translated: "[[---]]" },
        { source: "C", translated: "c" },
      ]],
      [["A B", "C"], [
        { source: "A", translated: "a" },
        { source: "B", translated: "b" },
        { source: "C", translated: "c" },
      ]],
    ];
    for (const [sources, rows] of invalid) {
      expect(() => reconstruct(sources, rows)).toThrow(
        expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }),
      );
    }
  });

  it("preserves normalized echo variations while tracking omitted whitespace at row joins", () => {
    expect(reconstruct(["A B", "C"], [
      { source: "A", translated: "a" },
      { source: "B\n[[---]]\nC", translated: "b\n[[---]]\nc" },
    ])).toEqual(["ab", "c"]);
    expect(reconstruct(["A B C", "D"], [
      { source: "A", translated: "a" },
      { source: "B  C", translated: "b  c" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "D", translated: "d" },
    ])).toEqual(["ab c", "d"]);
  });

  it("reconstructs separate item rows and interstitial structural delimiter rows", () => {
    expect(reconstruct(["A", "B"], [
      { source: "A", translated: "الف" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "B", translated: "ب" },
    ])).toEqual(["الف", "ب"]);
    expect(reconstruct(["A", "B"], [
      { source: "A", translated: "A" },
      { source: "B", translated: "ب" },
    ])).toEqual(["A", "ب"]);
  });

  it("rejects structural delimiters formed across raw response row boundaries", () => {
    expect(() => reconstruct(["AB", "C"], [
      { source: "A", translated: "foo[[" },
      { source: "B", translated: "---]]bar" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "C", translated: "c" },
    ])).toThrow(expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }));
  });

  it("preserves an empty source slot across consecutive structural delimiter rows", () => {
    expect(reconstruct(["A", "", "B"], [
      { source: "A", translated: "الف" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "[[---]]", translated: "[[---]]" },
      { source: "B", translated: "ب" },
    ])).toEqual(["الف", "", "ب"]);
  });

  it("rejects delimiter ownership violations, structural content, and translated empty spans", () => {
    const invalid = [
      [["A", "B"], [
        { source: "A\n[[---]]\n", translated: "الف" },
        { source: "B", translated: "ب\n[[---]]\nج" },
      ]],
      [["A", "B"], [
        { source: "A", translated: "الف" },
        { source: "[[---]]", translated: "[[---]]extra" },
        { source: "B", translated: "ب" },
      ]],
      [["A", "B"], [
        { source: "A", translated: "الف" },
        { source: "", translated: "leak" },
        { source: "B", translated: "ب" },
      ]],
      [["A", "B"], [
        { source: "A", translated: "الف[[---]]ب" },
        { source: "B", translated: "ج" },
      ]],
      [["A"], [
        { source: "A", translated: "الف" },
        { source: "", translated: "اضافی" },
      ]],
    ];
    for (const [sources, rows] of invalid) {
      expect(() => reconstruct(sources, rows)).toThrow(
        expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }),
      );
    }
  });

  it("preserves literal delimiters in a single-item response", () => {
    expect(reconstruct(["literal [[---]] source"], [
      { source: "literal [[---]] source", translated: "literal [[---]] translation" },
    ])).toEqual(["literal [[---]] translation"]);
  });

  it("keeps multiline content and translation whitespace around item boundaries", () => {
    expect(reconstruct(["first\nline", " second "], [
      { source: "first\nline\n[[---]]\n second ", translated: "first translated\nline \n[[---]]\n second translated " },
    ])).toEqual(["first translated\nline ", " second translated "]);
  });

  it.each([
    ["reordered echoes", ["A", "B"], [{ source: "B", translated: "ب" }, { source: "A", translated: "الف" }]],
    ["altered delimiter", ["A", "B"], [{ source: "A\n[[---]]\nB", translated: "الف\n[[--]]\nب" }]],
    ["missing delimiter", ["A", "B"], [{ source: "A\n[[---]]\nB", translated: "الف ب" }]],
    ["literal delimiter collision", ["A[[---]]", "B"], [{ source: "A[[---]]\n[[---]]\nB", translated: "الف\n[[---]]\nب" }]],
    ["unowned structural row", ["A", "B"], [{ source: "A", translated: "الف" }, { source: "[[---]]", translated: "extra" }, { source: "B", translated: "ب" }]],
  ])("rejects %s", (_label, sources, rows) => {
    expect(() => reconstruct(sources, rows)).toThrow(
      expect.objectContaining({ type: ErrorTypes.API_RESPONSE_INVALID }),
    );
  });

  it("sends an anonymous Advanced RPC request with the observed envelope", async () => {
    const provider = new GoogleTranslateAdvancedProvider();
    let request;
    vi.spyOn(provider, "_executeApiCall").mockImplementation(async options => {
      request = options;
      return options.extractResponse({
        text: async () => framedResponse(fixture.payload),
      });
    });
    await provider._translateChunk(["bank"], "en", "fr", "page", null, 0, 1, 0, 1, {});

    expect(request.fetchOptions.credentials).toBe("omit");
    const form = new URLSearchParams(request.fetchOptions.body);
    const envelope = JSON.parse(form.get("f.req"));
    expect(request.url).toBe("https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=MkEWBc");
    expect(envelope[0][0][0]).toBe("MkEWBc");
    expect(JSON.parse(envelope[0][0][1])[0]).toEqual(["bank", "en", "fr", MODEL_ADVANCED, null, 1]);
  });

  it("propagates request cancellation without converting it into a response error", async () => {
    const provider = new GoogleTranslateAdvancedProvider();
    const cancellation = Object.assign(new Error("cancelled"), { name: "AbortError" });
    vi.spyOn(provider, "_executeApiCall").mockRejectedValue(cancellation);
    await expect(provider._translateChunk(["bank"], "en", "fr", "page", null, 0, 1, 0, 1, {}))
      .rejects.toBe(cancellation);
  });

  it("sends AUTO natively without changing the target language", async () => {
    const provider = new GoogleTranslateAdvancedProvider();
    let request;
    vi.spyOn(provider, "_executeApiCall").mockImplementation(async options => {
      request = options;
      return options.extractResponse({ text: async () => framedResponse(fixture.payload) });
    });
    await provider._translateChunk(["bank"], "auto", "fr", "page", null, 0, 1, 0, 1, {});
    const envelope = JSON.parse(new URLSearchParams(request.fetchOptions.body).get("f.req"));
    expect(JSON.parse(envelope[0][0][1])[0]).toEqual(["bank", "auto", "fr", MODEL_ADVANCED, null, 1]);
  });
});
