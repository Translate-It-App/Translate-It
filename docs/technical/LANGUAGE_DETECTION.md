# Language Detection & Direction System

## Overview

The **Language Detection System** is a centralized layer for identifying a likely language and text direction (RTL/LTR). In Auto mode, it uses `browser.i18n.detectLanguage()` first, validates only the primary returned code, and retains the browser's reliability signal. Script-compatible Language Detection Preferences are low-confidence advisory metadata when native detection is absent or unreliable. If no compatible preference is available, a usable but unreliable native candidate still remains low-confidence metadata. Neither weak candidates nor preferences resolve a translation's source language.

**Single Source of Truth**: `LanguageDetectionService.js`

The i18n lazy-loading layer is only a consumer of detection results. It does not maintain a separate detection policy or a second heuristic engine.

---

## Architecture & Flow

An explicit source bypasses AUTO source resolution. An eligible interactive request may still detect the input language solely to choose a bilingual direction. Each detection sends one sanitized sample to the browser API; only the primary code is normalized through the shared language catalog. A reliable, compatible native result may provide trusted source evidence. Otherwise, a compatible preference may be returned as a low-confidence fallback when the sample uses exactly one supported writing script. If no compatible preference exists, a usable but unreliable native candidate remains low-confidence metadata; if there is no usable candidate, the result is unknown.

The service has two separate responsibilities:
1. **Language identification**: browser-native detection with conservative validation and a preference fallback.
2. **Direction management**: RTL/LTR from an explicit code or Unicode directional-character analysis.

### Direction Detection Strategy
1.  **Language Match**: If an explicit language code is available (e.g., `fa`, `ar`), it is checked against the master `RTL_LANGUAGES` list in `languageConstants.js`.
2.  **Unicode Analysis**: If the language is `auto` or ambiguous, the system performs a character-by-character analysis using **Strong Directional Characters** (Unicode Bidirectional Algorithm principles).
3.  **Majority Voting**: For mixed content, a majority-voting algorithm (with an RTL bias) determines the final direction.

### Detection Flow
```
    AUTO source resolution or eligible interactive Bilingual decision?
           │ yes
           ▼
    sanitize internal V3 markers
           ▼
     browser.i18n.detectLanguage()
            │
            ├─ reliable, compatible primary ──▶ trusted native result
            │
            └─ otherwise
                 ├─ compatible preference ──▶ low confidence; interactive direction only
                 ├─ no preference, usable unreliable candidate ──▶ low-confidence native metadata; keep source AUTO
                 └─ no usable candidate ──▶ unknown; keep source AUTO
```

The service has no language-detection result cache, short/long text split, unique-character language guesses, or hard-coded language defaults. It does not interpret the native API's `percentage` as confidence. Distribution percentages only indicate possible mixed-language content. An unreliable but usable native candidate remains low-confidence metadata if no compatible preference supplies advisory metadata; neither is used for general AUTO source resolution. Clearly incompatible native script results are rejected using conservative script-family compatibility, not language-specific text heuristics. Unicode script recognition detects mixed writing systems, but native compatibility remains limited to the explicitly configured language-script mappings; script recognition does not imply that every language's valid writing systems are mapped.

### Interactive Bilingual Direction

For a capable provider and an enabled interaction, `LanguageSwappingService` may reverse an AUTO or ordinary explicit-source request when trusted detection or a script-compatible preference matches the requested target and the detection is not mixed. The same baseline applies to web and PDF floating selection windows, including manually selected language pairs. The trusted AUTO-only Dictionary exception still applies when ordinary Bilingual is off.

