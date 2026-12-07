/**
 * Provider-agnostic SSE assembler for OpenAI-compatible (and near-compatible)
 * chat completion streams.
 *
 * The Angular service should feed raw bytes into LlmSseParser and not try to
 * split lines itself. All of the "missing letter" edge cases live here.
 */

import { extractLlmImages, type LlmImagePart } from './llm-message';

export interface LlmChunk {
  content?: string;
  thinking?: string;
  /** Generated image parts delivered in this SSE event (deduped). */
  images?: LlmImagePart[];
}

export interface LlmSseResult {
  content: string;
  thinking: string;
  images: LlmImagePart[];
  /**
   * The whole-request usage block streamed back by the provider on a final
   * chunk (OpenAI `stream_options.include_usage`). Undefined when the stream
   * carried none.
   */
  usage?: unknown;
  skippedEvents: number;
  parseErrors: number;
}

export interface LlmSseParserOptions {
  /** If true, treat snapshot-style fields (output.text, result) as cumulative. */
  cumulativeSnapshots?: boolean;
}

const DONE = '[DONE]';

/**
 * Responses-API events that TERMINATE a stream. The Responses API does NOT
 * send `data: [DONE]` — it ends with one of these lifecycle events, and some
 * servers/proxies keep the connection open afterwards with comment heartbeats
 * (`": \n\n"`). Waiting for the body to end there would hang forever.
 */
const TERMINAL_RESPONSE_EVENTS = new Set([
  'response.completed',
  'response.incomplete',
  'response.failed',
  'response.cancelled',
  'error',
]);

/** True when a chunk carries ONLY SSE comments / blank lines (a keep-alive). */
function isCommentOnly(text: string): boolean {
  const lines = text.split('\n');
  let sawComment = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith(':')) return false;
    sawComment = true;
  }
  return sawComment;
}

