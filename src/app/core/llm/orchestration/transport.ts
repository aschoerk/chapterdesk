import { inject, Injectable } from '@angular/core';
import { ChatMessage } from '../../../models/chat';
import { canGenerateImages, ModelEntry, type ProviderConfig, type SdServerConfig } from '../../../models/chat-config';
import { getServerConfig } from '../../util/server-config';
import { normalizeProviderBaseUrl, isGoogleGeminiUrl } from '../../util/provider-url';
import { LlmLogService } from '../llm-log.service';
import { normalizeChatMessages, type MessagePart, type LlmImagePart } from '../llm-message';
import { readSseStream, type LlmChunk } from '../llm-sse';
import {
  buildResponsesPayload,
  normalizeResponsesBody,
  usesResponsesForCall,
  RESPONSES_PATH,
} from '../responses-api';
import {
  MuxUnavailableError,
  ProxyMuxClient,
  type ProxyResponse,
} from '../proxy-mux.client';

/**
 * Hard timeouts per attempt — a provider that hangs must never leave the UI
 * stuck in "Creating…".
 *
 * IMAGE renders are slow: a local SD server on CPU with 20+ steps at 1024²
 * can legitimately take many minutes. The backend proxy keeps the connection
 * alive with interim `102 Processing` responses while it waits, so the only
 * remaining ceiling is this client-side cap.
 */
const TEXT_TIMEOUT_MS = 20 * 60_000;
const IMAGE_TIMEOUT_MS = 30 * 60_000;

export interface ProviderRef {
  baseUrl: string;
  apiKey: string;
  /** Connection kind — selects the auth header scheme in `headers()`. */
  type?: ProviderConfig['type'];
  /** Stable Diffusion server generation settings. */
  sdServer?: SdServerConfig;
}

export interface CompletionRequest {
  provider: ProviderRef;
  model: ModelEntry;
  messages: ChatMessage[];
  /** Extra request params (temperature, thinking, stream, modalities, …). */
  extras?: Record<string, unknown>;
  /** True for image-generating completions (modalities + fallbacks). */
  imageCapable?: boolean;
  /** When imageCapable, force `modalities: ['image']` (route-fallback). */
  imageOnlyModalities?: boolean;
  /** Force `modalities: ['text']` (used by image-interpret so a multimodal
   *  model must answer with text, not a generated image). */
  textOnlyModalities?: boolean;
  signal?: AbortSignal;
  /** Streaming callback — raw chunks, unpaced (pacing is a view concern). */
  onChunk?: (chunk: LlmChunk) => void;
  /** Chat attribution for the log. */
  chat?: { id?: string; title?: string; usecase?: string; nodeId?: string };
  /** Per-attempt timeout in ms (default TEXT_TIMEOUT_MS). */
  timeoutMs?: number;
}

export interface ImagesRequest {
  provider: ProviderRef;
  model: ModelEntry;
  prompt: string;
  n?: number;
  signal?: AbortSignal;
  chat?: { id?: string; title?: string; usecase?: string; nodeId?: string };
  /** Per-attempt timeout in ms (default IMAGE_TIMEOUT_MS). */
  timeoutMs?: number;
}

export interface CompletionResult {
  /** Raw JSON body (for non-stream image calls; for streams a lookalike). */
  raw?: unknown;
  /** Assembled text for streaming calls ('' when non-stream). */
  content: string;
  thinking: string;
  /** Generated images assembled from the stream (''/[] when none). */
  images?: LlmImagePart[];
  /** The provider's whole-request usage block (streamed / raw), if any. */
  usage?: unknown;
  /** The recorded LLM-log entry of this call (for node attribution). */
  logEntry?: import('../llm-log.service').LlmLogEntry;
  /**
   * True when the response was actually an SSE stream and `onChunk` fired
   * live. False when a `stream: true` request was answered with a regular
   * NON-stream JSON body (a model/endpoint that cannot stream) or when the
   * request was non-stream from the start — in that case the caller must
   * evaluate the raw JSON directly instead of finalizing folded chunks.
   */
  streamed?: boolean;
}

export interface ImagesResult {
  /** Raw OpenAI-Images JSON body. */
  raw: unknown;
}

