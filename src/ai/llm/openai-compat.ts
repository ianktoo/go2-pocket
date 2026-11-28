/**
 * Any server that speaks the OpenAI chat-completions protocol: OpenAI itself,
 * Google Gemini (its OpenAI-compatible endpoint), OpenRouter, Groq, Together,
 * Mistral, or a local Ollama / LM Studio / vLLM on your laptop.
 *
 * Kept deliberately plain: no max-token parameter (reasoning models reject the
 * old name, older servers reject the new one, and plans are tiny), no sampling
 * parameters, tool_choice "auto". If the model answers in text instead of a
 * tool call, the planner extracts the JSON.
 */

import { redact } from '../../ui/redact';
import { LlmError, type FetchLike, type LlmProvider, type LlmRequest, type LlmResponse, type ProviderConfig } from './types';

const TIMEOUT_MS = 25_000;

interface ChatCompletion {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      refusal?: string | null;
      tool_calls?: Array<{ type?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
  error?: { message?: string };
}

export function createOpenAiCompatProvider(cfg: ProviderConfig, fetchImpl?: FetchLike): LlmProvider {
  const base = (cfg.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new LlmError('Enter the server address, e.g. https://api.openai.com/v1');
  const doFetch: FetchLike = fetchImpl ?? ((input, init) => fetch(input, init));
  const host = (() => { try { return new URL(base).host; } catch { return base; } })();

  return {
    kind: 'openai-compatible',
    label: `${host} (${cfg.model})`,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      if (!cfg.model.trim()) throw new LlmError('Enter a model name in AI settings.');
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      const onAbort = (): void => ctl.abort();
      req.signal?.addEventListener('abort', onAbort, { once: true });
      let res: Response;
      try {
        res = await doFetch(`${base}/chat/completions`, {
          method: 'POST',
          signal: ctl.signal,
          headers: {
            'content-type': 'application/json',
            ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: cfg.model,
            messages: [{ role: 'system', content: req.system }, ...req.messages],
            tools: [{ type: 'function', function: { name: req.tool.name, description: req.tool.description, parameters: req.tool.schema } }],
            tool_choice: 'auto',
          }),
        });
      } catch (e) {
        if (req.signal?.aborted) throw new LlmError('Cancelled.');
        if (ctl.signal.aborted) throw new LlmError('The AI server took too long to answer.', undefined, true);
        throw new LlmError(`Could not reach ${host}. Check the address and connection.`, undefined, true);
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
      }

      let body: ChatCompletion | undefined;
      try { body = (await res.json()) as ChatCompletion; } catch { body = undefined; }
      if (!res.ok) {
        const detail = redact(body?.error?.message ?? res.statusText ?? '');
        if (res.status === 401 || res.status === 403) throw new LlmError(`${host} rejected the API key. Check it in AI settings.`, res.status);
        if (res.status === 404) throw new LlmError(`${host} says not found. Check the address and model name.`, 404);
        if (res.status === 429) throw new LlmError(`Rate limited by ${host}. Try again in a moment.`, 429, true);
        throw new LlmError(`${host} error ${res.status}${detail ? `: ${detail}` : ''}`, res.status, res.status >= 500);
      }

      const choice = body?.choices?.[0];
      const message = choice?.message;
      if (!message) throw new LlmError(`${host} returned an empty answer.`);
      if (message.refusal) return { text: '', refused: true };
      let toolInput: unknown;
      for (const call of message.tool_calls ?? []) {
        if (call.function?.name === req.tool.name && typeof call.function.arguments === 'string') {
          try { toolInput = JSON.parse(call.function.arguments); break; } catch { /* fall back to text */ }
        }
      }
      return { text: message.content ?? '', toolInput };
    },
  };
}