export class LlmSseParser {
  private buffer = '';
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });
  private content = '';
  private thinking = '';
  private images: LlmImagePart[] = [];
  private usage: unknown = undefined;
  private skippedEvents = 0;
  private parseErrors = 0;
  private lastSnapshotContent = '';
  private lastSnapshotThinking = '';
  private sawDone = false;
  private sawFinishReason = false;
  private readonly cumulativeSnapshots: boolean;

  constructor(options: LlmSseParserOptions = {}) {
    this.cumulativeSnapshots = options.cumulativeSnapshots ?? false;
  }

  /**
   * True once the stream's `[DONE]` terminator was seen — the answer is
   * COMPLETE at that point, even if the connection stays open.
   *
   * Some providers (and proxies in front of them) keep the SSE connection
   * alive after `[DONE]` and keep sending comment heartbeats (`": \n\n"`).
   * Waiting for the socket to close there never terminates: the caller must
   * stop reading as soon as this is true.
   */
  get finished(): boolean {
    return this.sawDone;
  }

  pushBytes(bytes: Uint8Array): LlmChunk[] {
    if (!bytes.length || this.sawDone) return [];
    return this.pushText(this.decoder.decode(bytes, { stream: true }));
  }

  pushText(text: string): LlmChunk[] {
    if (!text || this.sawDone) return [];
    // A Chat-Completions stream ends with a `finish_reason` chunk; everything
    // a provider sends AFTER it is either the usage chunk (a real `data:`
    // event) or a bare keep-alive comment. A comment-only chunk following the
    // finish reason therefore means the answer is complete — a provider that
    // leaves the connection open must not keep the reader waiting.
    if (this.sawFinishReason && isCommentOnly(text)) {
      this.sawDone = true;
      this.buffer = '';
      return [];
    }
    this.buffer += text;
    return this.drain(false);
  }

  /**
   * Call when the HTTP body is finished. Flushes the TextDecoder and any
   * trailing SSE event that never received a final blank line.
   */
  flush(): LlmChunk[] {
    const tail = this.decoder.decode();
    if (tail) this.buffer += tail;
    return this.drain(true);
  }

  result(): LlmSseResult {
    return {
      content: this.content,
      thinking: this.thinking,
      images: this.images,
      usage: this.usage,
      skippedEvents: this.skippedEvents,
      parseErrors: this.parseErrors
    };
  }

  /** Append a set of image parts, deduped by URL (streams may resend parts). */
  private pushImages(images: LlmImagePart[]): void {
    for (const im of images) {
      if (!im?.url) continue;
      if (!this.images.some(x => x.url === im.url)) this.images.push(im);
    }
  }

  private drain(endOfStream: boolean): LlmChunk[] {
    const chunks: LlmChunk[] = [];
    this.buffer = this.buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    while (!this.sawDone) {
      const sep = this.buffer.indexOf('\n\n');
      if (sep < 0) break;
      const rawEvent = this.buffer.slice(0, sep);
      this.buffer = this.buffer.slice(sep + 2);
      const chunk = this.consumeEvent(rawEvent);
      if (chunk) chunks.push(chunk);
    }

    // After `[DONE]` everything that follows is transport noise (comment
    // heartbeats) — never parse (or buffer) it.
    if (this.sawDone) {
      this.buffer = '';
      return chunks;
    }

    if (endOfStream && this.buffer.trim()) {
      const chunk = this.consumeEvent(this.buffer);
      this.buffer = '';
      if (chunk) chunks.push(chunk);
    }

    return chunks;
  }

  private consumeEvent(rawEvent: string): LlmChunk | null {
    const dataLines: string[] = [];

    for (const rawLine of rawEvent.split('\n')) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith(':')) continue;
      if (
        line.startsWith('event:') ||
        line.startsWith('id:') ||
        line.startsWith('retry:')
      ) {
        continue;
      }

      const payload = dataPayload(line);
      if (payload === null) continue;
      if (payload.trim() === DONE) {
        // The stream is COMPLETE — record it so the reader can stop instead of
        // waiting for a socket that may stay open (see `finished`).
        this.sawDone = true;
        return null;
      }
      dataLines.push(payload);
    }

    if (dataLines.length === 0) {
      this.skippedEvents += 1;
      return null;
    }

    const json = parseJsonFromDataLines(dataLines);
    if (json === undefined) {
      this.parseErrors += 1;
      return null;
    }

    const extracted = extractLlmDelta(json);
    const contentBit = this.normalizePiece(extracted.content, 'content');
    const thinkingBit = this.normalizePiece(extracted.thinking, 'thinking');
    const images = extractStreamImages(json);
    // The final streamed usage chunk (requested via stream_options
    // include_usage) has an empty `choices` array but carries the whole-
    // request usage block — keep the LAST one so the log can show tokens /
    // cost for streamed calls too.
    if (json && typeof json === 'object') {
      const root = json as Record<string, unknown>;
      // Chat Completions: top-level `usage`. Responses API: usage is nested on
      // the `response` object of the final (`response.completed`) event.
      const response = (root['response'] && typeof root['response'] === 'object')
        ? (root['response'] as Record<string, unknown>)
        : undefined;
      const usage = root['usage'] ?? response?.['usage'];
      if (usage && typeof usage === 'object') this.usage = usage;
      // Chat Completions marks the LAST delta with a `finish_reason`. Remember
      // it so a trailing keep-alive comment can end the stream.
      const choices = Array.isArray(root['choices']) ? root['choices'] : [];
      for (const choice of choices as Record<string, unknown>[]) {
        if (choice && choice['finish_reason']) this.sawFinishReason = true;
      }
      // The Responses API terminates with a lifecycle event instead of
      // `[DONE]` — the usage / images of that event are captured above.
      const type = typeof root['type'] === 'string' ? root['type'] : '';
      if (TERMINAL_RESPONSE_EVENTS.has(type)) this.sawDone = true;
    }
    if (!contentBit && !thinkingBit && images.length === 0) {
      this.skippedEvents += 1;
      return null;
    }

    if (contentBit) this.content += contentBit;
    if (thinkingBit) this.thinking += thinkingBit;
    if (images.length) this.pushImages(images);

    const chunk: LlmChunk = {};
    if (contentBit) chunk.content = contentBit;
    if (thinkingBit) chunk.thinking = thinkingBit;
    if (images.length) chunk.images = images;
    return chunk;
  }

  private normalizePiece(piece: string, kind: 'content' | 'thinking'): string {
    if (!piece) return '';
    if (!this.cumulativeSnapshots) return piece;

    const prev = kind === 'content' ? this.lastSnapshotContent : this.lastSnapshotThinking;
    let delta = piece;
    if (piece.startsWith(prev)) {
      delta = piece.slice(prev.length);
    }
    if (kind === 'content') this.lastSnapshotContent = piece;
    else this.lastSnapshotThinking = piece;
    return delta;
  }
}