/** Typed transport error — the evaluator turns this into slot statuses. */
export interface TransportError {
  status: number;
  text: string;
  aborted?: boolean;
}

function defaultModalities(model: ModelEntry): string[] {
  const declared = model.architecture?.output_modalities ?? [];
  return declared.includes('text') ? ['text', 'image'] : ['image'];
}

/**
 * Derive image width/height for an SD server. An explicit resolution such as
 * "1024 × 1024" wins; otherwise a common aspect ratio is used.
 */
function sdDimensions(sd: SdServerConfig): [number, number] {
  const res = (sd.resolution ?? '').trim();
  const m = /^(\d+)\s*[×xX*]\s*(\d+)$/.exec(res);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w > 0 && h > 0) return [w, h];
  }
  switch ((sd.aspectRatio ?? '').trim()) {
    case '16:9': return [1024, 576];
    case '9:16': return [576, 1024];
    case '4:3': return [1024, 768];
    case '3:4': return [768, 1024];
    case '3:2': return [1024, 683];
    case '2:3': return [683, 1024];
    default: return [1024, 1024];
  }
}

/**
 * LlmTransport — PURE transport: sends requests to the completion or images
 * endpoint, maintains the log (LlmLogService), and handles EVERY retry that
 * is a transport concern:
 *   1. `modalities` field rejected          → retry chat completion w/o it
 *   2. OpenRouter modality-route 404        → retry asking for ['image'] only
 *   3. model served ONLY on /images         → retry via the images endpoint
 *   4. context-length overflow              → retry via the images endpoint
 *
 * It knows NOTHING about use cases, slots, or the chat — that is the
 * evaluators'/orchestrator's job. It NEVER throws a generation "result": a
 * failure is thrown as a TransportError for the evaluator to slot-ify.
 */
@Injectable({ providedIn: 'root' })
export class LlmTransportService {
  private readonly llmLog = inject(LlmLogService);
  /** Shared WebSocket carrying every proxy request (see proxy-mux.client). */
  private readonly mux = inject(ProxyMuxClient);

  // ------------------------------------------------------------------
  // Transport scaffolding — shared by the completion + images calls.
  // ------------------------------------------------------------------

