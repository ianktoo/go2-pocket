/**
 * Provider-agnostic language-model interface.
 *
 * The planner only ever sees LlmProvider. Adding a provider means writing one
 * adapter that turns an LlmRequest into that vendor's call and returns the
 * model's single tool call (or plain text). Nothing else in the app changes.
 */

export interface LlmTool {
  name: string;
  description: string;
  /** JSON Schema for the tool input. */
  schema: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tool: LlmTool;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmResponse {
  /** The parsed arguments of the model's call to `tool`, if it made one. */
  toolInput?: unknown;
  /** Any plain text the model produced. */
  text: string;
  /** The provider declined the request (safety refusal). */
  refused?: boolean;
}

export interface LlmProvider {
  readonly kind: ProviderKind;
  readonly label: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export type ProviderKind = 'anthropic' | 'openai-compatible';

export interface ProviderConfig {
  kind: ProviderKind;
  /** Empty is allowed for local servers (e.g. Ollama). */
  apiKey: string;
  model: string;
  /** Required for openai-compatible; optional override for anthropic. */
  baseUrl?: string;
}

/** A failure the UI can show verbatim. Never contains the API key. */
export class LlmError extends Error {
  constructor(message: string, public readonly status?: number, public readonly retryable = false) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Providers must be handed fetch explicitly in tests; the app uses the global one. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
