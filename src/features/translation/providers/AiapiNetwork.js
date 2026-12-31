// src/features/translation/providers/AiapiNetwork.js
import { BaseAIProvider } from "@/features/translation/providers/BaseAIProvider.js";
import {
  CONFIG,
  getAiapiNetworkApiKeysAsync,
  getAiapiNetworkApiModelAsync,
} from "@/shared/config/config.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { ProviderNames } from "@/features/translation/providers/ProviderConstants.js";
import { AIConversationHelper } from "./utils/AIConversationHelper.js";
import { AITextProcessor } from "./utils/AITextProcessor.js";
import { ResponseFormat } from "@/shared/config/translationConstants.js";
import {
  CompletionProviderFamily,
  createCompletionRecord,
  createUsageRecord,
  normalizeTermination,
} from "@/features/translation/ir/CompletionContract.js";
import { recordProviderCompletion } from "@/features/translation/ir/TranslationOperation.js";

const logger = getScopedLogger(LOG_COMPONENTS.PROVIDERS, 'AiapiNetwork');

// Curated models that require disabled reasoning, because its tokens count
// against max_tokens. Other IDs keep the conservative payload.
const AIAPI_NETWORK_REASONING_EFFORT_NONE_MODELS = new Set(['deepseek-v4.1-flash']);

export class AiapiNetworkProvider extends BaseAIProvider {
  static type = "ai";
  static description = "AI API (aiapi.network) Multi-Model API";
  static displayName = "AI API (aiapi.network)";

  constructor() {
    super(ProviderNames.AIAPI_NETWORK);
    this.providerSettingKey = 'AIAPI_NETWORK_API_KEY';
  }

  /**
   * Normalizes one raw AI API (aiapi.network) response into one completion record at the
   * adapter boundary. Optional metadata remains absent; provider-specific
   * fields are deliberately ignored. Recording is null-safe and cannot alter
   * translated text or existing error behavior.
   * @private
   */
  _recordAiapiNetworkCompletion(data, executionContext) {
    const choice = data?.choices?.[0];
    if (!choice) return false;

    return recordProviderCompletion(executionContext, createCompletionRecord({
      provider: this.providerName,
      model: data?.model ?? null,
      termination: normalizeTermination(CompletionProviderFamily.OPENAI_COMPATIBLE, choice?.finish_reason),
      responseId: data?.id ?? null,
      usage: createUsageRecord({
        inputTokens: data?.usage?.prompt_tokens,
        outputTokens: data?.usage?.completion_tokens,
        reasoningTokens: data?.usage?.completion_tokens_details?.reasoning_tokens,
        totalTokens: data?.usage?.total_tokens,
      }),
    }));
  }

  /**
   * Internal implementation of the AI API (aiapi.network) API call.
   * @protected
   */
  async _callAI(systemPrompt, userText, options = {}) {
    const { abortController, sessionId, expectedFormat, isBatch, executionContext, callPurpose, conversationCommitCandidate, conversationParticipates: participationOverride, mode } = options;
    const conversationParticipates = typeof participationOverride === 'boolean'
      ? participationOverride
      : await AIConversationHelper.getConversationParticipation({ callPurpose, translateMode: mode, sessionId });

    const [apiKeys, model] = await Promise.all([
      getAiapiNetworkApiKeysAsync(),
      getAiapiNetworkApiModelAsync(),
    ]);

    const apiKey = apiKeys.length > 0 ? apiKeys[0] : '';

    this._validateConfig({ apiKey }, ["apiKey"], `${this.providerName.toLowerCase()}-translation`);

    const turnNumber = conversationParticipates
      ? await AIConversationHelper.claimNextTurn(sessionId, this.providerName, { callPurpose, translateMode: mode, conversationParticipates })
      : 1;
    logger.info(`[AiapiNetwork] Model: ${model || 'default'}${sessionId ? ` (Session: ${sessionId.substring(0, 15)}..., Turn: ${turnNumber})` : ''}`);

    const { messages } = await AIConversationHelper.getConversationMessages(sessionId, this.providerName, userText, systemPrompt, mode, { callPurpose, conversationParticipates });

    const activeModel = model || CONFIG.AIAPI_NETWORK_API_MODEL;
    const fetchOptions = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "https://github.com/Translate-It-App/Translate-It",
        "X-Title": "Translate-It Extension",
      },
      body: JSON.stringify({
        model: activeModel,
        messages: messages,
        max_tokens: 4096,
        ...(AIAPI_NETWORK_REASONING_EFFORT_NONE_MODELS.has(activeModel) && { reasoning_effort: 'none' }),
        // Enforce JSON Mode if requested
        ...((expectedFormat === ResponseFormat.JSON_OBJECT || expectedFormat === ResponseFormat.JSON_ARRAY)
          && { response_format: { type: "json_object" } })
      }),
    };

    const result = await this._executeRequest({
      url: CONFIG.AIAPI_NETWORK_API_URL,
      fetchOptions,
      charCount: fetchOptions.body.length,
      originalCharCount: options.originalCharCount ?? (isBatch ? AITextProcessor.estimateOriginalChars(userText) : userText.length),
      extractResponse: (data) => {
        // Handle case where data might be a string (if parsing failed in engine but passed here)
        let parsed = data;
        if (typeof data === 'string') {
          try { parsed = JSON.parse(data); } catch { /* use raw string */ }
        }

        if (parsed?.error) {
          const errorInfo = parsed.error;
          const errorMsg = errorInfo.message || errorInfo.metadata?.raw || (typeof errorInfo === 'string' ? errorInfo : 'Unknown AI API Error');
          throw new Error(`API_ERROR: ${errorMsg}`);
        }

        this._recordAiapiNetworkCompletion(parsed, executionContext);
        return parsed?.choices?.[0]?.message?.content;
      },
      context: `${this.providerName.toLowerCase()}-translation`,
      abortController,
      sessionId,
      executionContext,
      callPurpose,
      updateApiKey: (newKey, options) => {
        if (options && options.headers) {
          options.headers.Authorization = `Bearer ${newKey}`;
        }
      }
    });

    if (sessionId && result && conversationParticipates) {
      if (conversationCommitCandidate) conversationCommitCandidate.stage({ sessionId, userContent: userText, assistantContent: result });
      else await AIConversationHelper.updateSessionHistory(sessionId, userText, result, { callPurpose, translateMode: mode, conversationParticipates });
    }

    return result;
  }
}
