import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { CHAT_API } from '../../api/chat-api.token';
import { InMemoryChatApi } from '../../../../test-helpers/in-memory-chat-api';
import { makeChat, makeNode, seedApi } from '../../../../test-helpers/factories';
import { ChatService } from '../chat/chat.service';
import { I18nService } from '../i18n/i18n.service';
import { LlmFlowRunner } from '../llm/orchestration';
import { SettingsService } from '../settings/settings.service';
import { PostprocessDialogService } from './postprocess-dialog.service';
import {
  POSTPROCESS_CHAT_KEY,
  POSTPROCESS_STEP_KEY,
  PostprocessService,
} from './postprocess.service';
import { GenerationSettingsService } from '../settings/generation-settings.service';

const CHAT_ID = 'chat-1';

describe('PostprocessService', () => {
  let api: InMemoryChatApi;
  let chatService: ChatService;
  let dialog: { open: ReturnType<typeof vi.fn>; current: ReturnType<typeof vi.fn> };
  let runner: { run: ReturnType<typeof vi.fn> };
  let service: PostprocessService;

  async function setup(
    nodes: ReturnType<typeof makeNode>[],
    seed: { instruction?: string; auto?: boolean } = {},
  ): Promise<void> {
    TestBed.resetTestingModule();
    // The service reads its remembered input when it is CONSTRUCTED — seed the
    // dialog memory / switch before the first inject.
    if (seed.instruction !== undefined) {
      // The instruction is a PER-STORY setting: seed this chat's override.
      localStorage.setItem(POSTPROCESS_CHAT_KEY, JSON.stringify({
        [CHAT_ID]: {
          instruction: seed.instruction,
          modelId: 'alpha/model',
          providerId: 'prov-1',
        },
      }));
    }
    if (seed.auto) localStorage.setItem(POSTPROCESS_STEP_KEY, '1');
    api = new InMemoryChatApi();
    const now = new Date().toISOString();
    seedApi(api, {
      providers: [{ id: 'prov-1', type: 'custom', baseUrl: 'https://example.test/v1' }],
      models: [{ id: 'm-1', displayName: 'Alpha', modelId: 'alpha/model' }],
    });
    api.chats.push(makeChat({ id: CHAT_ID, title: 'Story', created_at: now, updated_at: now }));
    api.nodes = nodes.map(n => ({ ...n, chatId: CHAT_ID }));

    dialog = {
      open: vi.fn(async () => ({
        instruction: 'Tighten the prose.',
        scope: 'chat',
        includeHistory: false,
        includeFollowing: false,
        modelId: 'alpha/model',
        providerId: 'prov-1',
      })),
      current: vi.fn(() => null),
    };
    runner = {
      run: vi.fn(async () => ({
        flow: { status: 'ok', value: { answerNodeId: 'postprocessed' } },
      })),
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        { provide: CHAT_API, useValue: api },
        { provide: PostprocessDialogService, useValue: dialog },
        { provide: LlmFlowRunner, useValue: runner },
      ],
    }).compileComponents();
    TestBed.inject(I18nService).setLocale('en');
    await TestBed.inject(SettingsService).loadAll();
    chatService = TestBed.inject(ChatService);
    await chatService.loadChats();
    await chatService.selectChat(CHAT_ID);
    service = TestBed.inject(PostprocessService);
  }

  beforeEach(() => {
    localStorage.clear();
  });

  const storyNodes = () => [
    makeNode({ id: 'q1', role: 'user', content: 'Direction' }),
    makeNode({ id: 'a1', parentId: 'q1', role: 'assistant', content: 'Chapter one', isCurrent: true }),
    makeNode({ id: 'd1', parentId: 'a1', role: 'user', content: 'Next', isCurrent: true }),
    makeNode({ id: 'a2', parentId: 'd1', role: 'assistant', content: 'Chapter two', isCurrent: true }),
  ];

  it('the step switch is OFF by default and has no remembered instruction', async () => {
    await setup(storyNodes());
    expect(service.stepActive()).toBe(false);
    expect(service.stepAvailable()).toBe(false);
    expect(service.autoEnabled()).toBe(false);
  });

  it('openForNode() runs the send-postprocess flow for ONE chapter', async () => {
    await setup(storyNodes());
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    await service.openForNode(node);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    const state = dialog.open.mock.calls[0][0] as { targetCount: number; batch: boolean };
    expect(state.targetCount).toBe(1);
    expect(state.batch).toBe(false);

    expect(runner.run).toHaveBeenCalledTimes(1);
    const build = runner.run.mock.calls[0][0] as {
      usecase: string;
      vars: Record<string, unknown>;
    };
    expect(build.usecase).toBe('send-postprocess');
    expect(build.vars['specification']).toBe('Tighten the prose.');
    expect(build.vars['includeContent']).toBe(true);
    expect(build.vars['modelId']).toBe('alpha/model');
    expect(build.vars['providerId']).toBe('prov-1');
    // Both send-along boxes are OFF by default → no history, no following text.
    expect(build.vars['includeHistory']).toBe(false);
    expect(build.vars['includeFollowing']).toBe(false);
    expect(build.vars['followingText']).toBe('');
    // The single-chapter run cleaned up its own operation.
    expect(chatService.batchProgress()).toBeNull();
  });

  it('sends history / following text when the dialog boxes are ticked', async () => {
    await setup(storyNodes());
    dialog.open.mockResolvedValueOnce({
      instruction: 'Tighten the prose.',
      includeHistory: true,
      includeFollowing: true,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    });
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    await service.openForNode(node);

    const build = runner.run.mock.calls[0][0] as { vars: Record<string, unknown> };
    expect(build.vars['includeHistory']).toBe(true);
    expect(build.vars['includeFollowing']).toBe(true);
    // The following chapter travels along so the revision stays consistent.
    expect(build.vars['followingText']).toContain('Chapter two');
  });

  it('openInstruction() stores the instruction without revising anything', async () => {
    await setup(storyNodes());

    await expect(service.openInstruction()).resolves.toBe(true);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    // Instruction-only: no target → nothing is revised.
    expect((dialog.open.mock.calls[0][0] as { targetCount: number }).targetCount).toBe(0);
    expect(runner.run).not.toHaveBeenCalled();
    expect(service.stepAvailable()).toBe(true);
    expect(service.instruction()).toBe('Tighten the prose.');
  });

  it('toggleStep() enters the instruction first, then switches the step pass on', async () => {
    await setup(storyNodes());

    await service.toggleStep();

    // Nothing remembered → the dialog was shown and the switch is now ON.
    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(service.stepActive()).toBe(true);
    expect(service.autoEnabled()).toBe(true);
    expect(localStorage.getItem(POSTPROCESS_STEP_KEY)).toBe('1');
    expect(runner.run).not.toHaveBeenCalled();

    // A second toggle switches it straight off (no dialog).
    await service.toggleStep();
    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect(service.stepActive()).toBe(false);
    expect(localStorage.getItem(POSTPROCESS_STEP_KEY)).toBe('0');
  });

  it('toggleStep() stays OFF when the instruction dialog is cancelled', async () => {
    await setup(storyNodes());
    dialog.open.mockResolvedValueOnce(null);

    await service.toggleStep();

    expect(service.stepActive()).toBe(false);
    expect(service.autoEnabled()).toBe(false);
  });

  it('toggleStep() ALWAYS shows the dialog, even when an instruction is remembered', async () => {
    await setup(storyNodes(), { instruction: 'Remembered tightening.' });

    await service.toggleStep();

    // The settings can be reviewed/changed every time the step pass is turned
    // on — the dialog is seeded with the remembered instruction.
    expect(dialog.open).toHaveBeenCalledTimes(1);
    const state = dialog.open.mock.calls[0][0] as { targetCount: number; instruction: string };
    expect(state.targetCount).toBe(0);
    expect(state.instruction).toBe('Remembered tightening.');
    expect(runner.run).not.toHaveBeenCalled();
    expect(service.stepActive()).toBe(true);
  });

  it('editSettings() opens the dialog without touching the switch or running anything', async () => {
    await setup(storyNodes());

    await expect(service.editSettings()).resolves.toBe(true);

    expect(dialog.open).toHaveBeenCalledTimes(1);
    expect((dialog.open.mock.calls[0][0] as { targetCount: number }).targetCount).toBe(0);
    expect(service.stepActive()).toBe(false);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('stores the confirmed config FOR THIS STORY and re-seeds the next dialog', async () => {
    await setup(storyNodes());
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    await service.openForNode(node);
    expect(JSON.parse(localStorage.getItem(POSTPROCESS_CHAT_KEY) ?? '{}')).toEqual({
      [CHAT_ID]: {
        instruction: 'Tighten the prose.',
        modelId: 'alpha/model',
        providerId: 'prov-1',
      },
    });

    // The next open seeds the per-story config.
    await service.openForNode(node);
    const state = dialog.open.mock.calls[1][0] as { instruction: string; modelId: string; scope: string };
    expect(state.instruction).toBe('Tighten the prose.');
    expect(state.modelId).toBe('alpha/model');
    expect(state.scope).toBe('chat');
  });

  it('saving to "all stories" writes the Settings task and drops the story override', async () => {
    await setup(storyNodes());
    const generation = TestBed.inject(GenerationSettingsService);
    dialog.open.mockResolvedValueOnce({
      instruction: 'Tighten the prose.',
      scope: 'global',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    });
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    await service.openForNode(node);

    expect(generation.get('postprocess')).toMatchObject({
      providerId: 'prov-1',
      modelId: 'alpha/model',
      prompt: 'Tighten the prose.',
    });
    expect(service.chatConfig(CHAT_ID)).toBeNull();
    expect(service.globalConfig().instruction).toBe('Tighten the prose.');
    expect(service.stepAvailable()).toBe(true);
  });

  it('inherits the global Settings instruction when the story has none', async () => {
    await setup(storyNodes());
    TestBed.inject(GenerationSettingsService).update('postprocess', {
      providerId: 'prov-1',
      modelId: 'alpha/model',
      prompt: 'Global tighten.',
    });

    expect(service.chatConfig(CHAT_ID)).toBeNull();
    expect(service.instructionFor(CHAT_ID)).toBe('Global tighten.');
    expect(service.stepAvailable()).toBe(true);

    await service.postprocessStep(CHAT_ID, 'a1', new AbortController().signal);
    const build = runner.run.mock.calls[0][0] as { vars: Record<string, unknown> };
    expect(build.vars['specification']).toBe('Global tighten.');
  });

  it('does nothing when the dialog is cancelled', async () => {
    await setup(storyNodes());
    dialog.open.mockResolvedValueOnce(null);
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    await service.openForNode(node);

    expect(runner.run).not.toHaveBeenCalled();
    expect(chatService.batchProgress()).toBeNull();
  });

  // ------------------------------------------------------------------
  // Automatic STEP post-processing
  // ------------------------------------------------------------------

  it('autoEnabled() needs BOTH the switch and a remembered instruction', async () => {
    await setup(storyNodes(), { instruction: 'Tighten.' });
    expect(service.stepAvailable()).toBe(true);
    expect(service.autoEnabled()).toBe(false); // switch off by default

    service.setStepActive(true);
    expect(service.stepActive()).toBe(true);
    expect(service.autoEnabled()).toBe(true);
    expect(localStorage.getItem(POSTPROCESS_STEP_KEY)).toBe('1');

    service.setStepActive(false);
    expect(localStorage.getItem(POSTPROCESS_STEP_KEY)).toBe('0');
  });

  it('autoEnabled() stays false when no instruction was ever entered', async () => {
    await setup(storyNodes(), { auto: true });
    expect(service.stepAvailable()).toBe(false);
    expect(service.autoEnabled()).toBe(false);
  });

  it('postprocessStep() revises ONE section with the remembered instruction only', async () => {
    await setup(storyNodes(), { instruction: 'Tighten.', auto: true });
    const node = chatService.nodes().find(n => n.id === 'a1')!;

    const newId = await service.postprocessStep(CHAT_ID, node.id, new AbortController().signal);

    expect(newId).toBe('postprocessed');
    const build = runner.run.mock.calls[0][0] as {
      usecase: string;
      vars: Record<string, unknown>;
    };
    expect(build.usecase).toBe('send-postprocess');
    expect(build.vars['specification']).toBe('Tighten.');
    // The automatic pass sends the text only — no history, no following text.
    expect(build.vars['includeHistory']).toBe(false);
    expect(build.vars['includeFollowing']).toBe(false);
    expect(build.vars['followingText']).toBe('');
    expect(build.vars['modelId']).toBe('alpha/model');
    expect(build.vars['providerId']).toBe('prov-1');
    // No chat operation of its own — the batch owns it.
    expect(chatService.batchProgress()).toBeNull();
  });

  it('postprocessStep() skips on a hard-stopped signal', async () => {
    await setup(storyNodes(), { instruction: 'Tighten.', auto: true });
    const controller = new AbortController();
    controller.abort();

    expect(await service.postprocessStep(CHAT_ID, 'a1', controller.signal)).toBeNull();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('postprocessStep() swallows a failure so the surrounding batch keeps going', async () => {
    await setup(storyNodes(), { instruction: 'Tighten.', auto: true });
    runner.run.mockImplementationOnce(async () => {
      throw new Error('boom');
    });

    expect(await service.postprocessStep(CHAT_ID, 'a1', new AbortController().signal)).toBeNull();
  });

  it('postprocessStep() returns the NEW version id (the chain continues from it)', async () => {
    await setup(storyNodes(), { instruction: 'Tighten.', auto: true });

    const newId = await service.postprocessStep(CHAT_ID, 'a1', new AbortController().signal);

    expect(newId).toBe('postprocessed');
    // The pass runs inside the CALLER's operation: no progress of its own.
    expect(chatService.batchProgress()).toBeNull();
  });
});
