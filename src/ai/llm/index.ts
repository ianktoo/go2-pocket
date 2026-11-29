import { ANTHROPIC_DEFAULT_MODEL, createAnthropicProvider } from './anthropic';
import { createOpenAiCompatProvider } from './openai-compat';
import { LlmError, type FetchLike, type LlmProvider, type ProviderConfig, type ProviderKind } from './types';

export * from './types';
export { supportsEffort, ANTHROPIC_DEFAULT_MODEL } from './anthropic';

export function createProvider(cfg: ProviderConfig, fetchImpl?: FetchLike): LlmProvider {
  if (cfg.kind === 'anthropic') {
    if (!cfg.apiKey.trim()) throw new LlmError('Enter your Anthropic API key in AI settings.');
    return createAnthropicProvider(cfg, fetchImpl);
  }
  if (cfg.kind === 'openai-compatible') return createOpenAiCompatProvider(cfg, fetchImpl);
  throw new LlmError(`Unknown provider "${String((cfg as { kind?: unknown }).kind)}".`);
}

export interface ProviderPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  /** Empty when the user must choose; we do not guess other vendors' model names. */
  model: string;
  needsKey: boolean;
  note: string;
}

export const PRESETS: ProviderPreset[] = [
  { id: 'anthropic', label: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: '', model: ANTHROPIC_DEFAULT_MODEL, needsKey: true,
    note: 'Fast and cheap with claude-haiku-5-5.' },
  { id: 'openai', label: 'OpenAI', kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: '', needsKey: true,
    note: 'Enter the model name from your OpenAI account.' },
  { id: 'gemini', label: 'Google Gemini', kind: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '', needsKey: true,
    note: 'Uses Gemini\'s OpenAI-compatible endpoint.' },
  { id: 'openrouter', label: 'OpenRouter', kind: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', model: '', needsKey: true,
    note: 'One key for many models.' },
  { id: 'ollama', label: 'Local (Ollama / LM Studio)', kind: 'openai-compatible', baseUrl: 'http://192.168.1.10:11434/v1', model: '', needsKey: false,
    note: 'A server on your laptop. Use its LAN address; the phone cannot reach "localhost".' },
  { id: 'custom', label: 'Custom (OpenAI-compatible)', kind: 'openai-compatible', baseUrl: '', model: '', needsKey: false,
    note: 'Any server with /chat/completions.' },
];
