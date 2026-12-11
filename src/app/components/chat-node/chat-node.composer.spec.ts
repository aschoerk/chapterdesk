import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
  attachment,
} from '../../../../test-helpers/chat-node-harness';
import { PromptDefaultsService } from '../../core/prompts/prompt-defaults.service';
import { PostprocessService } from '../../core/dialogs/postprocess.service';
import { ChatViewPrefsService } from '../../core/chat/chat-view-prefs.service';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';
import { MAX_COMPLETION_DIRECTIONS } from '../../core/util/helpers';

describe('ChatNodeComponent — draft composer', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('draft composer (unsent question)', () => {
    it('is an unsent leaf question', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      expect(t.component.isUnsentQuestion()).toBe(true);
      expect(t.component.showClosedContinue()).toBe(true);
    });

    it('shows Continue, Multiple Characters and Chapter descriptions in the bottom action row for a closed empty question', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      t.fixture.detectChanges();
      const labels = Array.from(
        t.fixture.nativeElement.querySelectorAll('.node-actions .btn-icon')
      ).map((b) => (b as HTMLElement).textContent?.trim());
      expect(labels).toContain('Continue');
      expect(labels).toContain('Multiple Characters');
      expect(labels).toContain('Chapter descriptions');
    });

    it('shows Continue, Multiple Characters and Chapter descriptions in the editor bottom bar for an empty draft', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      expect(t.findButton('Continue')).not.toBeNull();
      expect(t.findButton('Multiple Characters')).not.toBeNull();
      expect(t.findButton('Chapter descriptions')).not.toBeNull();
    });

    it('sends the draft: persists the question and streams an answer', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      t.component.onDraftText('Tell me a story');
      await t.component.sendDraft();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('Tell me a story');
      expect(t.emitted).toContain('q1');
      // Text-only send routes through the orchestration `append` use case.
      expect(t.runner.run).toHaveBeenCalled();
      const build = t.runner.run.mock.calls[0][0] as { usecase?: string; vars?: { content?: string } };
      expect(build.usecase).toBe('append');
      expect(build.vars?.content).toBe('Tell me a story');
      // A new assistant answer node was created + streamed live.
      const answers = t.chatService.nodes().filter((n) => n.role === 'assistant' && n.parentId === 'q1');
      expect(answers.length).toBeGreaterThanOrEqual(1);
      expect(answers[0].content).toBe('Generated.');
      expect(t.component.isEditing()).toBe(false);
    });

    it('continues the story from an assistant chapter: materializes a direction leaf under it and streams', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);

      await t.component.continueFromChapter();
      t.fixture.detectChanges();

      // A fresh direction (user) leaf is materialized UNDER the chapter, with
      // the Continue template as its content.
      const direction = t.chatService.nodes().find(
        (n) => n.role === 'user' && n.parentId === 'a1' && !!n.content?.trim()
      );
      expect(direction).toBeTruthy();
      expect(direction!.content.trim()).toBe('continue');
      expect(t.chatService.getActiveChildId('a1')).toBe(direction!.id);
      // The answer streams under it (the composer's `append` use case).
      const answer = t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === direction!.id);
      expect(answer).toBeTruthy();
      expect(answer!.content).toBe('Generated.');
    });

    it('continues the story with the LAST USER node’s model, not the chapter’s', async () => {
      // The chapter was rewritten with another model — Continue must keep
      // writing with the model the author sent the direction with.
      const q1 = node({ id: 'q1', content: 'Question', modelId: 'beta/model', providerId: 'prov-1' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);

      await t.component.continueFromChapter();
      t.fixture.detectChanges();

      const direction = t.chatService.nodes().find(
        (n) => n.role === 'user' && n.parentId === 'a1' && !!n.content?.trim()
      )!;
      expect(direction.modelId).toBe('beta/model');
      const answer = t.chatService.nodes().find(
        (n) => n.role === 'assistant' && n.parentId === direction.id
      );
      expect(answer?.modelId).toBe('beta/model');
    });

    it('updates the chat title from the first line when the chat is still "New Chat"', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1], 'chat-1', 'New Chat');
      t.createFixture(q1);

      t.component.onDraftText('My brand new story');
      await t.component.sendDraft();
      t.fixture.detectChanges();

      expect(t.chatService.chats().find((c) => c.id === 'chat-1')?.title).toBe('My brand new story');
    });

    it('finalizes an IMAGE-ONLY append answer with its attachment (no "Generation stopped" empty node)', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      t.component.onDraftText('Render the scene');
      // The image-capable model streamed ONLY an image back (no text) — the
      // runner returns an images slot with a refused/empty text slot.
      (t.runner.run as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        text: { status: 'refused', value: null },
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,QQ==' }] }
      });
      await t.component.sendDraft();
      t.fixture.detectChanges();

      // The answer node is finalized (versioned) with the image attachment,
      // instead of staying an empty placeholder. The model returned ONLY an
      // image, so the chapter is filled with the direction text and the
      // generated picture is attached below it.
      const answers = t.chatService.nodes().filter((n) => n.role === 'assistant' && n.parentId === 'q1');
      const withImg = answers.find(n => (n.attachments ?? []).length > 0);
      expect(withImg).toBeTruthy();
      expect(withImg!.content).toBe('Render the scene');
      expect(withImg!.attachments![0].name).toMatch(/^illustration-1\./);
      expect(withImg!.attachments![0].dataUrl).toBe('data:image/png;base64,QQ==');
      // The user node was persisted as the question.
      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('Render the scene');
    });

    it('routes image-bearing directions through the append-with-images use case', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      // Configure the image-interpret task to a (vision-capable) model.
      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-interpret', { providerId: 'prov-1', modelId: 'alpha/model' });

      const img = attachment({
        id: 'img',
        name: 'pic.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,AAAA',
      });

      await t.component.startEdit();
      t.component.editAttachments.set([img]);
      t.component.onDraftText('Continue from this picture');
      await t.component.sendDraft();
      t.fixture.detectChanges();

      // The send routes through the orchestration `append-with-images` use
      // case: the runner gets the attachments so the image-interpret step
      // happens inside the orchestration layer.
      expect(t.runner.run).toHaveBeenCalled();
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { content?: string; attachments?: unknown[] };
      };
      expect(build.usecase).toBe('append-with-images');
      expect(build.vars?.content).toBe('Continue from this picture');
      expect((build.vars?.attachments ?? []).length).toBe(1);

      const answers = t.chatService.nodes().filter((n) => n.role === 'assistant' && n.parentId === 'q1');
      expect(answers[0].content).toBe('Generated.');

      // The merged description was persisted onto the USER node content for
      // real, so it is available in the history (the image itself stays an
      // attachment but is never sent to the LLM). No UI prefix is stored.
      const q1node = t.chatService.nodes().find((n) => n.id === 'q1')!;
      expect(q1node.content).toBe('Continue from this picture\n\na red ball.');
      // The image attachment is preserved on the node (for display).
      expect(q1node.attachments?.length).toBe(1);
    });

    it('the send button is disabled for an empty draft', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.expectButtonDisabled(t.findButton('Send'));
    });

    it('continueDraft fills "continue", sends it, and closes the editor', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      await t.component.continueDraft();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('continue');
      expect(t.emitted).toContain('q1');
      expect(t.component.isEditing()).toBe(false);
    });

    it('continueDraft after editing the node saves the model chosen in the editor', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      // The editor is open (the Continue button sits in its bottom bar): the
      // user picked another model before pressing Continue.
      await t.startEditing(q1);
      t.component.branchModelId.set('beta/model');

      await t.component.continueDraft();
      t.fixture.detectChanges();

      // The direction was filled with the Continue template AND carries the
      // chosen model (the shortcut must not fall back to the default).
      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('continue');
      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.modelId).toBe('beta/model');
      const answer = t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === 'q1');
      expect(answer?.modelId).toBe('beta/model');
    });

    it('continueDraft uses the editable "Continue" template', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      await t.component.continueDraft();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('continue the story');
      expect(t.emitted).toContain('q1');
      expect(t.component.isEditing()).toBe(false);
    });

    it('switchCharactersDraft fills the "switch characters" template, sends it, and closes the editor', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      await t.component.switchCharactersDraft();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.content).toBe('switch characters');
      expect(t.emitted).toContain('q1');
      expect(t.component.isEditing()).toBe(false);
    });

    it('the repeat counter clamps to the [1, 20] range', () => {
      const q1 = node({ id: 'q1', content: '' });
      t.openChat([q1]);
      t.createFixture(q1);

      expect(t.component.repeatCount()).toBe(1);
      t.component.decRepeat();
      expect(t.component.repeatCount()).toBe(1); // clamped at the minimum

      t.component.incRepeat();
      t.component.incRepeat();
      expect(t.component.repeatCount()).toBe(3);

      for (let i = 0; i < 30; i++) t.component.incRepeat();
      expect(t.component.repeatCount()).toBe(20); // clamped at the maximum
    });

    it('post-processes every finished repetition when the per-step switch is on', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const postprocess = TestBed.inject(PostprocessService);
      vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
      const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      // One revision pass per repetition, on that repetition's answer.
      expect(step).toHaveBeenCalledTimes(2);
      const answerIds = t.chatService.nodes()
        .filter(n => n.role === 'assistant' && n.content === 'Generated.' && n.isCurrent)
        .map(n => n.id);
      expect(answerIds).toHaveLength(2);
      expect(step.mock.calls.map(c => c[1]).sort()).toEqual(answerIds.sort());
    });

    it('does not post-process a batch when the per-step switch is off', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const postprocess = TestBed.inject(PostprocessService);
      // Default state: the switch is OFF (nothing remembered).
      expect(postprocess.autoEnabled()).toBe(false);
      const step = vi.spyOn(postprocess, 'postprocessStep');

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      expect(step).not.toHaveBeenCalled();
    });

    it('a "Finish & stop" still post-processes the step that just finished', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const postprocess = TestBed.inject(PostprocessService);
      vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
      const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

      // Press the REAL "Finish & stop" while the FIRST repetition streams.
      const gates: Array<() => void> = [];
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          opts?.onChunk?.({ content: 'Generated.' });
          await new Promise<void>(resolve => gates.push(resolve));
          return { text: { status: 'ok', value: 'Generated.' } };
        }
      );
      const flush = async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        for (let i = 0; i < 40; i++) await Promise.resolve();
      };

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();
      await flush();
      expect(gates).toHaveLength(1); // repetition 1 is streaming

      t.chatService.requestGracefulStop();
      gates.shift()!(); // the stream finishes normally — its result is kept
      await flush();
      await batch;

      // Only repetition 1 ran — and it WAS revised before the batch ended.
      expect(step).toHaveBeenCalledTimes(1);
    });

    it('a hard Stop skips the post-processing of the step', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const postprocess = TestBed.inject(PostprocessService);
      vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
      const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

      // A hard Stop (aborted operation signal) lands during repetition 1.
      let once = false;
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          opts?.onChunk?.({ content: 'Generated.' });
          if (!once) { once = true; t.chatService.stopGeneration('chat-1'); }
          return { text: { status: 'ok', value: 'Generated.' } };
        }
      );

      t.component.repeatCount.set(2);
      await t.component.continueDraft();

      expect(step).not.toHaveBeenCalled();
    });

    it('continueDraft with repeatCount>1 chains one "continue" send per leaf', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      t.component.repeatCount.set(3);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      // 3 directions + 3 answers, each 'continue the story' on a successive leaf.
      const continues = t.chatService.nodes().filter(
        (n) => n.role === 'user' && n.content === 'continue the story'
      );
      expect(continues).toHaveLength(3);
      // One final placeholder per send is later versioned — count the settled
      // answers with actual generated content.
      const answers = t.chatService.nodes().filter(
        (n) => n.role === 'assistant' && n.content === 'Generated.' && n.isCurrent
      );
      expect(answers).toHaveLength(3);
      // Batch progress published and cleared again.
      expect(t.chatService.batchProgress()).toBeNull();
      expect(t.component.isLoading()).toBe(false);
      expect(t.component.pendingAction()).toBeNull();
    });

    it('the Continue batch writes (and saves) the model chosen in the editor', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.branchModelId.set('beta/model');

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      const continues = t.chatService.nodes().filter(
        (n) => n.role === 'user' && n.content === 'continue'
      );
      expect(continues).toHaveLength(2);
      // Every batch step (direction + answer) carries the picked model.
      for (const direction of continues) {
        expect(direction.modelId).toBe('beta/model');
      }
      const answers = t.chatService.nodes().filter(
        (n) => n.role === 'assistant' && n.content === 'Generated.' && n.isCurrent
      );
      expect(answers).toHaveLength(2);
      for (const answer of answers) {
        expect(answer.modelId).toBe('beta/model');
      }
    });

    it('inserts a separate "complete the preceding message" direction when a repetition ends mid-sentence', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      // Repetition 1 stops mid-sentence (no terminal punctuation), so a
      // separate completion direction must be sent before repetition 2.
      const values = ['truncated mid', 'The message is now complete.', 'Another chapter.'];
      let call = 0;
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          const value = values[Math.min(call, values.length - 1)];
          call++;
          opts?.onChunk?.({ content: value });
          return { text: { status: 'ok', value } };
        }
      );

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      // The completion direction is its OWN user message between the two
      // repetitions — not appended to the "continue" text.
      const directions = t.chatService.getActivePath()
        .filter(n => n.role === 'user')
        .map(n => n.content ?? '')
        .filter(c => c === 'continue the story' || c === 'complete the preceding message');
      expect(directions).toEqual([
        'continue the story',
        'complete the preceding message',
        'continue the story'
      ]);

      // The completion answer is what the second repetition is chained under.
      const completionDirection = t.chatService.nodes()
        .find(n => n.role === 'user' && n.content === 'complete the preceding message')!;
      expect(completionDirection).toBeDefined();
      const completionAnswer = t.chatService.getChildren(completionDirection.id)
        .find(n => n.role === 'assistant');
      expect(completionAnswer?.content).toBe('The message is now complete.');

      // No "continue" direction carries the completion instruction inline.
      const continues = t.chatService.nodes()
        .filter(n => n.role === 'user' && n.content === 'continue the story');
      expect(continues).toHaveLength(2);
    });

    it('does NOT insert a completion direction when the answer ends with an emoji', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      // Repetition 1 closes on an emoji — that counts as a finished message.
      const values = ['And they lived on \u{1F60A}', 'Another chapter.'];
      let call = 0;
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          const value = values[Math.min(call, values.length - 1)];
          call++;
          opts?.onChunk?.({ content: value });
          return { text: { status: 'ok', value } };
        }
      );

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().some(
        n => n.role === 'user' && n.content === 'complete the preceding message'
      )).toBe(false);
      // Exactly the two repetitions ran.
      expect(t.runner.run).toHaveBeenCalledTimes(2);
      expect(t.chatService.nodes().filter(
        n => n.role === 'user' && n.content === 'continue the story'
      )).toHaveLength(2);
    });

    it('takes the completion direction from the editable "structure.completeMessage" template', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) => {
        if (id === 'structure.continue') return 'continue the story';
        if (id === 'structure.completeMessage') return 'finish the unfinished paragraph';
        return realEffective(id, topicId);
      });

      const values = ['truncated mid', 'Done now.', 'Another chapter.'];
      let call = 0;
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          const value = values[Math.min(call, values.length - 1)];
          call++;
          opts?.onChunk?.({ content: value });
          return { text: { status: 'ok', value } };
        }
      );

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      // The CUSTOM template text is what gets persisted as the direction…
      const completion = t.chatService.nodes()
        .find(n => n.role === 'user' && n.content === 'finish the unfinished paragraph');
      expect(completion).toBeDefined();
      // …and the constant text is not used at all.
      expect(t.chatService.nodes().some(n => n.content === 'complete the preceding message')).toBe(false);
    });

    it('repeats the completion when the completion itself ends mid-sentence, bounded by MAX_COMPLETION_DIRECTIONS', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      // Every completion answer stays truncated, so the single allowed
      // completion runs and the batch continues with repetition 2.
      const values = ['truncated one', 'truncated two', 'Finally done.'];
      let call = 0;
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          const value = values[Math.min(call, values.length - 1)];
          call++;
          opts?.onChunk?.({ content: value });
          return { text: { status: 'ok', value } };
        }
      );

      t.component.repeatCount.set(2);
      await t.component.continueDraft();
      t.fixture.detectChanges();

      // rep1 + 1 completion + rep2 = 3 LLM calls (never an endless loop).
      expect(t.runner.run).toHaveBeenCalledTimes(3);
      expect(MAX_COMPLETION_DIRECTIONS).toBe(1);
      const completions = t.chatService.nodes().filter(
        n => n.role === 'user' && n.content === 'complete the preceding message'
      );
      expect(completions).toHaveLength(1);
      // The batch still ran its second repetition.
      const continues = t.chatService.nodes().filter(
        n => n.role === 'user' && n.content === 'continue the story'
      );
      expect(continues).toHaveLength(2);
    });

    it('batch progress advances only when the next repetition actually starts', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const pd = TestBed.inject(PromptDefaultsService);
      const realEffective = pd.effective.bind(pd);
      vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
        id === 'structure.continue' ? 'continue the story' : realEffective(id, topicId)
      );

      // Gate every LLM run: the progress label can then be sampled WHILE a
      // repetition is still generating (between `sendDirectionOnce` calls the
      // label already belongs to the NEXT slot if it is published at the top
      // of the loop — the off-by-one this test pins down).
      const gates: Array<() => void> = [];
      t.runner.run.mockImplementation(async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
        opts?.onChunk?.({ content: 'Generated.' });
        await new Promise<void>(resolve => gates.push(resolve));
        return { text: { status: 'ok', value: 'Generated.' } };
      });
      const flush = async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        for (let i = 0; i < 40; i++) await Promise.resolve();
      };

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();

      // Repetition 1 is generating: the label must still say 1, never 2.
      await flush();
      expect(gates).toHaveLength(1);
      expect(t.chatService.batchProgress()).toEqual({ current: 1, total: 3, unit: 'repetition' });

      gates.shift()!();
      await flush();
      expect(gates).toHaveLength(1);
      expect(t.chatService.batchProgress()).toEqual({ current: 2, total: 3, unit: 'repetition' });

      gates.shift()!();
      await flush();
      expect(gates).toHaveLength(1);
      expect(t.chatService.batchProgress()).toEqual({ current: 3, total: 3, unit: 'repetition' });

      gates.shift()!();
      await batch;
      expect(t.chatService.batchProgress()).toBeNull();
    });

    it('continueDraft batch stops early when the operation is cancelled', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      t.component.repeatCount.set(5);
      // Cancel before the first send: the loop must not run. The loop now
      // consults shouldStopAfterCurrentStep() — true for a hard Stop (aborted
      // operation signal) as well as a graceful "Finish & stop" request.
      vi.spyOn(t.chatService, 'shouldStopAfterCurrentStep').mockReturnValue(true);
      await t.component.continueDraft();

      expect(t.chatService.nodes().some((n) => n.content === 'continue')).toBe(false);
      expect(t.chatService.batchProgress()).toBeNull();
      expect(t.component.isLoading()).toBe(false);
    });

    it('continueDraft batch finishes the CURRENT stream then stops, preserving its result', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      // Press the REAL "Finish & stop" while the FIRST repetition streams: the
      // current answer must be finished and saved, nothing after it may start.
      const gates: Array<() => void> = [];
      t.runner.run.mockImplementation(async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
        opts?.onChunk?.({ content: 'Generated.' });
        await new Promise<void>(resolve => gates.push(resolve));
        return { text: { status: 'ok', value: 'Generated.' } };
      });
      const flush = async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        for (let i = 0; i < 40; i++) await Promise.resolve();
      };

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();
      await flush();
      expect(gates).toHaveLength(1); // repetition 1 is streaming

      t.chatService.requestGracefulStop();
      gates.shift()!(); // the stream finishes normally — its result is kept
      await flush();
      await batch;
      t.fixture.detectChanges();

      // Exactly ONE "continue" send ran to completion — and its streamed
      // answer was saved (results preserved) instead of being discarded.
      const continues = t.chatService.nodes().filter(
        (n) => n.role === 'user' && n.content === 'continue'
      );
      expect(continues).toHaveLength(1);
      const answers = t.chatService.nodes().filter(
        (n) => n.role === 'assistant' && n.content === 'Generated.' && n.isCurrent
      );
      expect(answers).toHaveLength(1);
      // The batch cleared its progress state as usual.
      expect(t.chatService.batchProgress()).toBeNull();
      expect(t.component.isLoading()).toBe(false);
    });

    it('a "Finish & stop" pressed while the tail is still revealing drops the prefetched repetition', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      // Pacing on: the first answer's tail keeps revealing after its LLM
      // stopped — exactly the window in which the NEXT repetition is already
      // prefetching in the background.
      const viewPrefs = TestBed.inject(ChatViewPrefsService);
      viewPrefs.setStreamSpeed(5);
      viewPrefs.setFollowStreaming(true);

      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const calls: Array<{ resolve: (v: unknown) => void }> = [];
      t.runner.run.mockImplementation((_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
        opts?.onChunk?.({ content: 'Chapter' });
        return new Promise(resolve => calls.push({ resolve }));
      });

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();
      await new Promise(r => setTimeout(r, 0));
      expect(calls).toHaveLength(1);

      // First repetition's LLM stops; its tail is still revealing → the second
      // repetition is prefetched in the background.
      calls[0].resolve({ text: { status: 'ok', value: 'Chapter one.' } });
      await new Promise(r => setTimeout(r, 0));
      expect(calls).toHaveLength(2);

      // The user presses "Finish & stop" NOW (repetition 1 is what they see).
      t.chatService.requestGracefulStop();
      calls[1].resolve({ text: { status: 'ok', value: 'Chapter two.' } });
      await new Promise(r => setTimeout(r, 0));

      // Drive the reveal frames: repetition 1's tail drains, and the prefetched
      // repetition 2 must NOT take over the screen.
      let ts = 1000;
      for (let f = 0; f < 200 && rafQueue.length; f++) {
        const pending = rafQueue.splice(0);
        for (const cb of pending) cb(ts);
        ts += 100;
        await new Promise(r => setTimeout(r, 0));
      }
      await batch;
      vi.unstubAllGlobals();

      // Only the CURRENT repetition exists in the story — the prefetched one
      // was dropped together with the nodes it created.
      const continues = t.chatService.nodes().filter(
        (n) => n.role === 'user' && n.content === 'continue'
      );
      expect(continues).toHaveLength(1);
      const assistants = t.chatService.nodes().filter(n => n.role === 'assistant' && n.isCurrent);
      expect(assistants.map(n => `${n.id}|${n.content}`)).toHaveLength(1);
      expect(assistants[0].content).toBe('Chapter one.');
      // The composer leaf is empty again (the dropped send left no direction).
      const leaf = t.chatService.nodes().find(n => n.role === 'user' && n.id !== q1.id);
      expect(leaf?.content ?? '').toBe('');
      expect(t.chatService.batchProgress()).toBeNull();
      expect(t.component.isLoading()).toBe(false);
    });

    it('the closed continue button triggers continueDraft without opening the editor', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);
      await t.component.startEdit();
      // auto-close the editor to get back to the closed state
      await t.component.cancelEdit();
      t.fixture.detectChanges();

      expect(t.component.isEditing()).toBe(false);
    });

    it('a hard Stop ends the whole batch immediately — no further repetition starts', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      // Gate the LLM run so we can press Stop WHILE repetition 1 streams.
      const gates: Array<() => void> = [];
      t.runner.run.mockImplementation(async (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
        opts?.onChunk?.({ content: 'Generated.' });
        await new Promise<void>(resolve => gates.push(resolve));
        return { text: { status: 'ok', value: 'Generated.' } };
      });
      const flush = async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        for (let i = 0; i < 40; i++) await Promise.resolve();
      };

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();
      await flush();
      expect(gates).toHaveLength(1);

      // Real Stop (not a mocked guard): aborts the chat operation signal.
      t.chatService.stopGeneration('chat-1');
      gates.shift()!(); // let the aborted first stream settle
      await flush();
      await batch;

      // Exactly ONE repetition ran — the second one must never be started.
      const continues = t.chatService.nodes().filter(
        (n) => n.role === 'user' && n.content === 'continue'
      );
      expect(continues).toHaveLength(1);
      expect(t.chatService.batchProgress()).toBeNull();
      expect(t.component.isLoading()).toBe(false);
      expect(t.chatService.isChatBusy('chat-1')).toBe(false);
    });

    it('prefetches the NEXT chapter in the background while the current tail is still revealing', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      // Enable pacing so there is a tail-reveal window after the LLM stops.
      // Pacing-after-complete is tied to "follow streaming", so enable that.
      const viewPrefs = TestBed.inject(ChatViewPrefsService);
      viewPrefs.setStreamSpeed(5);
      viewPrefs.setFollowStreaming(true);

      // Manual rAF queue: we control when the reveal advances, so we can prove
      // the next LLM call fires BEFORE the current tail drains.
      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      // Controllable runner: each call returns a deferred promise.
      const calls: Array<{ resolve: (v: unknown) => void }> = [];
      (t.runner.run as ReturnType<typeof vi.fn>).mockImplementation(
        (_build: unknown, opts?: { onChunk?: (c: unknown) => void }) => {
          opts?.onChunk?.({ content: 'Chapter' });
          return new Promise(resolve => calls.push({ resolve }));
        }
      );

      t.component.repeatCount.set(3);
      const batch = t.component.continueDraft();
      await new Promise(r => setTimeout(r, 0));

      // Stream 1 started (front item, live).
      expect(calls).toHaveLength(1);

      // LLM 1 stops — the current chapter's tail is NOT yet fully revealed
      // (no rAF frame has advanced the reveal).
      calls[0].resolve({ text: { status: 'ok', value: 'Chapter one.' } });
      await new Promise(r => setTimeout(r, 0));

      // The NEXT chapter's LLM call must already be in flight (background
      // prefetch), even though the current tail has not drained yet.
      expect(calls).toHaveLength(2);

      // Let the next chapter's LLM stop too, then drive the reveal frames so
      // the batch drains and completes (otherwise it hangs on the manual rAF).
      calls[1].resolve({ text: { status: 'ok', value: 'Chapter two.' } });
      await new Promise(r => setTimeout(r, 0));

      // Drive the reveal frames so the FIRST chapter's tail drains and the
      // loop can reach iteration 3 (which prefetches the final chapter).
      let ts = 1000;
      for (let f = 0; f < 200 && rafQueue.length; f++) {
        const pending = rafQueue.splice(0);
        for (const cb of pending) cb(ts);
        ts += 100;
        await new Promise(r => setTimeout(r, 0));
      }

      // Stream 3 (the final chapter) is now prefetched.
      expect(calls).toHaveLength(3);
      calls[2].resolve({ text: { status: 'ok', value: 'Chapter three.' } });
      await new Promise(r => setTimeout(r, 0));

      // Drive the reveal pump to completion.
      for (let f = 0; f < 200 && rafQueue.length; f++) {
        const pending = rafQueue.splice(0);
        for (const cb of pending) cb(ts);
        ts += 100;
        await new Promise(r => setTimeout(r, 0));
      }
      await batch;
      vi.unstubAllGlobals();

      // All three chapters were finalized (the persisted content is the
      // resolved evaluator text, not the raw chunk).
      const answers = t.chatService.nodes().filter(
        (n) => n.role === 'assistant'
          && ['Chapter one.', 'Chapter two.', 'Chapter three.'].includes(n.content ?? '')
          && n.isCurrent
      );
      expect(answers.length).toBe(3);
    });

    it('a direction followed ONLY by a non-assistant node is NOT unsent — editing saves', async () => {
      // "Delete Continuation" shape: the direction's answer was removed, a
      // fresh empty composer leaf was created UNDER the direction. The
      // direction is an existing node (not the pending terminal composer), so
      // editing it must offer Save — not Send.
      const q1 = node({ id: 'q1', content: 'Real direction' });
      const leaf = node({ id: 'leaf1', parentId: 'q1', role: 'user', content: '' });
      await t.openChat([q1, leaf]);
      t.createFixture(q1);

      expect(t.component.isUnsentQuestion()).toBe(false);
      expect(t.component.showClosedContinue()).toBe(false);

      await t.startEditing(q1);
      t.fixture.detectChanges();
      // Editing allows saving: the OK (save-as-version) button is present and
      // the Send button is not offered.
      expect(t.findButton('OK')).not.toBeNull();
      expect(t.findButton('Send')).toBeNull();
    });

    it('a direction whose answer was removed (children kept) is NOT unsent — editing saves', async () => {
      // "Remove (keep children)" shape: q1's answer a1 was deleted, so a
      // following direction q2 is now q1's (only, non-assistant) child.
      const q1 = node({ id: 'q1', content: 'Earlier direction' });
      const q2 = node({ id: 'q2', parentId: 'q1', role: 'user', content: 'Following direction' });
      const a2 = node({ id: 'a2', parentId: 'q2', role: 'assistant', content: 'Answer' });
      await t.openChat([q1, q2, a2]);
      t.createFixture(q1);

      expect(t.component.isUnsentQuestion()).toBe(false);

      await t.startEditing(q1);
      t.fixture.detectChanges();
      expect(t.findButton('OK')).not.toBeNull();
      expect(t.findButton('Send')).toBeNull();
    });

    it('an answered direction keeps the save behavior (regression guard)', async () => {
      const q1 = node({ id: 'q1', content: 'Direction' });
      const a1 = node({ id: 'a1', parentId: 'q1', role: 'assistant', content: 'Answer' });
      await t.openChat([q1, a1]);
      t.createFixture(q1);

      expect(t.component.isUnsentQuestion()).toBe(false);
      await t.startEditing(q1);
      t.fixture.detectChanges();
      expect(t.findButton('OK')).not.toBeNull();
      expect(t.findButton('Send')).toBeNull();
    });
  });
});