If that decision does not reverse, eligible AUTO text can use **dominant-language recovery** when detection or the input's script families indicate mixed language. The processed primary language must match the requested target, and at least 60% of the input's letters must belong to the supported target script(s), out of at least four letters. A positive native distribution favoring non-target languages blocks recovery. Positive finite percentages for codes that resolve to the same existing canonical code are summed as target evidence; non-target and unknown-code percentages remain in the distribution denominator. The existing 50% target-share veto is unchanged. With reliable primary detection and a usable, non-conflicting distribution, no second detection is needed. Otherwise recovery requires a reliable, non-mixed target match on the filtered dominant-script sample; without a usable changed sample it cannot recover. Primary, distribution, and secondary language comparisons use `getCanonicalCode()` aliases only; distinct regional/script variants are not generically collapsed. Equivalent sanitized samples reuse the primary result. There are no segment votes or separate preference votes; ordinary detection preferences, script families (including CJK), and the distinct reverse destination with English fallback are unchanged.

Recovery applies to Popup, Sidepanel, Field, web and PDF floating text selection, Mouse Hover, Screen Capture, and Mobile Translation. Mobile Translation is enabled by default and can be disabled with its per-mode setting. Both global and applicable mode settings and existing provider capability gates still apply. Explicit source, Dictionary (including upgrades and downgrades), Page, structured PDF, and Subtitle do not use recovery. Select Element has the separate structured-operation exception below.

For requests eligible for recovery, the sanitized full input is the primary sample for both ordinary direction decisions and recovery. One Bilingual settings decision controls both sampling and swapping. Ineligible requests retain their existing sampling, including the coordinator's 500 UTF-16 code-unit cap where it already applied. A native call already in flight may finish after cancellation or timeout, but cannot authorize or dispatch an obsolete translation. The recovered pair is used for provider execution, streaming, and results without modifying the request text, requested languages, detection provenance, or AUTO source trust. Stock mixed-language AI prompts remain forward-only **relative to the effective pair**; when reversal is not authorized the requested target remains effective.

Select Element structured translation permits trusted AUTO reversal and one narrow preference exception: Bilingual enabled globally and for Select Element, an adapter-eligible single extracted text node, exactly one original structured unit, a matching preference, and no mixed-language risk. The exception does not resolve AUTO or bypass first-batch sequencing.

Select Element additionally permits operation-level dominant-language recovery when the request is AUTO, global and Select Element Bilingual are enabled, the provider supports Bilingual, a distinct reverse destination exists, and the complete eligible detection input is at most **50,000 UTF-16 code units**. That input is built from the original extracted units accepted by the active V2 or V3 mode, in reading order; V3 source whitespace and logical block boundaries are preserved, while transport metadata and reconstruction markers are excluded. It is prepared before provider batching or fragmentation. V2's existing numeric/symbol-only exclusion and V3's existing inclusion behavior remain authoritative. The complete input is never clipped: over-budget selections keep the existing operation resolver behavior.

The Select Element recovery uses I-Full's existing full-input detection, canonical identity, script/native-distribution, reliability, secondary-detection, and reverse-destination rules. Success authorizes one concrete effective pair across the operation. It does not resolve trusted AUTO, clear mixed-language risk, change requested source/target or detection provenance, or authorize first-batch bypass. Without recovery, ordinary trusted reversal and the existing single-node preference exception remain unchanged. Structured PDF policy is unchanged; Page is forward-only regardless of persisted legacy settings. Unresolved AUTO in mixed or structured work remains unspecified in stock AI prompts, without substituting the configured source or English.

---

## Core Components

### 1. `LanguageDetectionService.js` (The Brain)
The central service for detection and direction requests. It manages:
- **`detect(text, options)`**: Main entry point for identifying the language code.
- **`detectDetailed(text, options)`**: Metadata-bearing detection result used by translation source resolution. Returns `language`, `confidence`, `provenance`, native `reliable`, and numeric `percentage` when supplied by the browser.
- **`isRTL(langCodeOrName)`**: Checks if a language code (or full name) is natively RTL using the master `RTL_LANGUAGES` set.
- **`getDirection(text, langCode)`**: The unified method to determine `rtl` or `ltr`. It intelligently combines language hints and content analysis.
- **Native detection**: Calls `browser.i18n.detectLanguage()` first in Auto mode and validates its normalized code against the language catalog.
- **Preference fallback**: Uses a configured language only when the writing script is compatible; the result remains low confidence.
- **V3 sample sanitation**: Removes canonical internal segment markers from the sample sent to native detection without changing translation payloads.

