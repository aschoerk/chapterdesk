import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';

describe('ChatNodeComponent — prepend (director)', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('prepend (director) feature', () => {
    it('opens the director dialog, calls the LLM, and inserts the two nodes before the current direction', async () => {
      const q1 = node({ id: 'q1', content: 'Root direction' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, q3]);
      t.createFixture(q3);

      t.prependConfirm('Custom director: these events are retold from outside the named characters.');
      await t.component.openPrependDialog();
      t.fixture.detectChanges();

      // The flow runner streamed through the orchestrator (mock): ONE call.
      expect(t.orch.completion).toHaveBeenCalled();
      const req = t.orch.completion.mock.calls[0][1] as { messages: { role: string; content: unknown }[] };
      const askMessages = req.messages;
      // Prior context is unchanged (interleaved, like a normal send).
      expect(askMessages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
      expect(String(askMessages[0].content)).toBe('Root direction');
      expect(String(askMessages[1].content)).toBe('Chapter one.');
      // The LAST message is the prompt (director instruction). q3 is a leaf so
      // there is no following assistant content.
      const prompt = String(askMessages[askMessages.length - 1].content);
      expect(prompt).toContain('Custom director: these events are retold');

      // Two new nodes were created: a USER director (the prompt) + an
      // assistant result, both BEFORE the current direction node.
      const nodes = t.chatService.nodes();
      const director = nodes.find(n => n.role === 'user' && n.content === 'Custom director: these events are retold from outside the named characters.');
      const resultNode = t.chatService.getChildren(director!.id).find(n => n.role === 'assistant');
      expect(director).toBeDefined();
      expect(resultNode).toBeDefined();
      // Chain: a1 → director(user) → result(assistant) → q3 (both before the current direction).
      expect(director!.parentId).toBe('a1');
      expect(resultNode!.parentId).toBe(director!.id);
      expect(t.chatService.nodes().find(n => n.id === 'q3')?.parentId).toBe(resultNode!.id);
      // The current direction was adopted under the streamed result.

      // Persisted + active for the current node.
      expect(t.component.prependEnabled()).toBe(true);
      expect(JSON.parse(localStorage.getItem('chat.prependByNodeId')!)).toEqual({
        q3: 'Custom director: these events are retold from outside the named characters.'
      });
    });

    it('appends the assistant node content FOLLOWING the current node at the end of the prompt', async () => {
      // Upstream: q1 → a1(Chapter one.). Current direction: q2. Downstream
      // following chapters: a2 (Chapter two.), a3 (Chapter three.).
      const q1 = node({ id: 'q1', content: 'Root direction' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q2 = node({ id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction two' });
      const a2 = node({ id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Chapter two.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a2', role: 'user', content: 'Direction three' });
      const a3 = node({ id: 'a3', chatId: 'chat-1', parentId: 'q3', role: 'assistant', content: 'Chapter three.' });
      const q4 = node({ id: 'q4', chatId: 'chat-1', parentId: 'a3', role: 'user', content: '' });
      await t.openChat([q1, a1, q2, a2, q3, a3, q4]);
      t.createFixture(q2);

      t.prependConfirm('RECAP');
      await t.component.openPrependDialog();

      // The flow runner streamed through the orchestrator (mock).
      expect(t.orch.completion).toHaveBeenCalledTimes(1);
      const req = t.orch.completion.mock.calls[0][1] as { messages: { role: string; content: unknown }[] };
      const askMessages = req.messages;
      expect(askMessages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
      expect(String(askMessages[0].content)).toBe('Root direction');
      expect(String(askMessages[1].content)).toBe('Chapter one.');
      // The LAST message (the prompt) ends with the FOLLOWING assistant
      // chapters — Chapter two. and Chapter three. — appended after the
      // director instruction.
      const prompt = String(askMessages[askMessages.length - 1].content);
      expect(prompt).toContain('RECAP');
      expect(prompt).toContain('Chapter two.');
      expect(prompt).toContain('Chapter three.');
      // The prompt must end with the following content, not the prior chapter.
      expect(prompt.indexOf('Chapter three.')).toBeGreaterThan(prompt.indexOf('Chapter two.'));
      expect(prompt.indexOf('Chapter two.')).toBeGreaterThan(prompt.indexOf('RECAP'));
    });

    it('offers the model picker seeded with the direction\'s model', async () => {
      const q1 = node({ id: 'q1', content: 'Root direction', modelId: 'alpha/model', providerId: 'prov-1' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, q3]);
      t.createFixture(q3, 'a1');

      t.prependConfirm('DIRECTOR');
      await t.component.openPrependDialog();

      const openArgs = (t.prependDialog.open as ReturnType<typeof vi.fn>).mock.calls[0];
      const options = openArgs[2] as { models: { modelId: string }[]; modelId: string; providerId: string };
      expect(options.models.map(m => m.modelId)).toEqual(['alpha/model', 'beta/model']);
      // The empty composer carries no model → the card's preference (the
      // previous chapter's/answer's model) is proposed.
      expect(options.modelId).toBe('alpha/model');
    });

    it('uses the model chosen in the prepend dialog for the director generation', async () => {
      const q1 = node({ id: 'q1', content: 'Root direction' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, q3]);
      t.createFixture(q3);

      t.prependConfirm('DIRECTOR', 'beta/model', 'prov-1');
      await t.component.openPrependDialog();

      // The request goes to the dialog's model, not the resolved default…
      const req = t.orch.completion.mock.calls[0][1] as { model?: { modelId?: string } };
      expect(req.model?.modelId).toBe('beta/model');
      // …and the created director + result nodes are bound to it.
      const director = t.chatService.nodes().find(n => n.role === 'user' && n.content === 'DIRECTOR')!;
      expect(director.modelId).toBe('beta/model');
      const answer = t.chatService.nodes().find(n => n.role === 'assistant' && n.parentId === director.id)!;
      expect(answer.modelId).toBe('beta/model');
    });

    it('a cancelled dialog keeps the state', async () => {      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      t.prependConfirm('The events have already occurred.');
      await t.component.openPrependDialog();
      expect(t.component.prependEnabled()).toBe(true);

      t.prependConfirm(null); // cancel
      await t.component.openPrependDialog();
      expect(t.component.prependEnabled()).toBe(true);
    });

    it('an empty confirmation clears the director', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      t.prependConfirm('Some text');
      await t.component.openPrependDialog();
      expect(t.component.prependEnabled()).toBe(true);

      t.prependConfirm('');
      await t.component.openPrependDialog();
      expect(t.component.prependEnabled()).toBe(false);
      expect(JSON.parse(localStorage.getItem('chat.prependByNodeId')!)).toEqual({});
    });

    it('reads a pre-stored prepend text for the rendered node', async () => {
      const q1 = node({ id: 'q1', content: '' });
      localStorage.setItem('chat.prependByNodeId', JSON.stringify({ q1: 'custom director' }));
      await t.openChat([q1]);
      t.createFixture(q1);

      expect(t.component.prependEnabled()).toBe(true);
      expect(t.component.prependText()).toBe('custom director');
    });

    it('shows the prepend toggle only for a user (direction) node', async () => {
      // A user node that already has an answer (not the empty draft composer).
      const q1 = node({ id: 'q1', content: 'A direction with a chapter' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'The chapter.' });
      await t.openChat([q1, a1]);
      t.createFixture(q1);

      const toggle = t.buttons().find((b) => (b.textContent || '').trim() === 'Prepend');
      expect(toggle).not.toBeNull();
      expect(toggle!.getAttribute('title')).toBe('Insert a director instruction before this direction: it invents events and situations that illustrate and lead up to the following chapters (≤ 5000 tokens) without contradicting them.');

      // A non-user (assistant) node should NOT carry the prepend button.
      t.createFixture(a1);
      t.fixture.detectChanges();
      const notFound = t.buttons().find((b) => (b.textContent || '').trim() === 'Prepend');
      expect(notFound).toBeUndefined();
    });

    it('uses the stored edited text over the characters-based default in the LLM call', async () => {
      const q1 = node({ id: 'q1', content: 'A' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction three' });
      const a3 = node({ id: 'a3', chatId: 'chat-1', parentId: 'q3', role: 'assistant', content: 'Chapter following.' });
      await t.openChat([q1, a1, q3, a3]);
      t.createFixture(q3);

      localStorage.setItem(
        'chat-client.elaborate.byChatId',
        JSON.stringify({ 'chat-1': { lastChapter: 2, characters: 'Anna, Ben' } }),
      );
      t.prependConfirm('My own director text (chars ignored).');
      await t.component.openPrependDialog();

      const req = t.orch.completion.mock.calls[0][1] as { messages: { role: string; content: unknown }[] };
      const askMessages = req.messages;
      // The LAST message (the prompt) = edited text + the following chapter.
      const instruction = String(askMessages[askMessages.length - 1].content);
      expect(instruction).toContain('My own director text');
      expect(instruction).toContain('Chapter following.');
      expect(instruction).not.toContain('Anna');
    });

    it('falls back to the default director instruction when opening with no stored text', async () => {
      const q1 = node({ id: 'q1', content: 'A' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, q3]);
      t.createFixture(q3);

      // The dialog is seeded with the (basic) default — assert the proposal.
      t.prependConfirm(null); // cancel, nothing is stored / called
      await t.component.openPrependDialog();
      const proposed = (t.prependDialog.open as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      expect(proposed).toContain('Assume the events');
      expect(proposed).not.toContain('{{characters}}');
      expect(t.orch.completion).not.toHaveBeenCalled();
    });

    it('restricts the FOLLOWING chapter sequence in the prompt to 5000 tokens, dropping the farthest whole chapters', async () => {
      const ch1 = 'A'.repeat(6000); // ~1500 tokens each (chars/4)
      const ch2 = 'B'.repeat(6000);
      const ch3 = 'C'.repeat(6000);
      const ch4 = 'D'.repeat(6000);

      // Current node = q2. Following chapters after it: a2(ch2), a3(ch3), a4(ch4)
      // = 4500 tokens (≤ 5000). Adding a fifth (ch5) would exceed the cap, so
      // only the 3 nearest following chapters make it into the prompt.
      const ch5 = 'E'.repeat(6000);
      const q1 = node({ id: 'q1', content: 'q1' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: ch1 });
      const q2 = node({ id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Direction 2' });
      const a2 = node({ id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: ch2 });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a2', role: 'user', content: 'Direction 3' });
      const a3 = node({ id: 'a3', chatId: 'chat-1', parentId: 'q3', role: 'assistant', content: ch3 });
      const q4 = node({ id: 'q4', chatId: 'chat-1', parentId: 'a3', role: 'user', content: 'Direction 4' });
      const a4 = node({ id: 'a4', chatId: 'chat-1', parentId: 'q4', role: 'assistant', content: ch4 });
      const q5 = node({ id: 'q5', chatId: 'chat-1', parentId: 'a4', role: 'user', content: 'Direction 5' });
      const a5 = node({ id: 'a5', chatId: 'chat-1', parentId: 'q5', role: 'assistant', content: ch5 });
      const q6 = node({ id: 'q6', chatId: 'chat-1', parentId: 'a5', role: 'user', content: '' });
      await t.openChat([q1, a1, q2, a2, q3, a3, q4, a4, q5, a5, q6]);
      t.createFixture(q2);

      t.prependConfirm('DIRECTOR');
      await t.component.openPrependDialog();

      expect(t.orch.completion).toHaveBeenCalledTimes(1);
      const req = t.orch.completion.mock.calls[0][1] as { messages: { role: string; content: unknown }[] };
      const askMessages = req.messages;
      // Last message (the prompt) = DIRECTOR + the 3 nearest following chapters.
      const prompt = String(askMessages[askMessages.length - 1].content);
      expect(prompt).toContain('DIRECTOR');
      expect(prompt).toContain(ch2);
      expect(prompt).toContain(ch3);
      expect(prompt).toContain(ch4);
      // The farthest following whole chapter was dropped, never truncated.
      expect(prompt).not.toContain(ch5);

      // Prior context (like insert) is the path up to the parent (a1).
      expect(askMessages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
      expect(String(askMessages[1].content)).toBe(ch1);
    });

    it('a failed LLM call clears the prepend flag and inserts no nodes', async () => {
      const q1 = node({ id: 'q1', content: 'A' });
      const a1 = node({ id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter one.' });
      const q3 = node({ id: 'q3', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, q3]);
      t.createFixture(q3);

      (t.orch.completion as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
      t.prependConfirm('DIRECTOR');
      await t.component.openPrependDialog();
      await t.fixture.whenStable();
      t.fixture.detectChanges();

      expect(t.component.prependEnabled()).toBe(false);
      // The failed stream still created the director user node; the flag is
      // rolled back and no result was inserted.
      const nodes = t.chatService.nodes();
      expect(nodes.some(n => n.role === 'assistant' && n.content === 'Generated.')).toBe(false);
      expect(nodes.find(n => n.id === 'q3')?.parentId).toBe('a1');
    });

    it('after prepend the inserted director node becomes part of later contexts (incl. illustration)', async () => {
      const q1 = node({ id: 'q1', content: 'Root direction' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Mara folds the letter and watches the conductor pass.',
      });
      const q2 = node({ id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Night train, Mara at the window.' });
      const a2 = node({
        id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant',
        content: 'The train crosses a frozen bridge.',
      });
      await t.openChat([q1, a1, q2, a2]);

      const generation = TestBed.inject(GenerationSettingsService);
      generation.update('image-create', { providerId: 'prov-1', modelId: 'alpha/model' });

      t.createFixture(q2, 'a2');
      t.prependConfirm('DIRECTOR');
      await t.component.openPrependDialog();
      await t.component.illustrate();
      t.fixture.detectChanges();

      // The prepend flow inserted a real director USER node BEFORE q2; the
      // subsequent illustration routes through the orchestration and is
      // placed on the chapter (a2). The director node is part of the tree.
      expect(t.runner.run).toHaveBeenCalled();
      const illustrationBuild = t.runner.run.mock.calls.at(-1)?.[0] as { usecase?: string };
      expect(illustrationBuild.usecase).toBe('render-node');
      const director = t.chatService.nodes().find(n => n.role === 'user' && n.content === 'DIRECTOR');
      expect(director).toBeDefined();
      expect(director!.parentId).toBe('a1');
      // The chapter (current assistant child of q2) has the illustration
      // attachment (editAssistant versions, so read the isCurrent child).
      const chapter = t.chatService.getChildren('q2').find(n => n.role === 'assistant' && n.isCurrent)!;
      expect(chapter.attachments?.some(a => a.name.startsWith('illustration-'))).toBe(true);
    });
  });
});