/**
 * SSE joins multi-line `data:` fields with a newline. LLM gateways also split a
 * single JSON object across `data:` lines at arbitrary offsets, including inside
 * strings. Try concatenation first, then the spec join.
 */
export function parseJsonFromDataLines(dataLines: string[]): unknown | undefined {
  const candidates = [dataLines.join(''), dataLines.join('\n')];
  const seen = new Set<string>();
  for (const payload of candidates) {
    if (seen.has(payload)) continue;
    seen.add(payload);
    try {
      return JSON.parse(payload);
    } catch {
      /* try next join */
    }
  }
  return undefined;
}

/** Strip a leading `data:` / `data: ` prefix. Returns null if the line is not data. */
export function dataPayload(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('data:')) return null;
  const after = trimmed.slice(5);
  return after.startsWith(' ') ? after.slice(1) : after;
}

export function asText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map(part =>
        asText(
          typeof part === 'string' ? part : (part as { text?: unknown; content?: unknown })?.text
            ?? (part as { content?: unknown })?.content
        )
      )
      .join('');
  }
  if (typeof value === 'object' && value) {
    const obj = value as { text?: unknown; content?: unknown };
    if ('text' in obj) return asText(obj.text);
    if ('content' in obj) return asText(obj.content);
  }
  return '';
}

export function extractThinking(source: Record<string, unknown> | undefined): string {
  if (!source) return '';
  return asText(
    source['reasoning_content'] ??
    source['reasoning'] ??
    source['thinking'] ??
    source['reasoning_text']
  );
}

/**
 * Pull generated image parts out of one SSE event JSON. Streaming deltas put
 * the parts in `choices[].delta.content` (array), `choices[].delta.images` or
 * — on the final chunk — `choices[].message.images`/`content`; the event may
 * also use root data/output shapes. To reuse the established non-stream
 * scanner we merge `delta` into `message` and feed it to `extractLlmImages`.
 */
export function extractStreamImages(json: unknown): LlmImagePart[] {
  if (!json || typeof json !== 'object') return [];
  const root = json as Record<string, unknown>;

  // Responses API: generated images arrive as `image_generation_call` items on
  // `response.output_item.done` (and in the final `response.completed` body).
  const responsesImages = extractResponsesImages(root);
  if (responsesImages.length) return responsesImages;

  const choices = root['choices'];
  if (!Array.isArray(choices)) return extractLlmImages(json);

  const mergedChoices = choices.map(choice => {
    if (!choice || typeof choice !== 'object') return choice;
    const c = choice as Record<string, unknown>;
    const delta = (c['delta'] && typeof c['delta'] === 'object')
      ? (c['delta'] as Record<string, unknown>)
      : {};
    const message = (c['message'] && typeof c['message'] === 'object')
      ? { ...(c['message'] as Record<string, unknown>) }
      : {};
    // Prefer delta content/images when the final message does not carry them.
    for (const k of ['content', 'images']) {
      if (delta[k] !== undefined && message[k] === undefined) message[k] = delta[k];
    }
    return { ...c, message };
  });

  return extractLlmImages({ ...root, choices: mergedChoices });
}

/**
 * Pull incremental text out of one parsed SSE JSON object.
 * Covers OpenAI, many CN compat gateways, and a few snapshot fields.
 */
/** Images produced by the Responses API's hosted `image_generation` tool. */
function extractResponsesImages(root: Record<string, unknown>): LlmImagePart[] {
  const pushItem = (item: unknown, out: LlmImagePart[]): void => {
    if (!item || typeof item !== 'object') return;
    const i = item as Record<string, unknown>;
    if (i['type'] !== 'image_generation_call' || typeof i['result'] !== 'string' || !i['result']) return;
    const result = i['result'];
    const url = /^(data:|https?:\/\/)/i.test(result) ? result : `data:image/png;base64,${result}`;
    if (!out.some(x => x.url === url)) out.push({ url });
  };

  const out: LlmImagePart[] = [];
  pushItem(root['item'], out);
  const response = root['response'];
  if (response && typeof response === 'object') {
    const output = (response as Record<string, unknown>)['output'];
    if (Array.isArray(output)) for (const item of output) pushItem(item, out);
  }
  return out;
}

