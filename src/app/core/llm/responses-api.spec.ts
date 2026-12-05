import { describe, expect, it } from 'vitest';
import {
  buildResponsesPayload,
  normalizeResponsesBody,
  usesResponsesApi,
  usesResponsesForCall
} from './responses-api';

describe('usesResponsesApi', () => {
  it('is true for the native openai and openrouter provider kinds', () => {
    expect(usesResponsesApi({ type: 'openai' })).toBe(true);
    expect(usesResponsesApi({ type: 'openrouter' })).toBe(true);
    expect(usesResponsesApi({ type: 'custom' })).toBe(false);
    expect(usesResponsesApi({ type: 'gemini' })).toBe(false);
    expect(usesResponsesApi(null)).toBe(false);
  });

  it('recognizes OpenAI / OpenRouter base URLs regardless of the stored kind', () => {
    expect(usesResponsesApi({ type: 'custom', baseUrl: 'https://api.openai.com/v1' })).toBe(true);
    expect(usesResponsesApi({ type: 'custom', baseUrl: 'https://openrouter.ai/api/v1' })).toBe(true);
    expect(usesResponsesApi({ type: 'custom', baseUrl: 'http://localhost:1234/v1' })).toBe(false);
  });
});

describe('usesResponsesForCall', () => {
  it('keeps image-capable OpenRouter calls on the classic route', () => {
    // OpenRouter image models live on /images or chat-completion modalities —
    // never on the Responses API.
    expect(usesResponsesForCall({ type: 'openrouter' }, true)).toBe(false);
    expect(usesResponsesForCall({ type: 'openrouter' }, false)).toBe(true);
  });

  it('uses Responses for OpenAI image models too', () => {
    expect(usesResponsesForCall({ type: 'openai', baseUrl: 'https://api.openai.com/v1' }, true)).toBe(true);
  });
});

describe('buildResponsesPayload', () => {
  it('moves system messages to instructions and builds input items', () => {
    const payload = buildResponsesPayload({
      modelId: 'gpt-4o',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' }
      ],
      stream: true
    });
    expect(payload['model']).toBe('gpt-4o');
    expect(payload['instructions']).toBe('Be concise.');
    expect(payload['input']).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' }
    ]);
    expect(payload['stream']).toBe(true);
    expect(payload['messages']).toBeUndefined();
  });

  it('maps text / image / file parts and strips data-url prefixes from files', () => {
    const payload = buildResponsesPayload({
      modelId: 'gpt-4o',
      // `file` parts are produced by normalizeChatMessages at runtime; the
      // ChatMessage type only advertises text/image parts.
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'Look' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,QQ==' } },
          { type: 'file', file: { filename: 'doc.pdf', file_data: 'data:application/pdf;base64,QUJD' } }
        ]
      }] as unknown as Parameters<typeof buildResponsesPayload>[0]['messages'],
      stream: false
    });
    expect(payload['input']).toEqual([{
      role: 'user',
      content: [
        { type: 'input_text', text: 'Look' },
        { type: 'input_image', image_url: 'data:image/png;base64,QQ==' },
        { type: 'input_file', filename: 'doc.pdf', file_data: 'QUJD' }
      ]
    }]);
  });

  it('maps supported extras, converts max_tokens and drops chat-only parameters', () => {
    const payload = buildResponsesPayload({
      modelId: 'gpt-4o',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: false,
      extras: {
        temperature: 0.4,
        top_p: 0.9,
        top_k: 40,
        max_tokens: 100,
        modalities: ['text'],
        stream_options: { include_usage: true },
        include_reasoning: true
      }
    });
    expect(payload['temperature']).toBe(0.4);
    expect(payload['top_p']).toBe(0.9);
    expect(payload['max_output_tokens']).toBe(100);
    expect(payload['reasoning']).toEqual({ summary: 'auto' });
    expect(payload['top_k']).toBeUndefined();
    expect(payload['modalities']).toBeUndefined();
    expect(payload['stream_options']).toBeUndefined();
    expect(payload['include_reasoning']).toBeUndefined();
  });

  it('adds the hosted image_generation tool for image-capable models', () => {
    const payload = buildResponsesPayload({
      modelId: 'gpt-image-1',
      messages: [{ role: 'user', content: 'Draw' }],
      stream: false,
      imageGeneration: true,
      imageOnly: true
    });
    expect(payload['tools']).toEqual([{ type: 'image_generation' }]);
    expect(payload['tool_choice']).toEqual({ type: 'image_generation' });
  });
});

describe('normalizeResponsesBody', () => {
  it('passes an already chat-completions-shaped body through unchanged', () => {
    const body = { choices: [{ message: { role: 'assistant', content: 'Hi' } }] };
    expect(normalizeResponsesBody(body)).toEqual(body);
  });

  it('flattens output items into a completions-like message', () => {
    const normalized = normalizeResponsesBody({
      object: 'response',
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'hm.' }] },
        { type: 'message', role: 'assistant', content: [
          { type: 'output_text', text: 'The ' },
          { type: 'output_text', text: 'answer.' }
        ] },
        { type: 'image_generation_call', result: 'QUJD' }
      ],
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 }
    });

    const message = (normalized['choices'] as { message: Record<string, unknown> }[])[0].message;
    expect(message['content']).toBe('The answer.');
    expect(message['reasoning']).toBe('hm.');
    expect((message['images'] as { image_url: { url: string } }[])[0].image_url.url)
      .toBe('data:image/png;base64,QUJD');
    expect(normalized['usage']).toEqual({ input_tokens: 2, output_tokens: 3, total_tokens: 5 });
  });

  it('carries a refusal through', () => {
    const normalized = normalizeResponsesBody({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'No.' }] }]
    });
    const message = (normalized['choices'] as { message: Record<string, unknown> }[])[0].message;
    expect(message['refusal']).toBe('No.');
  });
});