#### Detection Metadata Contract

`detectDetailed()` returns:

```js
{
  language: 'en' | null,
  confidence: 'high' | 'medium' | 'low' | 'unknown',
  provenance: 'statistical' | 'user-language' | 'unknown',
  reliable: boolean,
  percentage: number | null,
  mixedLanguage: boolean
}
```

`percentage` is exposed only when the browser supplies a finite number. It describes the portion of input attributed to the primary language; it is not a confidence score. `mixedLanguage` is true when either the native distribution reports multiple distinct languages with positive finite percentages or the sample contains incompatible script families. Han, Hiragana, and Katakana count as one CJK family; Hangul and Han count as compatible only for a reliable native Korean result. These script allowances never override mixed native-language distribution evidence, and preference compatibility still checks raw script families. Native percentages never determine confidence. Native `isReliable` is preserved in `reliable`: a reliable native result may be high confidence, while an unreliable candidate stays low confidence regardless of percentage. Preference fallbacks are also low-confidence advisory metadata. Unknown results return `language: null` and `provenance: 'unknown'`.

`detect()` remains the legacy single-pass projection and returns `result.language` as `string | null`. Existing callers do not need migration.

Provider-reported source-language metadata may be retained for display, but is not the operation's effective source language and does not change effective-language resolution or TTS behavior. The display metadata is synchronized across local UI state, the translation result, and session restoration; changing the selected source or replacing the source/result invalidates it so stale metadata cannot reappear after restoration. Explicit source selections are displayed as selected (including valid provider-specific variants such as `en-US`); detection-catalog restrictions apply only to provider-reported display metadata.

### Operation Source Resolution

Detection, operation source resolution, and scheduling are separate concerns.
`src/features/translation/core/OperationSourceLanguageResolver.js` builds one bounded representative sample, reuses one detailed detection result, and returns an explicit `canBypassSequentialGate` decision with a stable reason. For Select Element, Whole Page, and PDF page/block translation, only reliable native evidence may locally resolve an AUTO source; the single-node Select Element exception above may choose a candidate target without resolving AUTO or bypassing the gate. The separately authorized Select Element recovery carries a complete recovered pair alongside (not as) that decision: the pair governs first sequential batch, sibling batches, history execution, structured recovery, and result metadata, while AUTO trust and the sequential gate remain unchanged. Explicit sources bypass AUTO resolution. Mixed-language distribution or mixed-script operation evidence keeps trusted source AUTO and denies sequential-gate bypass; only a successful Select Element recovery may independently authorize its effective pair. That mixed-risk decision remains in force through structured-operation first-batch fallback, sibling batches, and parent recovery; in Whole Page mode, it is scoped to the affected batch rather than carried across unrelated batches.

For Whole Page AUTO batches, providers without the explicit `supportsPagePerItemAutoDetection` provider-manifest capability resolve source language per batch via `OperationSourceLanguageResolver` from that batch's bounded distributed sample, without session-level source locking or cross-batch inheritance. Reliable, non-mixed detections distinct from the requested target resolve concretely (forward-only); mixed, uncertain, unknown, insufficient-sample, same-as-target, or failed detections preserve AUTO for that batch, and `ProviderCoordinator` skips redundant re-detection for batches already evaluated by `UnifiedModeCoordinator`. A provider declaring `supportsPagePerItemAutoDetection` (currently Microsoft Edge and DeepL) bypasses local Page source resolution entirely for requested-AUTO Page batches, preserving AUTO and the requested target on each dispatch. DeepL Pro compatibility is assumed through the shared request/parser implementation and has not been live-verified. This is an explicit Page transport capability; `autoDetect` or `bulk` alone does not imply it. Provider-reported detection metadata remains display-only and never seeds source resolution. Explicit sources and other translation modes are unchanged. For Select Element and PDF, a structured fallback can reuse a complete effective pair, never a source-only or display detection result. Per-batch Page sampling evaluates a bounded sample of each batch rather than every item in the batch or unseen page content, so intra-batch mixed-language items outside the sample are not guaranteed to be identified.