/**
 * Pull incremental text out of one parsed SSE JSON object.
 * Covers OpenAI, many CN compat gateways, a few snapshot fields — and the
 * lifecycle events of the OpenAI Responses API.
 */
export function extractLlmDelta(json: unknown): { content: string; thinking: string } {
  if (!json || typeof json !== 'object') return { content: '', thinking: '' };
  const root = json as Record<string, unknown>;

  // ---- OpenAI Responses API streaming events ----
  const eventType = typeof root['type'] === 'string' ? root['type'] : '';
  if (eventType === 'response.output_text.delta' || eventType === 'response.refusal.delta') {
    return { content: asText(root['delta']), thinking: '' };
  }
  if (eventType === 'response.reasoning_summary_text.delta' || eventType === 'response.reasoning_text.delta') {
    return { content: '', thinking: asText(root['delta']) };
  }
  // A full Responses body handed in directly (non-stream fallback).
  if (typeof root['output_text'] === 'string' && !Array.isArray(root['choices'])) {
    return { content: root['output_text'], thinking: '' };
  }

  const choice = Array.isArray(root['choices'])
    ? (root['choices'][0] as Record<string, unknown> | undefined)
    : undefined;
  const delta = (choice?.['delta'] ?? {}) as Record<string, unknown>;
  const message = (choice?.['message'] ?? {}) as Record<string, unknown>;

  let content =
    asText(delta['content']) ||
    asText(message['content']) ||
    asText(root['result']) ||
    asText((root['output'] as Record<string, unknown> | undefined)?.['text']);

  // Qianfan classic sometimes nests { result: { result: "..." } } — asText already
  // follows .content/.text, so also try a plain string result.
  if (!content && typeof root['result'] === 'object' && root['result']) {
    const nested = root['result'] as Record<string, unknown>;
    content = asText(nested['result']) || asText(nested['content']);
  }

  const thinking =
    extractThinking(delta) ||
    extractThinking(message) ||
    extractThinking(root);

  return { content, thinking };
}

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onChunk?: (chunk: LlmChunk) => void,
  options?: LlmSseParserOptions
): Promise<LlmSseResult> {
  const parser = new LlmSseParser(options);
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        for (const chunk of parser.pushBytes(value)) onChunk?.(chunk);
      }
      // `[DONE]` COMPLETES the answer. Do NOT wait for the body to end: some
      // providers keep the SSE connection open afterwards and only send
      // comment heartbeats (`\": \\n\\n\"`) — waiting there hangs the whole
      // batch (the post-processing / next step never starts).
      if (parser.finished) break;
    }
    if (parser.finished) {
      // Release the socket instead of leaving the upstream streaming into a
      // body nobody reads any more (the mux then aborts the request).
      try { await reader.cancel(); } catch { /* already closed */ }
    } else {
      for (const chunk of parser.flush()) onChunk?.(chunk);
    }
  } catch (err: any) {
    for (const chunk of parser.flush()) onChunk?.(chunk);
    if (err?.name === 'AbortError') return parser.result();
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return parser.result();
}

/**
 * The original line-oriented parser from llm.service.ts, kept so tests can
 * show exactly which frames it drops. Do not use this in production.
 */
export function parseSseNaive(text: string): { content: string; thinking: string } {
  let content = '';
  let thinking = '';
  let buffer = text;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === 'data: [DONE]') continue;
    if (!trimmed.startsWith('data: ')) continue;
    try {
      const json = JSON.parse(trimmed.slice(6));
      const delta = json.choices?.[0]?.delta ?? {};
      const contentBit = asText(delta.content);
      const thinkingBit = extractThinking(delta);
      if (contentBit) content += contentBit;
      if (thinkingBit) thinking += thinkingBit;
    } catch {
      /* incomplete SSE line — discarded */
    }
  }

  return { content, thinking };
}

export function openaiData(delta: string, extra: Record<string, unknown> = {}): string {
  return `data: ${JSON.stringify({
    choices: [{ delta: { content: delta, ...extra } }]
  })}`;
}
