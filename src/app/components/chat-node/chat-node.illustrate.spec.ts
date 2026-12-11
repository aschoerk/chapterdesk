import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';
import { decodeDataUrlToText } from '../../core/llm/llm-message';
import { makeModel } from '../../../../test-helpers/factories';

describe('ChatNodeComponent — illustrate', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('illustrate', () => {
    it('is only enabled on assistant nodes with content', () => {
      const dir = node({ id: 'q1', content: 'Night train, Mara at the window.' });
      t.createFixture(dir);
      // Directions no longer offer illustration.
      expect(t.component.canIllustrate()).toBe(false);

      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'The letter…',
      });
      t.createFixture(a1);
      expect(t.component.canIllustrate()).toBe(true);

      const empty = node({ id: 'a2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: '   ' });
      t.createFixture(empty);
      expect(t.component.canIllustrate()).toBe(false);
    });

    it('generates a picture for the current chapter and attaches it', async () => {
      const q1 = node({ id: 'q1', content: 'Night train, Mara at the window.' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Mara folds the letter and watches the conductor pass.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Routes through the orchestration `render-node` use case (count 1,
      // current-text only). The fixture presses the button on the DIRECTION
      // node, but the beat to depict is the ASSISTANT chapter that follows the
      // direction — its content is the scene override, not the direction text.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { content?: string; count?: number; modelId?: string };
      };
      expect(build.usecase).toBe('render-node');
      expect(build.vars?.content).toBe('Mara folds the letter and watches the conductor pass.');
      expect(build.vars?.modelId).toBe('alpha/model');

      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length).toBe(2);
      expect(chapter.attachments![0].name).toBe('illustration-1.png');
      expect(chapter.attachments![0].mimeType).toBe('image/png');
      // Companion text attachment with the exact prompt used.
      expect(chapter.attachments![1].name).toBe('prompt-1.txt');
      expect(chapter.attachments![1].mimeType).toBe('text/plain');
      expect(decodeDataUrlToText(chapter.attachments![1].dataUrl)).toContain(
        'Mara folds the letter and watches the conductor pass.',
      );
      expect(t.emitted).toContain(chapter.id);
    });

    it('attaches the picture to the chapter itself when invoked on a chapter', async () => {
      const q1 = node({ id: 'q1', content: 'A prov night-train that never quite arrives.' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'The carriage sways; weak tea on the fold-out table.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(a1);
      await t.component.illustrate();
      t.fixture.detectChanges();

      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length).toBe(2);
      expect(chapter.attachments![0].dataUrl).toContain('data:image/png');
      expect(chapter.attachments![1].name).toBe('prompt-1.txt');
      expect(decodeDataUrlToText(chapter.attachments![1].dataUrl)).toContain(
        'The carriage sways; weak tea on the fold-out table.',
      );
    });

    it('propagates pure picture mode into generateImage (forces planning)', async () => {
      const q1 = node({ id: 'q1', content: 'A mild direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // The user enabled the "pure picture mode" check button in the dialog.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: true,
        historyMode: 'single',
        planDescriptions: false,
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Pure picture mode + count 1 → planned-enblock: the image model may
      // only ever see the derived descriptions, so the planning pass runs even
      // for a single picture (purePictures flag carried into the vars).
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { purePictures?: boolean; content?: string };
      };
      expect(build.vars?.purePictures).toBe(true);
      expect(build.usecase).toBe('planned-enblock');
    });

    it('seeds the illustrate dialog with the default rendering model', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(t.illustrateDialog.open).toHaveBeenCalledWith({
        modelId: 'alpha/model',
        providerId: 'prov-1'
      });
    });

    it('seeds the dialog with a MARKED fragment and depicts only that marked part', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Mara folds the letter, then watches the conductor pass.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(a1);
      t.fixture.detectChanges();

      // The user MARKED "the conductor" in the rendered chapter content.
      const mark = 'the conductor';
      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => mark,
      } as unknown as Selection);

      // The dialog confirms with the (editable) marked text as the scene.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'single',
        planDescriptions: true,
        sceneText: mark,
      });

      await t.component.illustrate();
      t.fixture.detectChanges();

      // The mark seeded the dialog's "Scene to depict" field.
      expect(t.illustrateDialog.open).toHaveBeenCalledWith({
        modelId: 'alpha/model',
        providerId: 'prov-1',
        sceneText: mark,
      });
      // And the marked text (not the whole chapter) became the scene override,
      // so ALL illustration use cases depict exactly that marked part.
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { content?: string };
      };
      expect(build.vars?.content).toBe(mark);
    });

    it('captures a MARKED fragment from the editor textarea while editing', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Mara folds the letter, then watches the conductor pass.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(a1);
      await t.startEditing(a1);
      t.fixture.detectChanges();

      // Mark "the conductor" inside the editor's textarea.
      const start = a1.content!.indexOf('the conductor');
      const end = start + 'the conductor'.length;
      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      ta.value = t.component.contentDraft();
      ta.setSelectionRange(start, end);

      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'single',
        planDescriptions: true,
        sceneText: 'the conductor',
      });

      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(t.illustrateDialog.open).toHaveBeenCalledWith({
        modelId: 'alpha/model',
        providerId: 'prov-1',
        sceneText: 'the conductor',
      });
      const build = t.runner.run.mock.calls[0][0] as { vars?: { content?: string } };
      expect(build.vars?.content).toBe('the conductor');
    });

    it('uses the whole chapter as the scene when nothing is marked', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'The beam swings across the bay.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(a1);
      t.fixture.detectChanges();

      // No mark (jsdom selection is collapsed) and the dialog returns no
      // sceneText → the whole chapter content is the scene (classic behavior).
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'single',
        planDescriptions: true
      });

      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(t.illustrateDialog.open).toHaveBeenCalledWith({
        modelId: 'alpha/model',
        providerId: 'prov-1'
      });
      const build = t.runner.run.mock.calls[0][0] as { vars?: { content?: string } };
      expect(build.vars?.content).toBe('The beam swings across the bay.');
    });

    it('uses the image model selected in the dialog instead of the default', async () => {
      // Enable a second, image-capable model to pick from.
      t.api.models.push(makeModel({
        id: 'm-img',
        displayName: 'Image Cap',
        modelId: 'beta/image',
        providerId: 'prov-1',
        architecture: { input_modalities: ['text'], output_modalities: ['image'] }
      }));
      await t.settings.loadAll();

      const q1 = node({ id: 'q1', content: 'A lighthouse at dusk.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'The beam swings.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // The user picks a different image model in the dialog.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: 'beta/image',
        providerId: 'prov-1',
        historyMode: 'single',
        planDescriptions: true
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // The dialog-selected model is forwarded into the orchestration vars so
      // the runner resolves THAT image model, not the default task model.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { modelId?: string; providerId?: string; content?: string };
      };
      expect(build.vars?.modelId).toBe('beta/image');
      expect(build.vars?.providerId).toBe('prov-1');
    });

    it('forwards the full-chat historyMode as the render-full use case for a single picture', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // User chose "Full chat up to this point" in the dialog.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'full'
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // historyMode 'full' + count 1 → render-full (current node + full chat).
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string };
      expect(build.usecase).toBe('render-full');
    });

    it('forwards a window historyMode as the render-window use case with the chosen node count', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // User chose "Last beats up to this point" (6 beats) in the dialog.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'window',
        historyNodes: 6
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // historyMode 'window' + count 1 → render-window (current node + window).
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { historyNodes?: number };
      };
      expect(build.usecase).toBe('render-window');
      expect(build.vars?.historyNodes).toBe(6);
    });

    it('forwards the STORYBOARD window width for a storyboard use case', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // Storyboard (count 4) with the window mode: the storyboard-specific
      // width (10) wins over the single-picture width (6).
      t.illustrateDialog.open.mockResolvedValue({
        count: 4,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'window',
        historyNodes: 6,
        storyboardHistoryNodes: 10
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { historyNodes?: number };
      };
      expect(build.usecase).toBe('planned-scenes'); // storyboard use case
      expect(build.vars?.historyNodes).toBe(10);
    });

    it('does not use render-full for a storyboard even when full chat was chosen', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // historyMode 'full' is meaningless for a storyboard (count=3).
      t.illustrateDialog.open.mockResolvedValue({
        count: 3,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'full'
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // count > 1 → storyboard (planned-scenes), never render-full.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string };
      expect(build.usecase).toBe('planned-scenes');
    });

    it('a single assistant chapter renders via render-node (no planning pass)', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(a1);
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Single picture, current-text only → render-node.
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string };
      expect(build.usecase).toBe('render-node');
    });

    it('disables planning for a single assistant chapter; current-text stays single-message', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      // The user unchecks "Plan picture descriptions first" but leaves the
      // context radio on "Current text only".
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'single',
        planDescriptions: false
      });

      t.createFixture(a1);
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Single picture + current-text only (planning checkbox off) →
      // render-node: no storyboard, no planning.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { planDescriptions?: boolean; content?: string };
      };
      expect(build.usecase).toBe('render-node');
      expect(build.vars?.content).toContain('A chapter.');
    });

    it('with full-chat selected the render-full use case is used', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // Planning off + "Full chat up to this point" on an assistant chapter.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: false,
        modelId: '',
        providerId: '',
        historyMode: 'full',
        planDescriptions: false
      });

      t.createFixture(a1);
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Planning off + full-chat selected on a single picture → render-full.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string; vars?: { content?: string } };
      expect(build.usecase).toBe('render-full');
      expect(build.vars?.content).toContain('A chapter.');
    });

    it('keeps planning on in pure picture mode even when the checkbox was off', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // Pure mode with a stale/ignored planDescriptions: false.
      t.illustrateDialog.open.mockResolvedValue({
        count: 1,
        style: '',
        storyboardPrompt: '',
        purePictures: true,
        modelId: '',
        providerId: '',
        historyMode: 'single',
        planDescriptions: false
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // Pure mode + count 1 → planned-enblock (the planning pass derives the
      // descriptions — raw prose never reaches the image model), with
      // purePictures carried through.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { purePictures?: boolean; content?: string };
      };
      expect(build.vars?.purePictures).toBe(true);
      expect(build.usecase).toBe('planned-enblock');
    });

    it('shows an alert and does not call the LLM when no image model is enabled', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1, 'a1');

      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error')).toBe(true);
    });

    it('requests the dialog storyboard count + style + rules and attaches every image', async () => {
      const q1 = node({ id: 'q1', content: 'A bustling bazaar at night.' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Lanterns sway; a stall-keeper counts coins.',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      t.illustrateDialog.open.mockResolvedValue({
        count: 3,
        style: 'comic style',
        storyboardPrompt: 'no explicit images, hide behind bystanders',
        purePictures: false,
        historyMode: 'single',
        planDescriptions: true
      });

      const imgs = [0, 1, 2].map((i) => ({ url: `data:image/png;base64,AAAA${i}` }));

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // count 3 → planned-scenes; the dialog options ride in the vars.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: {
          count?: number;
          style?: string;
          storyboardPrompt?: string;
          content?: string;
          modelId?: string;
        };
      };
      expect(build.usecase).toBe('planned-scenes');
      expect(build.vars?.count).toBe(3);
      expect(build.vars?.style).toBe('comic style');
      expect(build.vars?.storyboardPrompt).toContain('no explicit images');

      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      // Mock returns 3 scenes with 1 image each → 3 illustrations + 3 prompts.
      expect(chapter.attachments?.length).toBe(6);
      expect(chapter.attachments![0].name).toBe('illustration-1.png');
      expect(chapter.attachments![4].name).toBe('illustration-3.png');
      expect(chapter.attachments![5].name).toBe('prompt-3.txt');
      expect(t.component.imageProgress()).toBeNull();
    });

    it('routes a storyboard to planned-scenes (planner selection is orchestration-internal)', async () => {
      // Three distinct models: the assistant node writes with gamma, the
      // configured image-interpret task points at beta, image-create at alpha.
      t.api.models.push(makeModel({ id: 'm-3', modelId: 'gamma/model' }));
      await t.settings.loadAll();

      const q1 = node({ id: 'q1', content: 'A castle by the sea.' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Waves batter the old keep.',
        modelId: 'gamma/model',
      });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      generation.update('image-interpret', { providerId: 'prov-1', modelId: 'beta/model' });
      t.illustrateDialog.open.mockResolvedValue({
        count: 3, style: '', storyboardPrompt: '', purePictures: false,
        historyMode: 'single', planDescriptions: true
      });

      t.createFixture(a1);
      await t.component.illustrate();
      t.fixture.detectChanges();

      // count 3 → planned-scenes (the planner text-model selection lives in
      // the orchestration layer — covered by flows.spec).
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string };
      expect(build.usecase).toBe('planned-scenes');
    });

    it('stores an exact prompt file per scene when the t.runner returns scene records', async () => {
      const q1 = node({ id: 'q1', content: 'Two beats.' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter.' });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      t.illustrateDialog.open.mockResolvedValue({
        count: 2,
        style: 'ink',
        storyboardPrompt: 'keep it clean',
        purePictures: false,
        historyMode: 'single',
        planDescriptions: true
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      // The pressed node is the DIRECTION (q1), but the beat depicted is the
      // ASSISTANT chapter after it (a1) — so the prompt files carry the
      // chapter content, not the direction text.
      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length).toBe(4);
      expect(chapter.attachments![0].name).toBe('illustration-1.png');
      expect(chapter.attachments![1].name).toBe('prompt-1.txt');
      expect(decodeDataUrlToText(chapter.attachments![1].dataUrl)).toContain('Chapter.');
      expect(chapter.attachments![1].dataUrl ? decodeDataUrlToText(chapter.attachments![1].dataUrl) : '').not.toContain('Two beats.');
      expect(chapter.attachments![2].name).toBe('illustration-2.png');
      expect(chapter.attachments![3].name).toBe('prompt-2.txt');
    });

    it('preserves the prompt of refused images as a refused-prompt attachment', async () => {
      const q1 = node({ id: 'q1', content: 'A refused attempt.' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter.' });
      await t.openChat([q1, a1]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      // The orchestration runner returns a REFUSED storyboard scene.
      t.runner.run.mockResolvedValueOnce({
        storyboard: {
          status: 'ok',
          value: [{ scene: 1, prompt: 'sensitive scene', images: [], content: "I can't draw that.", refused: true }]
        }
      });

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length).toBe(1);
      expect(chapter.attachments![0].name).toBe('refused-prompt-1.txt');
      const text = decodeDataUrlToText(chapter.attachments![0].dataUrl) ?? '';
      expect(text).toContain('sensitive scene');
      expect(text).toContain("I can't draw that.");
      // The user is still informed nothing was generated — with the model's
      // own refusal reply (UX playbook §8), not a generic failure.
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error' && t.text.includes("I can't draw that."))).toBe(true);
    });

    it('attaches each storyboard picture as soon as it is ready (progressive onImages) and replaces interim with the final plan', async () => {
      const q1 = node({ id: 'q1', content: 'A bazaar.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);
      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      t.illustrateDialog.open.mockResolvedValue({
        count: 2, style: '', storyboardPrompt: '', purePictures: false,
        historyMode: 'single', planDescriptions: true
      });

      // The storyboard use case is still RUNNING while it reports the first
      // scene — gate its resolution so we can observe the in-flight state.
      const flush = () => new Promise<void>((res) => setTimeout(res, 0));
      let release!: () => void;
      const gate = new Promise<void>((res) => { release = res; });
      let capturedOnImages: ((scenes: unknown[]) => void) | null = null;
      t.runner.run.mockImplementationOnce(async (
        _build: unknown,
        opts?: { onImages?: (scenes: unknown[]) => void },
      ) => {
        capturedOnImages = opts?.onImages ?? null;
        await gate;
        return {
          storyboard: {
            status: 'ok',
            value: [
              { scene: 1, prompt: 'scene one', images: [{ url: 'data:image/png;base64,S1' }], refused: false },
              { scene: 2, prompt: 'scene two', images: [{ url: 'data:image/png;base64,S2' }], refused: false },
            ],
          },
        };
      });

      t.createFixture(q1, 'a1');
      const running = t.component.illustrate();
      await flush();

      // While the use case runs the app advertises the Stop button, and the
      // runner has received the progressive onImages callback.
      expect(capturedOnImages).not.toBeNull();
      expect(t.chatService.isIllustrating()).toBe(true);

      // First per-scene fallback completes → the chapter gains picture 1 NOW,
      // before the use case is finished.
      capturedOnImages!([
        { scene: 1, prompt: 'scene one', images: [{ url: 'data:image/png;base64,S1' }], refused: false },
      ]);
      await flush();
      await flush();
      const mid = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(mid.attachments?.length).toBe(2);
      expect(mid.attachments![0].name).toBe('illustration-1.png');
      expect(mid.attachments![1].name).toBe('prompt-1.txt');
      expect(decodeDataUrlToText(mid.attachments![1].dataUrl)).toContain('scene one');

      // Now the use case finishes and the FINAL plan replaces the interim
      // attachments exactly once — no duplicates, no leftover scene-1 only.
      release();
      await running;
      await flush();
      expect(t.chatService.isIllustrating()).toBe(false);
      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length).toBe(4);
      const names = (chapter.attachments ?? []).map((a) => a.name);
      expect(names.filter((n) => n.startsWith('illustration-')).sort()).toEqual([
        'illustration-1.png',
        'illustration-2.png',
      ]);
      expect(names.filter((n) => n.startsWith('prompt-')).sort()).toEqual([
        'prompt-1.txt',
        'prompt-2.txt',
      ]);
    });

    it('marks isIllustrating while a storyboard runs and Stop ends the use case without attaching anything', async () => {
      const q1 = node({ id: 'q1', content: 'A bazaar.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);
      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      t.illustrateDialog.open.mockResolvedValue({
        count: 2, style: '', storyboardPrompt: '', purePictures: false,
        historyMode: 'single', planDescriptions: true
      });

      const flush = () => new Promise<void>((res) => setTimeout(res, 0));
      let capturedSignal: AbortSignal | null = null;
      let release!: () => void;
      const gate = new Promise<void>((res) => { release = res; });
      t.runner.run.mockImplementationOnce(async (_build: unknown, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal ?? null;
        await gate;
        return {
          storyboard: {
            status: 'ok',
            value: [{ scene: 1, prompt: 'scene one', images: [], refused: true }],
          },
        };
      });

      t.createFixture(q1, 'a1');
      // Toasts accumulate across tests in this file; clear them so only THIS
      // run's notifications are counted by the assertions below.
      t.toast.clear();
      const running = t.component.illustrate();
      await flush();

      // The Stop state is advertised while the storyboard runs, and the
      // abort signal reached the orchestration runner.
      expect(t.chatService.isIllustrating()).toBe(true);
      expect(capturedSignal).not.toBeNull();
      expect(capturedSignal!.aborted).toBe(false);

      // Press Stop → the whole illustrate use case aborts.
      t.chatService.stopGeneration();
      expect(capturedSignal!.aborted).toBe(true);

      // The (already aborted) use case resolves — nothing is attached, no
      // error/refusal alert is surfaced, and the Stop state clears.
      release();
      await running;
      await flush();
      expect(t.chatService.isIllustrating()).toBe(false);
      const chapter = t.chatService.getChildren('q1').find((c) => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.length ?? 0).toBe(0);
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().length).toBe(0);
    });

    it('does nothing when the dialog is cancelled', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A chapter.',
      });
      await t.openChat([q1, a1]);
      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
      t.illustrateDialog.open.mockResolvedValue(null);

      t.createFixture(q1, 'a1');
      await t.component.illustrate();
      t.fixture.detectChanges();

      expect(t.component.isLoading()).toBe(false);
    });
  });
});
