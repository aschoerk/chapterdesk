/**
 * OpenAI **Responses API** adapter.
 *
 * The orchestration transport historically spoke the OpenAI-compatible
 * Chat Completions protocol (`POST /chat/completions`) to every provider.
 * OpenAI itself now favours the newer Responses API (`POST /responses`), which
 * differs in three places:
 *
 *   1. REQUEST  — `messages[]` becomes a separate `instructions` string plus
 *                 an `input[]` item list (`input_text` / `input_image` /
 *                 `input_file` parts). `modalities` does not exist; image
 *                 generation is the hosted `image_generation` tool.
 *   2. RESPONSE — text lives in `output[].content[].text`, reasoning in
 *                 `output[].type === 'reasoning'`, images in
 *                 `output[].type === 'image_generation_call'` (`result` B64).
 *   3. STREAM   — SSE events are lifecycle events (`response.output_text.delta`,
 *                 `response.reasoning_summary_text.delta`, …) instead of
 *                 `choices[].delta` chunks.
 *
 * This module keeps that translation in one place so the transport/evaluators
 * can keep working with the Chat-Completions-shaped result they already
 * understand. It is used ONLY for providers of type `openai`; OpenRouter and
 * the other OpenAI-compatible providers keep using `/chat/completions`.
 */
import type { ChatMessage } from '../../models/chat';
import type { MessagePart } from './llm-message';

/**
 * Providers that speak the native Responses API.
 *
 * True for the `openai` and `openrouter` connection kinds, and for any
 * provider whose base URL points at one of those APIs (`api.openai.com`,
 * `openrouter.ai`) — a provider saved before this migration (e.g. typed
 * `custom`) still gets the native endpoint. Local OpenAI-COMPATIBLE servers
 * are NOT matched here; a provider typed `openai` that points at such a
 * server falls back to `/chat/completions` when `/responses` answers
 * 404/405 (see the transport).
 */
export function usesResponsesApi(provider: { type?: string; baseUrl?: string } | null | undefined): boolean {
  if (!provider) return false;
  if (provider.type === 'openai' || provider.type === 'openrouter') return true;
  return RESPONSES_HOSTS.has(hostOf(provider.baseUrl));
}

/**
 * Whether THIS call should use the Responses endpoint.
 *
 * OpenRouter serves IMAGE models either on `/images` or via chat-completion
 * `modalities` — neither works through the Responses API (it has no
 * `modalities`, and the hosted `image_generation` tool is OpenAI-only). So
 * image-capable OpenRouter calls keep the classic route.
 */
export function usesResponsesForCall(
  provider: { type?: string; baseUrl?: string } | null | undefined,
  imageCapable: boolean,
): boolean {
  if (!usesResponsesApi(provider)) return false;
  if (imageCapable && provider?.type !== 'openai' && hostOf(provider?.baseUrl) !== 'api.openai.com') {
    return false;
  }
  return true;
}

/** Product hosts that serve a native Responses API. */
const RESPONSES_HOSTS = new Set(['api.openai.com', 'openrouter.ai']);

function hostOf(baseUrl: string | undefined): string {
  const raw = (baseUrl || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/** The proxy path of the Responses endpoint (appended to the provider base). */
export const RESPONSES_PATH = '/responses';

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

/** Extras that map 1:1 onto a Responses body field. */
const PASSTHROUGH_EXTRAS = [
  'temperature',
  'top_p',
  'frequency_penalty',
  'presence_penalty',
  'max_output_tokens',
  'reasoning',
  'text',
  'metadata',
  'store',
  'truncation',
  'parallel_tool_calls',
  'user',
  'safety_identifier',
  'prompt_cache_key',
  'include',
  'service_tier',
  'top_logprobs',
  'tools',
  'tool_choice'
] as const;

export interface ResponsesPayloadArgs {
  modelId: string;
  messages: ChatMessage[];
  extras?: Record<string, unknown>;
  stream: boolean;
  /** True for image-capable models → add the hosted image_generation tool. */
  imageGeneration?: boolean;
  /** Force the image tool to be used (`tool_choice: image_generation`). */
  imageOnly?: boolean;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
      ? String((part as { text?: unknown }).text ?? '')
      : ''))
    .join('\n\n');
}

/** `data:<mime>;base64,<payload>` → `<payload>` (Responses wants bare base64). */
function stripDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return dataUrl.startsWith('data:') && comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/** Map one chat message to a Responses `input[]` item. */
function toInputItem(message: ChatMessage): Record<string, unknown> {
  const role = message.role === 'assistant' ? 'assistant' : 'user';
  if (typeof message.content === 'string') {
    return { role, content: message.content };
  }
  const parts = Array.isArray(message.content) ? (message.content as MessagePart[]) : [];
  const content = parts.flatMap((part): Record<string, unknown>[] => {
    if (!part || typeof part !== 'object') return [];
    if (part.type === 'text') {
      return part.text ? [{ type: 'input_text', text: part.text }] : [];
    }
    if (part.type === 'image_url') {
      const url = part.image_url?.url;
      return url ? [{ type: 'input_image', image_url: url }] : [];
    }
    if (part.type === 'file') {
      const filename = part.file?.filename;
      const fileData = part.file?.file_data;
      return filename && fileData
        ? [{ type: 'input_file', filename, file_data: stripDataUrl(fileData) }]
        : [];
    }
    return [];
  });
  return { role, content };
}