#### Phase 2 Page Translation Same-Language Protection (`item-p4c-split`)

Before dispatching a Page Translation batch, `PageTranslationScheduler._executeBatchRequest()` evaluates each item with `shouldSkipSameLanguageItem()` (`src/features/page-translation/utils/PageTranslationSameLanguageGuard.js`) when the scheduler's requested source language is `AUTO_DETECT_VALUE` and a concrete target language is configured. Outgoing `PAGE_TRANSLATE_BATCH` requests always preserve `sourceLanguage: AUTO_DETECT_VALUE`.

- **Shared script mapping:** Reuses `LANGUAGE_SCRIPT_FAMILIES` exported from `LanguageDetectionService.js` without modifying shared detection behavior. A small documented `GUARD_SCRIPT_EXTRAS` delta covers languages not yet listed in `LANGUAGE_SCRIPT_FAMILIES` (`id`, `ms`, `nb`, `nn`, `ro`, `tl`, `fil`, `zh`, `zh-hans`, `zh-hant`, `be`), and Korean (`ko`) intentionally allows Hangul + Han.
- **Lifecycle accounting:** Skipped items settle with `state: 'skipped'`, increment `skippedCount` (propagated through `PageTranslationManager`, `MainFrameCoordinator`, `MainFrameAggregator`, background status fallback, `usePageTranslation`, `mobileStore`, `useContentAppPageTranslation`, `DesktopFabMenu`, `MobileFab`, and `PageTranslationView`), and never reach the provider. Progress and completion treat `processed = translated + failed + skipped`.
- **DOM & provider separation:** `PageTranslationBridge` leaves skipped DOM nodes untouched without `acceptedTranslation` or restorable-original tracking. Skipped counts remain distinct from accepted translations, failures, and provider-returned `isSkipped` responses. Session ownership and eligibility are revalidated after async detection so cancellations and replacement sessions never leak counts or dispatch stale items.
- **Scope & Phase 3 decision:** `item-p4c-split` is retained in production; neither block-context nor inline-run context corroboration is used. Phase 3 short-fragment inline-run candidates were benchmarked in Chrome 159 (CLD3) and Firefox 162 (CLD2) and resulted in a **NO-GO** decision (see `scripts/dev/page-translation/same-language-benchmark/README.md`). Protecting split short inline fragments (such as `"من قبلا"` before `@mention`) is tracked as a separate future DOM segmentation and inline translation investigation outside language detection.

Only a reliable, high-confidence native result can qualify for the stateless AUTO fast path:

- unreliable native candidates and user-preference fallbacks do not qualify;
- unknown and mixed-script operations do not qualify;
- history-enabled operations remain ordered even when local source resolution is strong.

### 2. `textAnalysis.js` (Direction Analysis)
Contains low-level Unicode direction analysis, separate from language identification.
- **`isRTLStrongCharacter(code)`**: Identifies inherently RTL characters (Arabic, Hebrew, Syriac, etc.).
- **`shouldApplyRtl(text)`**: High-precision content analyzer for mixed-direction strings using majority-voting.

### 3. `languageConstants.js` (The Validator & SSOT)
Acts as the "Source of Truth" for all language-related metadata.
- **`RTL_LANGUAGES`**: Master list of RTL codes.
- **`LANGUAGE_CODE_TO_NAME_MAP`**: Official language list.