  /**
   * Wire up the per-call hard timeout and the forwarding of the caller's
   * abort signal. Returns the controller plus a cleanup (clear the timer,
   * detach the abort listener) that the caller MUST run in `finally`.
   */
  private withAbort(
    req: { timeoutMs?: number; signal?: AbortSignal },
    defaultMs: number = TEXT_TIMEOUT_MS,
  ): {
    controller: AbortController;
    cleanup: () => void;
  } {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? defaultMs);
    const forwardAbort = (): void => controller.abort();
    if (req.signal) {
      if (req.signal.aborted) controller.abort();
      else req.signal.addEventListener('abort', forwardAbort, { once: true });
    }
    const cleanup = (): void => {
      clearTimeout(timer);
      if (req.signal) req.signal.removeEventListener('abort', forwardAbort);
    };
    return { controller, cleanup };
  }

  /**
   * POST a JSON payload to `url` under the provider's headers.
   *
   * Prefers the WebSocket multiplexer (one socket for ALL proxy traffic, so
   * long streams never exhaust the browser's 6-connections-per-origin pool)
   * and falls back to plain HTTP only when the socket cannot be established
   * (older server build, or a runtime without WebSocket support).
   */
  private async postJson(
    url: string,
    provider: ProviderRef,
    payload: Record<string, unknown>,
    controller: AbortController,
  ): Promise<ProxyResponse> {
    const headers = this.headers(provider);
    // A STREAMING call must advertise SSE. The proxy keeps non-SSE requests
    // alive with interim `102 Processing` responses while a slow upstream
    // produces nothing; on a real event stream those interims are pointless
    // and can confuse intermediaries, so it must be able to tell the two
    // apart (it checks exactly this header).
    if (payload['stream'] === true) headers['Accept'] = 'text/event-stream';
    if (this.mux.enabled()) {
      try {
        return await this.mux.request(url, headers, payload, controller.signal);
      } catch (err: unknown) {
        // Only a failed CONNECTION falls back — a request that reached the
        // server must never be silently retried over HTTP (double send).
        if (!(err instanceof MuxUnavailableError)) throw err;
      }
    }
    const config = getServerConfig();
    return fetch(`${config.proxyBase}${url}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  }

  /**
   * Guard a response: pass it through unchanged when `ok`; otherwise read the
   * error body, record it in the log, and throw it as a TransportError.
   */
  private async ensureOk(
    response: ProxyResponse,
    logEntry: import('../llm-log.service').LlmLogEntry,
    controller: AbortController,
  ): Promise<ProxyResponse> {
    if (response.ok) return response;
    const text = await response.text();
    this.llmLog.complete(logEntry, { error: { status: response.status, text } });
    throw { status: response.status, text, aborted: controller.signal.aborted } as TransportError;
  }

  /**
   * Normalize a thrown non-TransportError into a TransportError — a hard
   * timeout or caller abort gets descriptive text — record it in the log,
   * and re-throw it. Already-typed TransportErrors are re-thrown unchanged.
   */
  private throwTransportError(
    err: unknown,
    controller: AbortController,
    req: { timeoutMs?: number; signal?: AbortSignal },
    logEntry: import('../llm-log.service').LlmLogEntry,
    defaultMs: number = TEXT_TIMEOUT_MS,
  ): never {
    if ((err as TransportError).status !== undefined) throw err as TransportError;
    const aborting = controller.signal.aborted;
    const tErr: TransportError = {
      status: 0,
      text: aborting
        ? (req.signal?.aborted ? 'aborted' : `timed out after ${(req.timeoutMs ?? defaultMs) / 1000}s`)
        : String((err as Error)?.message ?? err),
      aborted: aborting,
    };
    if (!logEntry.completed) {
      this.llmLog.complete(logEntry, { error: { status: 0, text: tErr.text } });
    }
    throw tErr;
  }

  /**
   * One raw completion call (stream or non-stream). Returns parsed JSON for
   * non-stream, or a `{choices:[{message:{content}}]}` lookalike for stream
   * (an evaluator-friendly shape). Throws TransportError on any failure.
   * Streaming fires `onChunk` per raw SSE chunk.
   *
   * Providers of type `openai` speak the native Responses API (`/responses`);
   * every other OpenAI-compatible provider keeps `/chat/completions`. The
   * Responses body is normalized back into the Chat-Completions shape so the
   * evaluators remain endpoint-agnostic.
   *
   * When the Responses endpoint is NOT served (a local OpenAI-compatible
   * server typed `openai` answers 404/405), the call is retried ONCE through
   * the classic `/chat/completions` route (`forceChat`), so such setups keep
   * working instead of failing hard.
   */
  private async rawCompletion(
    req: CompletionRequest,
    opts: { forceChat?: boolean } = {},
  ): Promise<CompletionResult> {
    const payloadMessages = normalizeChatMessages([...req.messages]);
    const stream = req.extras?.['stream'] !== false;
    const useResponses = !opts.forceChat && usesResponsesForCall(req.provider, !!req.imageCapable);

    let payload: Record<string, unknown>;
    if (useResponses) {
      payload = buildResponsesPayload({
        modelId: req.model.modelId,
        messages: payloadMessages,
        extras: req.extras,
        stream,
        imageGeneration: !!req.imageCapable && !req.textOnlyModalities,
        imageOnly: !!req.imageOnlyModalities,
      });
    } else {
      payload = {
        model: req.model.modelId,
        messages: payloadMessages,
        ...req.extras,
      };
      if (req.imageCapable) payload['modalities'] = req.imageOnlyModalities ? ['image'] : defaultModalities(req.model);
      else if (req.textOnlyModalities) payload['modalities'] = ['text'];
      payload['stream'] = stream;
      if (stream) {
        // Ask OpenAI-compatible providers to emit a final chunk carrying the
        // whole-request usage block (tokens + cost) BEFORE [DONE], so streamed
        // calls show usage in the log too. A caller-provided stream_options
        // (e.g. to opt out) wins over this default.
        payload['stream_options'] = req.extras?.['stream_options'] ?? { include_usage: true };
      }
    }

    const logEntry = this.llmLog.record({
      kind: 'chat',
      modelId: req.model.modelId,
      provider: req.provider.baseUrl,
      chatId: req.chat?.id,
      chatTitle: req.chat?.title,
      nodeId: req.chat?.nodeId,
      usecase: req.chat?.usecase,
      endpoint: useResponses ? 'responses' : 'chat/completions',
      messages: payloadMessages.map(m => ({ role: m.role, content: m.content })),
      body: payload,
      extras: useResponses
        ? { ...(req.extras ?? {}), ...(req.imageCapable ? { image_generation: true } : {}) }
        : { ...(req.extras ?? {}), ...(req.imageCapable ? { modalities: payload['modalities'] } : {}) }
    });

    /** Responses bodies are normalized into the Completions shape evaluators expect. */
    const parsedBody = (raw: unknown): Record<string, unknown> =>
      useResponses ? normalizeResponsesBody(raw) : (raw as Record<string, unknown>);

    const { controller, cleanup } = this.withAbort(req);
    try {
      const response = await this.ensureOk(
        await this.postJson(useResponses ? RESPONSES_PATH : '/chat/completions', req.provider, payload, controller),
        logEntry,
        controller,
      );

      if (stream) {
        // A provider may ignore `stream: true` (a model/endpoint that cannot
        // stream) and answer with a regular `application/json` body instead
        // of an SSE stream. Detect that via the content-type and handle the
        // body as a NON-stream response — the full text / thinking / images
        // are already in the JSON, and the caller evaluates it directly.
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        // A plain `application/json` body in reply to a `stream: true` request
        // means the endpoint cannot stream and answered with the full response
        // (text/thinking/images already complete). Treat it as NON-stream.
        const isPlainJson = /application\/json/i.test(contentType) && !/event-stream/i.test(contentType);
        if (isPlainJson) {
          const raw = await response.json();
          const normalized = parsedBody(raw);
          this.llmLog.complete(logEntry, { response: raw });
          const usage = normalized['usage'];
          return { content: '', thinking: '', raw: normalized, usage, logEntry, streamed: false };
        }
        // Only the STREAMING path needs a readable body.
        if (!response.body) {
          const err: TransportError = { status: 0, text: 'No response body', aborted: controller.signal.aborted };
          this.llmLog.complete(logEntry, { error: { status: 0, text: err.text } });
          throw err;
        }
        const assembled = await readSseStream(response.body, req.onChunk).then(r => ({
          content: r.content.trim(),
          thinking: r.thinking.trim(),
          images: r.images,
          usage: r.usage
        }));
        // The log must show what the model actually returned — including any
        // generated images an image-capable model streamed back, and the
        // provider's final usage block (OpenAI include_usage) when present.
        this.llmLog.complete(logEntry, {
          response: {
            content: assembled.content,
            thinking: assembled.thinking,
            ...(assembled.images.length ? { images: assembled.images } : {}),
            ...(assembled.usage ? { usage: assembled.usage } : {})
          }
        });
        const raw = {
          choices: [{
            message: {
              role: 'assistant',
              content: assembled.content,
              ...(assembled.images.length ? { images: assembled.images } : {})
            }
          }]
        };
        return {
          content: assembled.content, thinking: assembled.thinking, images: assembled.images,
          raw, usage: assembled.usage, logEntry, streamed: true
        };
      }

      const raw = await response.json();
      const normalized = parsedBody(raw);
      this.llmLog.complete(logEntry, { response: raw });
      const usage = normalized['usage'];
      return { content: '', thinking: '', raw: normalized, usage, logEntry, streamed: false };
    } catch (err: unknown) {
      // The Responses endpoint is not served by this (local, OpenAI-
      // compatible) server → retry ONCE through the classic route.
      const tErr = err as TransportError;
      if (useResponses && !opts.forceChat && isMissingResponsesEndpoint(tErr)) {
        console.warn(`/responses unavailable (${tErr.status}) — retrying via /chat/completions`);
        return this.rawCompletion(req, { forceChat: true });
      }
      this.throwTransportError(err, controller, req, logEntry);
    } finally {
      cleanup();
    }
  }

  /**
   * One IMAGE-capable completion attempt WITH the graceful fallback tree.
   * Returns the full CompletionResult (raw + usage + logEntry) so the caller
   * can attribute tokens/cost to the answer node. The /images-endpoint
   * fallback reports no usage block — it is logged but contributes nothing.
   */
  private async imageCallOnce(req: CompletionRequest): Promise<CompletionResult> {
    if (req.provider.type === 'sd-server') {
      const prompt = lastUserPromptText(req.messages);
      const raw = await this.sdTxt2Img({
        provider: req.provider,
        model: req.model,
        prompt,
        n: req.extras?.['n'] as number | undefined,
        signal: req.signal,
        chat: req.chat,
        timeoutMs: req.timeoutMs
      });
      return { raw: raw.raw, content: '', thinking: '', streamed: false };
    }
    const run = (r: CompletionRequest): Promise<CompletionResult> => this.rawCompletion(r);
    try {
      return await run({ ...req, imageCapable: true });
    } catch (err: any) {
      const tErr = err as TransportError;
      const msg = String(tErr?.text ?? err?.message ?? err);

      // 1. Some providers reject the modalities field → retry once without it.
      if (/modalities/i.test(msg) && /unsupported|invalid|parameter|recognized|unknown/i.test(msg)) {
        return await run({ ...req, imageCapable: false });
      }
      // 2. OpenRouter route filter: asked text+image but only image is served.
      const wantsText = !!(req.model.architecture?.output_modalities ?? []).includes('text');
      if (wantsText && /No endpoints found that support the requested output modalit/i.test(msg)) {
        return await run({ ...req, imageOnlyModalities: true });
      }
      // 3. Model served ONLY on /images; 4. context overflow.
      if (this.shouldRouteToImages(msg)) {
        const prompt = lastUserPromptText(req.messages);
        if (prompt.trim()) {
          const routed = await this.images({
            provider: req.provider,
            model: req.model,
            prompt,
            signal: req.signal,
            chat: req.chat,
            timeoutMs: req.timeoutMs
          });
          return { raw: routed.raw, content: '', thinking: '', streamed: false };
        }
      }
      throw tErr;
    }
  }

  /**
   * IMAGE-GENERATING chat completion (single image / en-block / per-scene):
   * request body with modalities + the transport fallback tree. Returns the
   * raw JSON body so the evaluator can extract images.
   */
  async completeImage(req: Omit<CompletionRequest, 'imageCapable'>): Promise<unknown> {
    return (
      await this.imageCallOnce({
        ...req,
        imageCapable: true,
        extras: { ...req.extras, stream: false }
      })
    ).raw;
  }

  /**
   * Plain chat completion (text use cases + the planning pass). Streams when
   * `req.extras.stream` is not false, firing `onChunk` live. Returns a
   * CompletionResult (raw + assembled text/thinking).
   *
   * When `req.imageCapable` is set (an image-GENERATION model used as the
   * WRITING model of an answer flow), it is the image-capable completion with
   * `modalities` + the full fallback tree (`imageCallOnce`): a provider that
   * refuses chat completions routes to `/images`; a provider that cannot
   * stream routes through the non-stream retry. This is what lets send-* /
   * append produce a picture from an image model instead of an empty 200.
   */
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    if (req.imageCapable) {
      try {
        // Keep the raw JSON + the provider's usage/log entry so an
        // image-capable WRITE-model answer still gets its tokens/cost
        // attributed (the raw lookalike carries the assembled text).
        const result = await this.imageCallOnce({ ...req, imageCapable: true });
        return { ...result, content: '', thinking: '', streamed: false };
      } catch (err: any) {
        const tErr = err as TransportError;
        const msg = String(tErr?.text ?? err?.message ?? err);
        if (tErr?.aborted) throw err;
        // A provider that cannot stream may reject `stream: true`; retry once
        // without streaming (still image-capable → fallback tree applies).
        const wantsStream = (req.extras?.['stream'] ?? true) !== false;
        if (wantsStream && isStreamingUnsupported(msg)) {
          return this.complete({ ...req, extras: { ...req.extras, stream: false } });
        }
        throw err;
      }
    }

    try {
      return await this.rawCompletion({ ...req, imageCapable: false });
    } catch (err: any) {
      const tErr = err as TransportError;
      const msg = String(tErr?.text ?? err?.message ?? err);
      if (!tErr || tErr.aborted) throw err;

      // An image-GENERATION model used as a WRITING model (send-branch /
      // send-rewrite / append) is served ONLY on the /images endpoint and
      // rejects chat completions outright. Route to /images with the last
      // user prompt so the flow still gets the generated image(s) to attach
      // to the assistant node.
      if (isImagesEndpointHint(msg)) {
        const prompt = lastUserPromptText(req.messages);
        if (prompt.trim()) {
          const routed = await this.images({
            provider: req.provider,
            model: req.model,
            prompt,
            signal: req.signal,
            chat: req.chat,
            timeoutMs: req.timeoutMs
          });
          return { raw: routed.raw, content: '', thinking: '', streamed: false };
        }
      }

      // A model/endpoint that cannot stream may REJECT `stream: true` with a
      // provider error instead of ignoring it. Retry ONCE without streaming —
      // the raw body is then a complete JSON response evaluated as such. The
      // retry goes through complete() again so it also benefits from the
      // /images routing above.
      const wantsStream = (req.extras?.['stream'] ?? true) !== false;
      if (wantsStream && isStreamingUnsupported(msg)) {
        return this.complete({ ...req, extras: { ...req.extras, stream: false } });
      }
      throw err;
    }
  }

  /** OpenRouter-Images endpoint: `{ model, prompt, n }`. Returns raw JSON. */
  async images(req: ImagesRequest): Promise<ImagesResult> {
    if (req.provider.type === 'sd-server') {
      return this.sdTxt2Img(req);
    }
    const payload = {
      model: req.model.modelId,
      prompt: req.prompt,
      ...(req.n && req.n > 1 ? { n: req.n } : {})
    };
    const logEntry = this.llmLog.record({
      kind: 'image',
      modelId: req.model.modelId,
      provider: req.provider.baseUrl,
      chatId: req.chat?.id,
      chatTitle: req.chat?.title,
      nodeId: req.chat?.nodeId,
      usecase: req.chat?.usecase,
      endpoint: 'images',
      prompt: req.prompt,
      body: payload,
      extras: req.n && req.n > 1 ? { n: req.n } : {}
    });

    const { controller, cleanup } = this.withAbort(req, IMAGE_TIMEOUT_MS);
    try {
      const response = await this.ensureOk(
        await this.postJson('/images', req.provider, payload, controller),
        logEntry,
        controller,
      );
      const raw = await response.json();
      this.llmLog.complete(logEntry, { response: raw });
      return { raw };
    } catch (err: unknown) {
      this.throwTransportError(err, controller, req, logEntry, IMAGE_TIMEOUT_MS);
    } finally {
      cleanup();
    }
  }

  /**
   * Stable Diffusion server (A1111-compatible) text-to-image call.
   * Sends the configured generation settings to `/sdapi/v1/txt2img`.
   */
  private async sdTxt2Img(req: ImagesRequest): Promise<ImagesResult> {
    const sd = req.provider.sdServer ?? {};
    const [width, height] = sdDimensions(sd);
    const checkpoint = sd.model || req.model.modelId;
    const count = Math.max(1, sd.imageCount ?? req.n ?? 1);
    const payload: Record<string, unknown> = {
      prompt: req.prompt,
      model: checkpoint,
      aspect_ratio: sd.aspectRatio,
      resolution: sd.resolution,
      width,
      height,
      cfg_scale: sd.cfg,
      steps: sd.steps,
      // A1111-compatible: one pass renders `batch_size` images.
      batch_size: count,
      n_iter: 1,
      seed: sd.seed,
      sampler_name: sd.sampler,
      scheduler: sd.scheduler,
      upscaler: sd.upscaler,
      ip_adapter_strength: sd.ipAdapterStrength,
      clip_skip: sd.clipSkip,
      control: sd.control,
      cache: sd.cache,
      lora: sd.lora
    };
    // A1111-compatible servers switch the checkpoint via `override_settings`.
    if (checkpoint && checkpoint !== 'default') {
      payload['override_settings'] = { sd_model_checkpoint: checkpoint };
    }
    const logEntry = this.llmLog.record({
      kind: 'image',
      modelId: req.model.modelId,
      provider: req.provider.baseUrl,
      chatId: req.chat?.id,
      chatTitle: req.chat?.title,
      nodeId: req.chat?.nodeId,
      usecase: req.chat?.usecase,
      endpoint: 'sdapi/v1/txt2img',
      prompt: req.prompt,
      body: payload,
      extras: {}
    });

    const { controller, cleanup } = this.withAbort(req, IMAGE_TIMEOUT_MS);
    try {
      const response = await this.ensureOk(
        await this.postJson('/sdapi/v1/txt2img', req.provider, payload, controller),
        logEntry,
        controller,
      );
      const raw = await response.json();
      this.llmLog.complete(logEntry, { response: raw });
      return { raw };
    } catch (err: unknown) {
      this.throwTransportError(err, controller, req, logEntry, IMAGE_TIMEOUT_MS);
    } finally {
      cleanup();
    }
  }

  private headers(provider: ProviderRef): Record<string, string> {
    const effectiveType = provider.type === 'gemini' || isGoogleGeminiUrl(provider.baseUrl)
      ? 'gemini'
      : provider.type ?? 'custom';
    const base = {
      'Content-Type': 'application/json',
      'x-target-base': normalizeProviderBaseUrl(effectiveType, provider.baseUrl),
      'HTTP-Referer': 'https://chat-client.local',
      'X-Title': 'ChapterDesk'
    };
    switch (effectiveType) {
      case 'gemini':
        return { ...base, 'x-goog-api-key': provider.apiKey };
      case 'anthropic':
        return { ...base, 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' };
      default:
        // Keyless providers (e.g. a local SD server) must not get an empty
        // `Authorization: Bearer ` header — some servers reject it.
        return (provider.apiKey || '').trim()
          ? { ...base, Authorization: `Bearer ${provider.apiKey}` }
          : base;
    }
  }

  private shouldRouteToImages(text: string): boolean {
    return (
      /cannot be used with the chat\/completions endpoint|use the \/api\/v1\/images endpoint|images endpoint instead/i.test(text)
      || /maximum context length|context length is|reduce the length|requested about \d+ tokens|too many tokens/i.test(text)
    );
  }
}

/**
 * True when a failed Responses call means the ENDPOINT is missing (a local
 * OpenAI-compatible server typed `openai`) rather than the MODEL being
 * unavailable. Deliberately narrow: "No endpoints found for model" (an
 * OpenRouter model-availability 404) must NOT switch protocols.
 */
export function isMissingResponsesEndpoint(err: { status?: number; text?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.status === 405) return true; // Method Not Allowed
  if (err.status !== 404) return false;
  const text = String(err.text ?? '');
  return /unknown request url|unknown url|no such route|cannot post|unsupported endpoint|endpoint not (found|supported)|404 page not found|method not allowed/i.test(text);
}

/**
 * True when a provider error text means the model is an image-GENERATION
 * model served only via the images endpoint (not chat completions) — the text
 * path then routes to `/images` with the last user prompt. Deliberately
 * narrower than `shouldRouteToImages` (which also matches context overflow):
 * routing a plain TEXT completion to /images is only right when the provider
 * itself tells us the model lives on that endpoint.
 */
export function isImagesEndpointHint(text: string): boolean {
  return (
    /cannot be used with the chat\/completions endpoint|use the \/api\/v1\/images endpoint|images endpoint instead/i.test(text)
  );
}

/**
 * True when a provider error text means the model/endpoint rejected
 * `stream: true` (it cannot stream) — used to retry once without streaming.
 */
export function isStreamingUnsupported(text: string): boolean {
  return (
    /stream/i.test(text) &&
    /not support|unsupported|does not|cannot|can't|disabled|invalid|not allowed|unavailable|not available|not permitted|not enabled/i.test(text)
  );
}

/** The exact last user-prompt text (used to record exact prompts). */
export function lastUserPromptText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      const text = (m.content as MessagePart[])
        .filter(p => p.type === 'text' && p.text)
        .map(p => (p as { text: string }).text)
        .join('\n\n');
      if (text.trim()) return text;
    }
  }
  return '';
}

export const canExtractImage = canGenerateImages;