/**
 * Convert the Chat-Completions payload vocabulary into a Responses request
 * body. System messages become `instructions`; everything else becomes
 * `input[]`. Unsupported parameters (`modalities`, `stream_options`, `top_k`,
 * `include_reasoning`, `n`, `max_tokens`) are dropped/converted.
 */
export function buildResponsesPayload(args: ResponsesPayloadArgs): Record<string, unknown> {
  const extras = args.extras ?? {};
  const system: string[] = [];
  const input: Record<string, unknown>[] = [];
  for (const message of args.messages) {
    if (message.role === 'system') {
      const text = textOf(message.content).trim();
      if (text) system.push(text);
      continue;
    }
    input.push(toInputItem(message));
  }

  const payload: Record<string, unknown> = {
    model: args.modelId,
    input
  };
  if (system.length) payload['instructions'] = system.join('\n\n');

  for (const key of PASSTHROUGH_EXTRAS) {
    if (extras[key] !== undefined) payload[key] = extras[key];
  }
  // Chat-completions callers use `max_tokens`; Responses calls it
  // `max_output_tokens`.
  if (payload['max_output_tokens'] === undefined && extras['max_tokens'] !== undefined) {
    payload['max_output_tokens'] = extras['max_tokens'];
  }

  // `reasoning: { enabled: true }` (the chat-completions shape) has no
  // Responses equivalent — map it to a reasoning summary request so the UI
  // still receives "thinking" text.
  const reasoning = payload['reasoning'];
  if (reasoning && typeof reasoning === 'object') {
    const r = { ...(reasoning as Record<string, unknown>) };
    delete r['enabled'];
    if (Object.keys(r).length) payload['reasoning'] = r;
    else delete payload['reasoning'];
  }
  if (extras['include_reasoning'] === true) {
    // `summary` makes the provider stream `response.reasoning_summary_text.delta`.
    const r = (payload['reasoning'] && typeof payload['reasoning'] === 'object')
      ? { ...(payload['reasoning'] as Record<string, unknown>) }
      : {};
    if (r['summary'] === undefined) r['summary'] = 'auto';
    payload['reasoning'] = r;
  }

  if (args.imageGeneration) {
    const tools = Array.isArray(payload['tools']) ? [...(payload['tools'] as unknown[])] : [];
    tools.push({ type: 'image_generation' });
    payload['tools'] = tools;
    if (args.imageOnly && payload['tool_choice'] === undefined) {
      payload['tool_choice'] = { type: 'image_generation' };
    }
  }

  payload['stream'] = args.stream;
  return payload;
}

// ---------------------------------------------------------------------------
// Response normalization
// ---------------------------------------------------------------------------

function reasoningText(item: Record<string, unknown>): string {
  const out: string[] = [];
  const summary = item['summary'];
  if (Array.isArray(summary)) {
    for (const part of summary) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        out.push((part as { text: string }).text);
      }
    }
  }
  const content = item['content'];
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        out.push((part as { text: string }).text);
      }
    }
  }
  return out.join('');
}

function imageFromGenerationCall(item: Record<string, unknown>): string | null {
  const result = item['result'];
  if (typeof result !== 'string' || !result) return null;
  return /^(data:|https?:\/\/)/i.test(result) ? result : `data:image/png;base64,${result}`;
}

/**
 * Turn a non-stream Responses body into the Chat-Completions-like shape the
 * evaluators already understand:
 *
 *   { choices: [{ message: { content, reasoning, images, refusal } }], usage }
 *
 * The provider's own usage block is preserved verbatim (input/output tokens,
 * cached-token details), so the existing usage parser keeps working.
 */
export function normalizeResponsesBody(raw: unknown): Record<string, unknown> {
  const root = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {};
  // Some gateways (OpenRouter normalizes aggressively) answer the Responses
  // endpoint with a Chat-Completions-shaped body — keep it as is.
  if (Array.isArray(root['choices'])) return root;

  let text = typeof root['output_text'] === 'string' ? root['output_text'] : '';
  let thinking = '';
  let refusal = '';
  const images: { type: 'image_url'; image_url: { url: string } }[] = [];

  const output = Array.isArray(root['output']) ? root['output'] : [];
  for (const entry of output) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const type = item['type'];

    if (type === 'reasoning') {
      thinking += reasoningText(item);
      continue;
    }
    if (type === 'image_generation_call') {
      const url = imageFromGenerationCall(item);
      if (url) images.push({ type: 'image_url', image_url: { url } });
      continue;
    }
    if (type !== 'message') continue;

    const content = Array.isArray(item['content']) ? item['content'] : [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (p['type'] === 'output_text' && typeof p['text'] === 'string') {
        text += p['text'];
      } else if (p['type'] === 'refusal' && typeof p['refusal'] === 'string') {
        refusal += p['refusal'];
      }
    }
  }

  const message: Record<string, unknown> = { role: 'assistant', content: text };
  if (thinking) message['reasoning'] = thinking;
  if (refusal) message['refusal'] = refusal;
  if (images.length) message['images'] = images;

  const normalized: Record<string, unknown> = {
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: 'stop' }]
  };
  if (root['usage'] !== undefined) normalized['usage'] = root['usage'];
  if (root['status'] !== undefined) normalized['status'] = root['status'];
  if (root['incomplete_details'] !== undefined) normalized['incomplete_details'] = root['incomplete_details'];
  return normalized;
}
