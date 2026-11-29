/**
 * Claude via the official Anthropic SDK (browser use: the key lives on the
 * phone and the request goes straight to the provider, no backend).
 *
 * Design notes:
 *  - tool_choice is "auto", not forced: newer Claude models reject forced tool
 *    use. The system prompt names the tool and the planner has a text-JSON
 *    fallback, and the validator is the real guard either way.
 *  - No temperature / top_p: newer models reject non-default sampling.
 *  - Thinking is left at the model default; effort is set low on 5.x models to
 *    keep a spoken command snappy. Older models reject `effort`, so it is only
 *    sent where supported.
 */

import Anthropic from '@anthropic-ai/sdk';
import { redact } from '../../ui/redact';
import { LlmError, type FetchLike, type LlmProvider, type LlmRequest, type LlmResponse, type ProviderConfig } from './types';

export const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5';

/** Models of the 5.x generation accept output_config.effort; older ones error on it. */
export function supportsEffort(model: string): boolean {
  return /^claude-(haiku|sonnet|opus|fable|mythos)-5/.test(model);
}

export function createAnthropicProvider(cfg: ProviderConfig, fetchImpl?: FetchLike): LlmProvider {
  const client = new Anthropic({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseUrl || undefined,
    dangerouslyAllowBrowser: true,
    maxRetries: 1,
    timeout: 25_000,
    ...(fetchImpl ? { fetch: fetchImpl as unknown as typeof fetch } : {}),
  });
  const model = cfg.model || ANTHROPIC_DEFAULT_MODEL;

  return {
    kind: 'anthropic',
    label: `Anthropic (${model})`,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      let msg: Anthropic.Message;
      try {
        msg = await client.messages.create({
          model,
          max_tokens: req.maxTokens ?? 4096,
          system: req.system,
          messages: req.messages.map(m => ({ role: m.role, content: m.content })),
          tools: [{ name: req.tool.name, description: req.tool.description, input_schema: req.tool.schema as Anthropic.Tool.InputSchema }],
          tool_choice: { type: 'auto' },
          ...(supportsEffort(model) ? { output_config: { effort: 'low' as const } } : {}),
        }, { signal: req.signal });
      } catch (e) {
        throw mapError(e);
      }
      if (msg.stop_reason === 'refusal') return { text: '', refused: true };
      let text = '';
      let toolInput: unknown;
      for (const block of msg.content) {
        if (block.type === 'text') text += block.text;
        else if (block.type === 'tool_use' && block.name === req.tool.name && toolInput === undefined) toolInput = block.input;
      }
      return { text, toolInput };
    },
  };
}

function mapError(e: unknown): LlmError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new LlmError('The Anthropic API key was rejected. Check it in AI settings.', 401);
  }
  if (e instanceof Anthropic.NotFoundError) {
    return new LlmError('Model not found. Check the model name in AI settings.', 404);
  }
  if (e instanceof Anthropic.RateLimitError) return new LlmError('Rate limited by Anthropic. Try again in a moment.', 429, true);
  if (e instanceof Anthropic.BadRequestError) return new LlmError(`Anthropic rejected the request: ${redact(e.message)}`, 400);
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new LlmError('Anthropic took too long to answer.', undefined, true);
  if (e instanceof Anthropic.APIConnectionError) return new LlmError('Could not reach Anthropic. Check the connection.', undefined, true);
  if (e instanceof Anthropic.APIError) return new LlmError(`Anthropic error ${e.status ?? ''}: ${redact(e.message)}`, e.status, (e.status ?? 0) >= 500);
  if (e instanceof Error && e.name === 'AbortError') return new LlmError('Cancelled.');
  return new LlmError(redact(e instanceof Error ? e.message : String(e)));
}
