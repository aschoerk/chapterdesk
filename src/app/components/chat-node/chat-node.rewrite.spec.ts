import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
  attachment,
} from '../../../../test-helpers/chat-node-harness';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';

describe('ChatNodeComponent — rewrite & create image', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('rewrite selection', () => {
    it('shows the Rewrite button while editing (directions and chapters)', async () => {
      const q1 = node({ id: 'q1', content: 'A direction with some text.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer',
      });
      await t.openChat([q1, a1]);

      t.createFixture(q1);
      await t.startEditing(q1);
      t.fixture.detectChanges();
      expect(t.findButton('Rewrite')).not.toBeNull();

      t.createFixture(a1);
      await t.startEditing(a1);
      t.fixture.detectChanges();
      expect(t.findButton('Rewrite')).not.toBeNull();
    });

    it('requires a marked text before opening the dialog', async () => {
      const q1 = node({ id: 'q1', content: 'A direction with some text.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);

      // No selection (cursor collapsed at 0,0) → the dialog never opens and
      // the user is told to mark the text first.
      await t.component.openRewriteDialog();
      t.fixture.detectChanges();
      expect(t.rewriteDialog.open).not.toHaveBeenCalled();
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error' && t.text.includes('Mark the text'))).toBe(true);
    });

    it('opens the dialog with the marked fragment + node model and replaces the selection with the result', async () => {
      const content = 'The hero enters the old tower.';
      const q1 = node({
        id: 'q1', content, modelId: 'alpha/model', providerId: 'prov-1',
      });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);

      // Mark "the old tower".
      const start = content.indexOf('the old tower');
      const end = start + 'the old tower'.length;
      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      ta.value = t.component.contentDraft();
      ta.setSelectionRange(start, end);

      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue('a ruined keep');
      await t.component.openRewriteDialog();
      t.fixture.detectChanges();

      // The dialog was seeded with the marked fragment + the node's model.
      const call = (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
        fragment?: string; contextMode?: string; modelId?: string; providerId?: string; selectionEnd?: number;
      };
      expect(call.fragment).toBe('the old tower');
      expect(call.contextMode).toBe('node');
      expect(call.modelId).toBe('alpha/model');
      expect(call.providerId).toBe('prov-1');
      expect(call.selectionEnd).toBe(end);

      // The marked range was replaced in the draft (the editor stays open).
      expect(t.component.contentDraft()).toBe('The hero enters a ruined keep.');
      expect(t.component.isEditing()).toBe(true);
    });

    it('does nothing when the dialog is cancelled', async () => {
      const content = 'The hero enters the old tower.';
      const q1 = node({ id: 'q1', content });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);

      const start = content.indexOf('the old tower');
      const end = start + 'the old tower'.length;
      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      ta.value = t.component.contentDraft();
      ta.setSelectionRange(start, end);
      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue(null);

      await t.component.openRewriteDialog();
      t.fixture.detectChanges();

      expect(t.component.contentDraft()).toBe('The hero enters the old tower.');
    });

    afterEach(() => {
      // restore getSelection / alert spies installed per-test below
      vi.restoreAllMocks();
    });

    it('shows the Rewrite button in the non-edit view (directions and chapters)', async () => {
      const q1 = node({ id: 'q1', content: 'A direction with some text.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'The hero enters the old tower.',
      });
      await t.openChat([q1, a1]);

      t.createFixture(q1);
      t.fixture.detectChanges();
      expect(t.findButton('Rewrite')).not.toBeNull();

      t.createFixture(a1);
      t.fixture.detectChanges();
      expect(t.findButton('Rewrite')).not.toBeNull();
    });

    it('rewrites a marked fragment from the rendered (non-edit) content as a new version', async () => {
      const content = 'The hero enters the old tower.';
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content,
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      const mark = 'the old tower';
      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => mark,
      } as unknown as Selection);

      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue('a ruined keep');
      await t.component.openReadRewriteDialog();
      t.fixture.detectChanges();

      const call = (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
        fragment?: string; contextMode?: string; modelId?: string; providerId?: string; selectionEnd?: number;
      };
      expect(call.fragment).toBe(mark);
      expect(call.contextMode).toBe('node');
      expect(call.modelId).toBe('alpha/model');
      expect(call.providerId).toBe('prov-1');
      expect(call.selectionEnd).toBe(content.indexOf(mark) + mark.length);

      const saved = t.chatService.nodes()
        .find(n => n.role === 'assistant' && n.content === 'The hero enters a ruined keep.');
      expect(saved).toBeDefined();
      expect(t.emitted).toContain(saved!.id);
    });

    it('rewrites a marked fragment whose rendering collapsed whitespace', async () => {
      // The mark spans a line break in the source, so the rendered text has a
      // space where the source has a newline. The lookup must still match.
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content: 'The hero enters\nthe old tower.',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => 'enters the old tower',
      } as unknown as Selection);

      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue('climbs the old tower');
      await t.component.openReadRewriteDialog();
      t.fixture.detectChanges();

      const saved = t.chatService.nodes()
        .find(n => n.role === 'assistant' && n.content === 'The hero climbs the old tower.');
      expect(saved).toBeDefined();
    });

    it('requires a marked fragment in the rendered content before opening the dialog', async () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content: 'The hero enters the old tower.',
      });
      await t.openChat([node({ id: 'q1', content: 'Chapter' }), a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      // jsdom exposes no real document selection (always collapsed/empty).
      await t.component.openReadRewriteDialog();
      t.fixture.detectChanges();

      expect(t.rewriteDialog.open).not.toHaveBeenCalled();
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error' && t.text.includes('Mark the text'))).toBe(true);
    });

    it('rewrites a multi-paragraph selection whose rendering differs from the source', async () => {
      // Bold markers and a paragraph break separate the rendered text from
      // the markdown source — a raw text-search used to fail here.
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant',
        content: 'The hero enters **the old tower** and rests.\n\nThen he climbs the stairs.',
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => 'the old tower and rests. Then he climbs the stairs',
      } as unknown as Selection);

      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue('a ruined keep');
      await t.component.openReadRewriteDialog();
      t.fixture.detectChanges();

      const saved = t.chatService.nodes()
        .find(n => n.role === 'assistant' && n.content === 'The hero enters a ruined keep.');
      expect(saved).toBeDefined();
    });

    it('never loses the rewrite — appends it at the end when the marked text cannot be mapped back', async () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant',
        content: 'The hero enters the old tower.',
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      // The selection text does NOT appear in the markdown source, so the
      // marker map cannot locate it — the rewrite must not be thrown away.
      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => 'a scent of the forest',
      } as unknown as Selection);

      (t.rewriteDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue('a ruined keep');
      await t.component.openReadRewriteDialog();
      t.fixture.detectChanges();

      const saved = t.chatService.nodes()
        .find(n => n.role === 'assistant' && n.content === 'The hero enters the old tower.\n\na ruined keep');
      expect(saved).toBeDefined();
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.text.includes('appended'))).toBe(true);
    });
  });

  describe('create image (selection)', () => {
    afterEach(() => {
      // restore getSelection spies installed per-test below
      vi.restoreAllMocks();
    });

    function seedImageModel(): void {
      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });
    }

    it('shows the Create image button only for assistant chapters with content', async () => {
      const q1 = node({ id: 'q1', content: 'A direction.' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'The hero enters the old tower.',
      });
      await t.openChat([q1, a1]);

      t.createFixture(q1);
      t.fixture.detectChanges();
      expect(t.findButton('Create image')).toBeNull();

      t.createFixture(a1);
      t.fixture.detectChanges();
      expect(t.findButton('Create image')).not.toBeNull();
    });

    it('requires a marked fragment in the rendered content before opening the dialog', async () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content: 'The hero enters the old tower.',
      });
      await t.openChat([node({ id: 'q1', content: 'Chapter' }), a1]);
      t.createFixture(a1);
      t.fixture.detectChanges();

      // jsdom exposes no real document selection (always collapsed/empty).
      await t.component.openReadCreateImageDialog();
      t.fixture.detectChanges();

      expect(t.createImageDialog.open).not.toHaveBeenCalled();
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error' && t.text.includes('Mark the text'))).toBe(true);
    });

    it('opens the dialog with the marked text + the configured image model and attaches the created picture', async () => {
      const content = 'The hero enters the old tower.';
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content,
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      seedImageModel();
      t.createFixture(a1);
      t.fixture.detectChanges();

      const mark = 'the old tower';
      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => mark,
      } as unknown as Selection);

      // The dialog is confirmed with a chat constant + the marked text + one
      // reference image.
      (t.createImageDialog.open as ReturnType<typeof vi.fn>).mockResolvedValue({
        constant: 'noir ink drawing',
        script: mark,
        images: [attachment({
          id: 'ref1', name: 'memo.png', mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,REF'
        })],
        modelId: 'alpha/model',
        providerId: 'prov-1'
      });
      await t.component.openReadCreateImageDialog();
      t.fixture.detectChanges();

      // The dialog was seeded with the marked text + the default model.
      const call = (t.createImageDialog.open as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
        script?: string; modelId?: string; providerId?: string; node?: { id?: string };
      };
      expect(call.script).toBe(mark);
      expect(call.modelId).toBe('alpha/model');
      expect(call.providerId).toBe('prov-1');
      expect(call.node?.id).toBe('a1');

      // Routes through the orchestration `image-send` use case; the prompt is
      // the combined constant + marked text, the reference image is forwarded.
      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { promptText?: string; attachments?: unknown[]; count?: number; modelId?: string };
      };
      expect(build.usecase).toBe('image-send');
      expect(build.vars?.promptText).toBe('noir ink drawing\n\nthe old tower');
      expect(build.vars?.attachments).toHaveLength(1);
      expect(build.vars?.count).toBe(1);
      expect(build.vars?.modelId).toBe('alpha/model');

      // The created picture (illustration + prompt record) is attached to the
      // assistant node via editAssistant (versioned — find the node carrying
      // the new attachment).
      const versioned = t.chatService.nodes().find(n => n.role === 'assistant'
        && n.attachments?.some(a => a.name === 'illustration-1.png'));
      expect(versioned).toBeDefined();
      expect(versioned!.attachments!.some(a => a.name === 'prompt-1.txt')).toBe(true);
      expect(t.emitted).toContain(versioned!.id);
    });

    it('does nothing when the dialog is cancelled', async () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', role: 'assistant', content: 'The hero enters the old tower.',
      });
      const q1 = node({ id: 'q1', content: 'Chapter' });
      await t.openChat([q1, a1]);
      seedImageModel();
      t.createFixture(a1);
      t.fixture.detectChanges();

      const readEl = t.fixture.nativeElement.querySelector('.node-content') as HTMLElement;
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: readEl,
        focusNode: readEl,
        toString: () => 'the old tower',
      } as unknown as Selection);

      (t.createImageDialog.open as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      await t.component.openReadCreateImageDialog();
      t.fixture.detectChanges();

      expect(t.runner.run).not.toHaveBeenCalled();
      const chapter = t.chatService.nodes().find(n => n.role === 'assistant' && n.content === 'The hero enters the old tower.')!;
      expect(chapter.attachments?.length ?? 0).toBe(0);
    });
  });

  describe('rewrite in place — dedicated dialog', () => {
    it('opens the dedicated dialog with a model picker and the following count', async () => {
      const q1 = node({ id: 'q1', content: 'Original direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Answer', modelId: 'alpha/model',
      });
      const d1 = node({ id: 'd1', parentId: 'a1', role: 'user', content: 'Direction' });
      const a2 = node({ id: 'a2', parentId: 'd1', role: 'assistant', content: 'Following' });
      await t.openChat([q1, a1, d1, a2]);
      t.createFixture(a1);
      t.rewriteInPlaceResolves(null);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      expect(t.rewriteInPlaceDialog.open).toHaveBeenCalledTimes(1);
      const req = t.rewriteInPlaceDialog.open.mock.calls[0][0];
      expect(req.node.id).toBe('a1');
      expect(req.followingCount).toBe(1);
      // The model picker offers the enabled models, preselected with the one
      // that wrote the answer.
      expect(req.models.length).toBeGreaterThan(0);
      expect(req.modelId).toBe('alpha/model');
      // The original prompt is carried along for the "write from scratch"
      // prefill of the specification box.
      expect(req.originalPrompt).toBe('Original direction');
      // Cancel → nothing runs, the answer stays.
      expect(t.runner.run).not.toHaveBeenCalled();
      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
    });

    it('still finds the original prompt above a structural heading', async () => {
      const q1 = node({ id: 'q1', role: 'user', content: 'Original direction' });
      const h1 = node({ id: 'h1', parentId: 'q1', role: 'structural', content: 'Chapter heading' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'h1', role: 'assistant',
        content: 'Answer', modelId: 'alpha/model',
      });
      await t.openChat([q1, h1, a1]);
      t.createFixture(a1);
      t.rewriteInPlaceResolves(null);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      expect(t.rewriteInPlaceDialog.open).toHaveBeenCalledTimes(1);
      expect(t.runner.run).not.toHaveBeenCalled();
    });

    it('passes the model chosen in the dialog to the rewrite flow', async () => {
      const older = new Date(Date.now() - 60_000).toISOString();
      const newer = new Date().toISOString();
      const q1 = node({ id: 'q1', content: 'Original direction', createdAt: older, updatedAt: older });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Answer', modelId: 'alpha/model', createdAt: older, updatedAt: older,
      });
      const q2 = node({ id: 'q2', parentId: 'q1', content: 'Question 2', createdAt: newer, updatedAt: newer });
      await t.openChat([q1, a1, q2]);
      t.createFixture(a1);
      const other = t.settings.enabledModels().find((m) => m.modelId !== 'alpha/model');
      expect(other).toBeDefined();
      t.rewriteInPlaceResolves('', other!.modelId, other!.providerId);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      const answer = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(answer).toBeDefined();
      expect(answer.modelId).toBe(other!.modelId);
      // The chosen model also reached the transport request.
      const req = t.orch.completion.mock.calls[0][1] as { model?: { modelId?: string } };
      expect(req.model?.modelId).toBe(other!.modelId);
    });

    it('sends the configured prompt, specification, current content and following text', async () => {
      const q1 = node({ id: 'q1', content: 'Original direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Old chapter text', modelId: 'alpha/model',
      });
      const d1 = node({ id: 'd1', parentId: 'a1', role: 'user', content: 'Next direction' });
      const a2 = node({
        id: 'a2', parentId: 'd1', role: 'assistant', content: 'Following chapter text',
      });
      await t.openChat([q1, a1, d1, a2]);
      t.createFixture(a1);
      t.rewriteInPlaceResolves('Make the ending darker.');

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      const req = t.orch.completion.mock.calls[0][1] as {
        messages: { role: string; content: unknown }[];
      };
      const lastUser = req.messages.filter((m) => m.role === 'user').pop()!;
      const text = String(lastUser.content);
      // The configured rewrite-in-place instruction heads the request…
      expect(text).toContain('expert story editor');
      // …plus the additional specification, the CURRENT content to rewrite and
      // the following chapter (so its details must keep fitting).
      expect(text).toContain('Make the ending darker.');
      expect(text).toContain('Old chapter text');
      expect(text).toContain('Following chapter text');
      // The history is sent as such: the original direction is still there.
      const allUser = req.messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content));
      expect(allUser).toContain('Original direction');

      // The QUESTION is untouched (no new version) and only the answer was
      // replaced as a new version, with the following text re-adopted.
      expect(
        t.chatService.nodes().filter((n) => n.role === 'user' && n.content === 'Original direction'),
      ).toHaveLength(1);
      expect(t.chatService.nodes().find((n) => n.id === 'a1')!.isCurrent).toBe(false);
      const answer = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(answer.previousVersionId).toBe('a1');
      expect(answer.content).toBe('Generated.');
      expect(t.chatService.nodes().find((n) => n.id === 'd1')!.parentId).toBe(answer.id);
    });

    it('batch mode rewrites this section and the requested following sections', async () => {
      const q1 = node({ id: 'q1', content: 'Original direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter one', modelId: 'alpha/model',
      });
      const d1 = node({ id: 'd1', parentId: 'a1', role: 'user', content: 'Next direction' });
      const a2 = node({
        id: 'a2', parentId: 'd1', role: 'assistant', content: 'Chapter two',
        modelId: 'alpha/model',
      });
      const d2 = node({ id: 'd2', parentId: 'a2', role: 'user', content: 'Third direction' });
      const a3 = node({
        id: 'a3', parentId: 'd2', role: 'assistant', content: 'Chapter three',
        modelId: 'alpha/model',
      });
      await t.openChat([q1, a1, d1, a2, d2, a3]);
      // Pin the active path (the in-thread tree the batch walks).
      t.chatService.setActiveChild('q1', 'a1');
      t.chatService.setActiveChild('a1', 'd1');
      t.chatService.setActiveChild('d1', 'a2');
      t.chatService.setActiveChild('a2', 'd2');
      t.chatService.setActiveChild('d2', 'a3');
      t.createFixture(a1);
      // 2 = this section + the next following one (a2); a3 stays untouched.
      t.rewriteInPlaceResolves('Shorten it.', '', '', {}, 2);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      // The dialog got the number of FOLLOWING assistant sections (a2, a3).
      expect(t.rewriteInPlaceDialog.open.mock.calls[0][0].batchLimit).toBe(2);

      // a1 and a2 were versioned in place; a3 was not touched.
      expect(t.chatService.nodes().find((n) => n.id === 'a1')!.isCurrent).toBe(false);
      expect(t.chatService.nodes().find((n) => n.id === 'a2')!.isCurrent).toBe(false);
      expect(t.chatService.nodes().find((n) => n.id === 'a3')!.isCurrent).toBe(true);
      const newA1 = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(newA1.previousVersionId).toBe('a1');
      expect(newA1.content).toBe('Generated.');
      const newA2 = t.chatService.getChildren('d1').find((n) => n.role === 'assistant')!;
      expect(newA2.previousVersionId).toBe('a2');
      expect(newA2.content).toBe('Generated.');

      // The batch progress indicator was cleared afterwards.
      expect(t.chatService.batchProgress()).toBeNull();
    });

    it('does nothing when the dialog is cancelled', async () => {
      const q1 = node({ id: 'q1', content: 'Original direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Answer', modelId: 'alpha/model',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.rewriteInPlaceResolves(null);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      expect(t.runner.run).not.toHaveBeenCalled();
      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
    });

    it('omits the history / current text / following text when unchecked', async () => {
      const q1 = node({ id: 'q1', content: 'Original direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Old chapter text', modelId: 'alpha/model',
      });
      const d1 = node({ id: 'd1', parentId: 'a1', role: 'user', content: 'Next direction' });
      const a2 = node({
        id: 'a2', parentId: 'd1', role: 'assistant', content: 'Following chapter text',
      });
      await t.openChat([q1, a1, d1, a2]);
      t.createFixture(a1);
      t.rewriteInPlaceResolves('Only the spec.', '', '', {
        history: false, content: false, following: false,
      });

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      const req = t.orch.completion.mock.calls[0][1] as {
        messages: { role: string; content: unknown }[];
      };
      const text = req.messages.map((m) => String(m.content)).join('\n---\n');
      expect(text).toContain('Only the spec.');
      expect(text).not.toContain('Original direction');
      expect(text).not.toContain('Old chapter text');
      expect(text).not.toContain('Following chapter text');
      // Only the final instruction message is left.
      expect(req.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    });

    it('errors when the answer has no user question above it', async () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: null, role: 'assistant',
        content: 'Answer', modelId: 'alpha/model',
      });
      await t.openChat([a1]);
      t.createFixture(a1);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      expect(t.rewriteInPlaceDialog.open).not.toHaveBeenCalled();
      expect(t.runner.run).not.toHaveBeenCalled();
    });
  });
});
