/**
 * Where the AI provider choice and API key live: the app's private WebView
 * localStorage, the same place the robot AES keys already live. The key is
 * registered with the log redactor so it can never appear in an exported log.
 *
 * Follow-up worth doing: move the key to Android Keystore / iOS Keychain with a
 * secure-storage plugin (needs a native rebuild, so not done here).
 */

import { addSecret } from '../ui/redact';
import type { ProviderConfig } from './llm/types';

const KEY = 'go2_ai_settings_v1';

export interface AiSettings {
  presetId: string;
  provider: ProviderConfig;
  /** Run plans without the preview/confirm step. Off by default. */
  autoRun: boolean;
}

export const DEFAULT_SETTINGS: AiSettings = {
  presetId: 'anthropic',
  provider: { kind: 'anthropic', apiKey: '', model: 'claude-haiku-5-5', baseUrl: '' },
  autoRun: false,
};

export function loadAiSettings(): AiSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const p = JSON.parse(raw) as Partial<AiSettings>;
    const prov = (p.provider ?? {}) as Partial<ProviderConfig>;
    const kind = prov.kind === 'openai-compatible' ? 'openai-compatible' : 'anthropic';
    const s: AiSettings = {
      presetId: typeof p.presetId === 'string' ? p.presetId : DEFAULT_SETTINGS.presetId,
      provider: {
        kind,
        apiKey: typeof prov.apiKey === 'string' ? prov.apiKey : '',
        model: typeof prov.model === 'string' ? prov.model : '',
        baseUrl: typeof prov.baseUrl === 'string' ? prov.baseUrl : '',
      },
      autoRun: p.autoRun === true,
    };
    addSecret(s.provider.apiKey);
    return s;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveAiSettings(s: AiSettings): boolean {
  addSecret(s.provider.apiKey);
  try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch { return false; }
}

export function clearAiSettings(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

/** "sk-a...wxyz" style display; never the whole key. */
export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '*'.repeat(key.length);
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}
