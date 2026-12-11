import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';
import { NodeEditSession } from '../../core/chat/node-edit-session';

describe('ChatNodeComponent — branch, insert & regenerate', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('branch', () => {
    it('branches an edited question into a new sibling before streaming', async () => {
      const q1 = node({ id: 'q1', content: 'Original' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Alternative path');

      await t.component.saveAsBranchAndSend();
      t.fixture.detectChanges();

      const branch = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Alternative path');
      expect(branch).not.toBeUndefined();
      expect(branch!.id).not.toBe('q1');
      expect(branch!.parentId).toBeNull(); // sibling of q1
      expect(t.emitted).toContain(branch!.id);
      // The answer streamed under the new branch (via the flow runner).
      const answer = t.chatService
        .nodes()
        .find((n) => n.role === 'assistant' && n.parentId === branch!.id);
      expect(answer).toBeDefined();
      expect(answer!.content).toBe('Generated.');
    });

    it('branches from an assistant answer by adding a child question', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.component.onDraftText('Continue from here');

      await t.component.saveAsBranchAndSend();
      t.fixture.detectChanges();

      const branch = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Continue from here');
      expect(branch).not.toBeUndefined();
      expect(branch!.parentId).toBe('a1');
      expect(t.emitted).toContain(branch!.id);
      const answer = t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === branch!.id);
      expect(answer?.content).toBe('Generated.');
    });

    it('uses the model selected in the editor for the branch stream', async () => {
      const q1 = node({ id: 'q1', content: 'Original' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Alternative path');
      // The user switches the editor model before branching.
      t.component.branchModelId.set('beta/model');

      await t.component.saveAsBranchAndSend();
      t.fixture.detectChanges();

      // The new sibling question AND its streamed answer use the selected
      // editor model — the change is no longer ignored.
      const branch = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Alternative path');
      expect(branch).not.toBeUndefined();
      expect(branch!.modelId).toBe('beta/model');
      expect(branch!.providerId).toBe('prov-1');
      const answer = t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === branch!.id);
      expect(answer).toBeDefined();
      expect(answer!.modelId).toBe('beta/model');
      // The write model that streamed the answer is the selected one.
      const req = t.orch.completion.mock.calls[0][1] as { model?: { modelId?: string } };
      expect(req.model?.modelId).toBe('beta/model');
    });

    it('an IMAGE-ONLY branch fills the new assistant answer with the direction and attaches the image', async () => {
      const q1 = node({ id: 'q1', content: 'Original' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      (t.orch.completion as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,QQ==' }] }
      });
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Render the castle');

      await t.component.saveAsBranchAndSend();
      t.fixture.detectChanges();

      const branch = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Render the castle');
      expect(branch).not.toBeUndefined();
      // The assistant answer's VERSIONED node (editAssistant versions away the
      // placeholder): it carries the direction text AND the generated image.
      const answer = t.chatService
        .nodes()
        .filter((n) => n.role === 'assistant' && n.parentId === branch!.id)
        .find((n) => (n.attachments ?? []).length > 0)
        ?? t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === branch!.id && n.isCurrent);
      expect(answer).toBeDefined();
      expect(answer!.content).toBe('Render the castle');
      expect((answer!.attachments ?? []).length).toBe(1);
      expect(answer!.attachments![0].name).toMatch(/^illustration-1\./);
    });

    it('closes the editor and clears the edit session after branching', async () => {
      const q1 = node({ id: 'q1', content: 'Original' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Alternative path');
      const session = TestBed.inject(NodeEditSession);
      expect(session.isDirty()).toBe(true);

      await t.component.saveAsBranchAndSend();
      t.fixture.detectChanges();

      // The draft was consumed — the editor closes and no stale session stays
      // behind, so a later edit does not start out dirty.
      expect(t.component.isEditing()).toBe(false);
      expect(session.editingNodeId()).toBeNull();
      expect(session.isDirty()).toBe(false);
    });
  });

  describe('insert', () => {
    it('inserts a new question above and hangs the old one under the new answer', async () => {
      const q1 = node({ id: 'q1', content: 'Earlier question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old answer',
      });

      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Inserted question');

      await t.component.saveAsInsertAndSend();
      t.fixture.detectChanges();

      const inserted = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Inserted question');
      expect(inserted).not.toBeUndefined();
      expect(inserted!.parentId).toBeNull();
      // the new assistant answer hangs under the inserted question (the
      // CURRENT answer — versioned, the placeholder is retired).
      const answer = t.chatService.getChildren(inserted!.id).find((n) => n.role === 'assistant')!;
      expect(answer).toBeDefined();
      // the old question now hangs under the new answer
      expect(t.chatService.nodes().find((n) => n.id === 'q1')?.parentId).toBe(answer.id);
    });

    it('does nothing when called on an assistant node', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      t.component.onDraftText('Should not insert');

      await t.component.saveAsInsertAndSend();
      t.fixture.detectChanges();

      expect(
        t.chatService.nodes().filter((n) => n.role === 'user' && n.content === 'Should not insert')
          .length,
      ).toBe(0);
    });

    it('uses the model selected in the editor for the inserted stream', async () => {
      const q1 = node({ id: 'q1', content: 'Earlier question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Inserted question');
      // The user switches the editor model before inserting.
      t.component.branchModelId.set('beta/model');

      await t.component.saveAsInsertAndSend();
      t.fixture.detectChanges();

      const inserted = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Inserted question');
      expect(inserted).not.toBeUndefined();
      expect(inserted!.modelId).toBe('beta/model');
      expect(inserted!.providerId).toBe('prov-1');
      const answer = t.chatService.getChildren(inserted!.id).find((n) => n.role === 'assistant')!;
      expect(answer).toBeDefined();
      expect(answer.modelId).toBe('beta/model');
      const req = t.orch.completion.mock.calls[0][1] as { model?: { modelId?: string } };
      expect(req.model?.modelId).toBe('beta/model');
    });

    it('closes the editor and clears the edit session after inserting', async () => {
      const q1 = node({ id: 'q1', content: 'Earlier question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.startEditing(q1);
      t.component.onDraftText('Inserted question');
      const session = TestBed.inject(NodeEditSession);
      expect(session.isDirty()).toBe(true);

      await t.component.saveAsInsertAndSend();
      t.fixture.detectChanges();

      // Same as Branch: the edit session must not stay behind dirty.
      expect(t.component.isEditing()).toBe(false);
      expect(session.editingNodeId()).toBeNull();
      expect(session.isDirty()).toBe(false);
    });
  });

  describe('structure generation', () => {
    it('offers the heading button only on assistant nodes', () => {
      t.createFixture(node({ role: 'user', content: 'Question' }));
      expect(t.titleButton('Generate a chapter heading for this answer')).toBeNull();

      t.createFixture(node({ role: 'assistant', content: 'Answer' }));
      expect(t.titleButton('Generate a chapter heading for this answer')).not.toBeNull();
    });

    it('drives the structure-heading use case with the chapter model and activates the created node', async () => {
      const q1 = node({ id: 'q1', content: 'Story context' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Chapter text',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);

      // The real flow (covered in flows.spec.ts) creates/patches the heading
      // node and returns its id — the component activates it.
      (t.runner.run as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        text: { status: 'ok', value: 'Generated structure' },
        flow: { status: 'ok', value: { structureNodeId: 'h1', activateId: 'h1', empty: false } }
      });
      await t.component.generateHeading();

      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { modelId?: string; providerId?: string };
      };
      expect(build.usecase).toBe('structure-heading');
      expect(build.vars?.modelId).toBe('alpha/model');
      expect(build.vars?.providerId).toBe('prov-1');
      expect(t.emitted).toContain('h1');
    });

    it('passes only the current chapter node as the anchor', async () => {
      const q1 = node({ id: 'q1', content: 'Story context' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Sole context',
      });
      const a2 = node({
        id: 'a2',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Other answer',
      });
      await t.openChat([q1, a1, a2]);
      t.createFixture(a1);

      (t.runner.run as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        flow: { status: 'ok', value: { structureNodeId: 'h9', activateId: 'h9', empty: false } }
      });
      await t.component.generateHeading();

      const build = t.runner.run.mock.calls[0][0] as { node?: { id?: string } };
      expect(build.node?.id).toBe('a1');
    });

    it('does nothing when called on a non-assistant node', async () => {
      const q1 = node({ id: 'q1', content: 'Story context' });
      await t.openChat([q1]);
      t.createFixture(q1);

      await t.component.generateHeading();

      expect(t.runner.run).not.toHaveBeenCalled();
    });
  });

  describe('regenerate', () => {
    it('deletes the answer and its subtree, activates the parent, and re-streams', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
        modelId: 'alpha/model',
      });
      const d = node({ id: 'd', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, d]);
      t.confirmResolves(true);
      t.createFixture(a1);

      await t.component.regenerateAnswer();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeUndefined();
      expect(t.chatService.nodes().find((n) => n.id === 'd')).toBeUndefined();
      expect(t.emitted).toContain('q1');
      // A fresh answer was streamed under the question by the flow runner.
      const fresh = t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === 'q1');
      expect(fresh).toBeDefined();
      expect(fresh!.content).toBe('Generated.');
    });

    it('does nothing while already loading or generating', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.chatService.startGeneration('a1');
      t.createFixture(a1);

      await t.component.regenerateAnswer();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
      t.chatService.stopGeneration();
    });

    it('an IMAGE-ONLY regenerate fills the fresh answer with the direction and attaches the image', async () => {
      const q1 = node({ id: 'q1', content: 'Render the castle' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old chapter',
        modelId: 'alpha/model',
      });
      const d = node({ id: 'd', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, d]);
      t.confirmResolves(true);
      (t.orch.completion as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,QQ==' }] }
      });
      t.createFixture(a1);

      await t.component.regenerateAnswer();
      t.fixture.detectChanges();

      const fresh = t.chatService
        .nodes()
        .filter((n) => n.role === 'assistant' && n.parentId === 'q1')
        .find((n) => (n.attachments ?? []).length > 0)
        ?? t.chatService.nodes().find((n) => n.role === 'assistant' && n.parentId === 'q1' && n.isCurrent);
      expect(fresh).toBeDefined();
      // The model returned ONLY an image → the fresh chapter carries the
      // direction text and the picture is attached below it.
      expect(fresh!.content).toBe('Render the castle');
      expect((fresh!.attachments ?? []).length).toBe(1);
      expect(fresh!.attachments![0].name).toMatch(/^illustration-1\./);
      expect(fresh!.attachments![0].dataUrl).toBe('data:image/png;base64,QQ==');
    });
  });

  describe('regenerateInPlace', () => {
    it('replaces only this answer and re-hangs the following text under the new one', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
        modelId: 'alpha/model',
      });
      const d1 = node({
        id: 'd1', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction',
      });
      const a2 = node({
        id: 'a2',
        chatId: 'chat-1',
        parentId: 'd1',
        role: 'assistant',
        content: 'Following text',
        modelId: 'alpha/model',
      });
      await t.openChat([q1, a1, d1, a2]);
      t.confirmResolves(true);
      t.createFixture(a1);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      // The old answer is retired (kept as a prior version), not deleted…
      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
      expect(t.chatService.nodes().find((n) => n.id === 'a1')!.isCurrent).toBe(false);
      // …the following text survives intact.
      expect(t.chatService.nodes().find((n) => n.id === 'd1')).toBeDefined();
      expect(t.chatService.nodes().find((n) => n.id === 'a2')).toBeDefined();

      // A fresh answer hangs under the question and adopts the preserved subtree.
      const newAnswer = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(newAnswer).toBeDefined();
      expect(newAnswer.id).not.toBe('a1');
      expect(newAnswer.previousVersionId).toBe('a1');
      expect(newAnswer.content).toBe('Generated.');
      expect(t.chatService.getChildren(newAnswer.id).map((n) => n.id)).toContain('d1');
      expect(t.chatService.getActiveChild(newAnswer.id)?.id).toBe('d1');

      expect(t.emitted).toContain('q1');
    });

    it('with no following text it behaves like a plain regenerate', async () => {
      const older = new Date(Date.now() - 60_000).toISOString();
      const newer = new Date().toISOString();
      const q1 = node({ id: 'q1', content: 'Question', createdAt: older, updatedAt: older });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
        modelId: 'alpha/model',
        createdAt: older,
        updatedAt: older,
      });
      // A later sibling question under q1 so the active path ends on it, not
      // on a1 — otherwise selectChat auto-adds a draft question under a1.
      const q2 = node({
        id: 'q2',
        parentId: 'q1',
        content: 'Question 2',
        createdAt: newer,
        updatedAt: newer,
      });
      await t.openChat([q1, a1, q2]);
      t.createFixture(a1);
      t.confirmResolves(true);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      // The confirmation dialog still opens (it carries the editable prompt),
      // and confirming without changes behaves like a plain regenerate — the
      // original answer is kept as a prior version of the new one.
      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
      expect(t.chatService.nodes().find((n) => n.id === 'a1')!.isCurrent).toBe(false);
      const newAnswer = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(newAnswer).toBeDefined();
      expect(newAnswer.id).not.toBe('a1');
      expect(newAnswer.previousVersionId).toBe('a1');
      expect(newAnswer.content).toBe('Generated.');
    });

    it('asks for confirmation when there is following text; aborting keeps the node', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
        modelId: 'alpha/model',
      });
      const d1 = node({
        id: 'd1', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction',
      });
      await t.openChat([q1, a1, d1]);
      t.confirmResolves(false);
      t.createFixture(a1);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'a1')).toBeDefined();
    });

    it('an IMAGE-ONLY rewrite preserves the OLD attachments and merges the NEW image', async () => {
      const q1 = node({ id: 'q1', content: 'Render the castle' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old chapter',
        modelId: 'alpha/model',
        attachments: [{
          id: 'old-img', name: 'illustration-1.png', mimeType: 'image/png', size: 4,
          dataUrl: 'data:image/png;base64,OLDOLD'
        }]
      });
      const d1 = node({
        id: 'd1', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction',
      });
      const a2 = node({
        id: 'a2',
        chatId: 'chat-1',
        parentId: 'd1',
        role: 'assistant',
        content: 'Following text',
        modelId: 'alpha/model',
      });
      await t.openChat([q1, a1, d1, a2]);
      t.confirmResolves(true);
      (t.orch.completion as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,QQ==' }] }
      });
      t.createFixture(a1);

      await t.component.regenerateInPlace();
      t.fixture.detectChanges();

      const newAnswer = t.chatService.getChildren('q1').find((n) => n.role === 'assistant')!;
      expect(newAnswer).toBeDefined();
      expect(newAnswer.id).not.toBe('a1');
      // The original answer is kept as a retired prior version of the rewrite.
      expect(newAnswer.previousVersionId).toBe('a1');
      expect(t.chatService.nodes().find((n) => n.id === 'a1')!.isCurrent).toBe(false);
      // An image-only rewrite → the fresh answer repeats the direction, keeps
      // the OLD image AND adds the new one (renumbered after the old).
      expect(newAnswer.content).toBe('Render the castle');
      expect((newAnswer.attachments ?? []).length).toBe(2);
      expect(newAnswer.attachments![0].dataUrl).toBe('data:image/png;base64,OLDOLD');
      expect(newAnswer.attachments![0].name).toBe('illustration-1.png');
      expect(newAnswer.attachments![1].name).toBe('illustration-2.png');
      expect(newAnswer.attachments![1].dataUrl).toBe('data:image/png;base64,QQ==');
      expect(t.chatService.getChildren(newAnswer.id).map((n) => n.id)).toContain('d1');
    });
  });
});