### 4. `useTextDirection.js` (The UI Hook)
A Vue composable providing reactive direction state for components (`direction`, `textAlign`, `textDirectionStyle`).

---

## Language Detection and Preferences

Native results are normalized through the shared language-code mappings, then rejected if the normalized code is not in the extension's language catalog. Known aliases include legacy Hebrew `iw`, Norwegian Bokmål `nb`, and Chinese language/script/region variants.

Only the primary native candidate is considered; a supported secondary candidate cannot replace an unsupported primary. A reliable unsupported primary remains unknown. Native compatibility uses explicit language-to-script mappings. Newly added mappings are Latin (`af ca cs da et fi hr hu lt lv no pl sk sl sq sv vi`), Bengali (`bn`), Kannada (`kn`), Malayalam (`ml`), Oriya (`or`), Sinhala (`si`), Tamil (`ta`), Telugu (`te`), and Thai (`th`), alongside the existing mappings. `az be fil id kk ms pa ro sw tl uz` remain intentionally unmapped. A mapped candidate is rejected only when the sample contains exactly one script family and that family is incompatible; script recognition does not imply complete language-script coverage. In particular, a genuinely unrecognized singleton is classified as `other` and can be rejected for a newly mapped language, while multi-family input skips this compatibility check and retains the existing mixed-language policy.

For absent or unreliable native detection, preferences may supply low-confidence advisory metadata when the sample contains exactly one script family and the selected language is allowed for that preference. Compatibility mappings do not expand preference eligibility. Clearly incompatible native script results are rejected, and a compatible preference may then be used. For example, an Arabic-script preference can select interactive direction for `سلام` or `مرحبا`, but it is not proof that the text is Persian or Arabic. Mixed scripts, including Cyrillic/Latin or other unrecognized-script/Latin mixtures, do not use a preference fallback.

---

## Technical Details

### Detection vs. Provider Support

Detection does not imply that every provider supports the detected code. Outside an authorized interactive swap, weak, mixed, or unknown detection leaves the source as `auto` for providers that declare Auto support. Provider-specific adapters retain their own Auto encoding and capability constraints.

---

## Development Guide

### How to use Language Detection
```javascript
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
const detectedLang = await LanguageDetectionService.detect(someText);
```

### How to use Direction Management
```javascript
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';

// Check by code/name
const isRtl = LanguageDetectionService.isRTL('fa'); 

// Get smart direction
const dir = LanguageDetectionService.getDirection(text, langCode); 
```

### How to use in Vue Components
```javascript
import { useTextDirection } from '@/composables/shared/useTextDirection.js';
const { textDirectionStyle } = useTextDirection(text, langCode);
```

### Benchmark

The [Language Detection Benchmark README](../../scripts/dev/language-detection-benchmark/README.md) is the source of truth for building and running the manual Chrome and Firefox benchmark. It measures language-detection accuracy and detector metadata; it does not measure whether Bilingual chose the correct translation direction.

### How to add a new Language (Full Support)
1.  **SSOT Registration**: Add to `LANGUAGE_NAME_TO_CODE_MAP` and `RTL_LANGUAGES` (if applicable) in `src/shared/config/languageConstants.js`.
2.  **Provider Mapping**: Add the code to the relevant provider lists in `PROVIDER_SUPPORTED_LANGUAGES`.
3.  **Alias Registration**: Add native code aliases to the shared canonical-code mapping when needed.

---

## Key Files

-   **`src/shared/services/LanguageDetectionService.js`**: The central orchestrator (Brain).
-   **`src/shared/utils/text/textAnalysis.js`**: Unicode analysis (Engine).
-   **`src/shared/config/languageConstants.js`**: Source of Truth for all language codes & RTL status.
-   **`src/composables/shared/useTextDirection.js`**: Reactive UI direction interface.
-   **`src/features/translation/providers/LanguageSwappingService.js`**: Consumer for bilingual swapping.

---
**Last Updated**: November 2026
