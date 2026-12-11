import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';

describe('ChatNodeComponent — chrome & status', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });

  describe('node chrome', () => {
    it('shows the Dir badge for a user node and the Ch badge for an assistant', () => {
      t.createFixture(node({ role: 'user', content: 'Hello' }));
      expect(t.fixture.nativeElement.querySelector('.badge.question')).not.toBeNull();

      t.createFixture(node({ role: 'assistant', content: 'Hi' }));
      expect(t.fixture.nativeElement.querySelector('.badge.answer')).not.toBeNull();
    });

    it('shows the version and char count metadata', () => {
      t.createFixture(node({ role: 'assistant', content: '12345', version: 3 }));
      const text = (t.fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('v3');
      expect(text).toContain('5 chars');
    });

    it('applies role and draft CSS classes to the container', () => {
      t.createFixture(node({ role: 'user', content: 'Hello' }));
      let el = t.fixture.nativeElement.querySelector('.node');
      expect(el).not.toBeNull();
      expect((el as HTMLElement).classList).toContain('question-node');
      expect((el as HTMLElement).classList).not.toContain('answer-node');

      t.createFixture(node({ role: 'assistant', content: 'Hi' }));
      el = t.fixture.nativeElement.querySelector('.node');
      expect((el as HTMLElement).classList).toContain('answer-node');
    });

    it('emits the data-node-id attribute', () => {
      t.createFixture(node({ id: 'custom-42' }));
      expect(t.fixture.nativeElement.querySelector('.node')?.getAttribute('data-node-id')).toBe(
        'custom-42',
      );
    });

    it('exposes the node through the node input signal', () => {
      const cn = node({ id: 'abc', role: 'assistant' });
      t.createFixture(cn);
      expect(t.component.node()).toEqual(cn);
    });
  });

  describe('branch switcher', () => {
    it('is hidden when the node has no siblings', () => {
      t.createFixture(node({ content: 'Only child' }));
      expect(t.fixture.nativeElement.querySelector('.branch-switcher')).toBeNull();
    });

    it('shows the branch count when siblings exist', async () => {
      const q1 = node({ id: 'q1', content: 'First' });
      const q2 = node({ id: 'q2', content: 'Second' });
      await t.openChat([q1, q2]);
      t.createFixture(q1, q2.id);
      expect(t.fixture.nativeElement.querySelector('.branch-switcher')).not.toBeNull();
      const text =
        (t.fixture.nativeElement.querySelector('.branch-count') as HTMLElement).textContent ?? '';
      expect(text).toContain('2 / 2');
    });

    it('navigates to the previous sibling via prevSibling()', async () => {
      const q1 = node({ id: 'q1', content: 'First' });
      const q2 = node({ id: 'q2', content: 'Second' });
      await t.openChat([q1, q2]);
      t.createFixture(q1, q2.id);
      t.component.prevSibling();
      expect(t.emitted).toEqual(['q1']);
    });

    it('navigates to the next sibling via nextSibling()', async () => {
      const q1 = node({ id: 'q1', content: 'First' });
      const q2 = node({ id: 'q2', content: 'Second' });
      await t.openChat([q1, q2]);
      t.createFixture(q2, q1.id);
      t.component.nextSibling();
      expect(t.emitted).toEqual(['q2']);
    });

    it('does nothing for a single node', () => {
      t.createFixture(node({ content: 'Solo' }));
      t.component.prevSibling();
      t.component.nextSibling();
      expect(t.emitted).toEqual([]);
    });

    it('prev/next buttons call prevSibling/nextSibling', async () => {
      const q1 = node({ id: 'q1', content: 'First' });
      const q2 = node({ id: 'q2', content: 'Second' });
      const q3 = node({ id: 'q3', content: 'Third' });
      await t.openChat([q1, q2, q3]);
      t.createFixture(q1, q2.id);
      const prev = t.titleButton('Previous fork');
      const next = t.titleButton('Next fork');
      expect(prev).not.toBeNull();
      expect(next).not.toBeNull();

      prev!.click();
      expect(t.emitted).toEqual(['q1']);

      t.emitted.length = 0;
      next!.click();
      expect(t.emitted).toEqual(['q3']);
    });
  });

  describe('delete & remove buttons', () => {
    it('renders delete and remove buttons for a user node', () => {
      t.createFixture(node({ content: 'Hello' }));
      expect(t.titleButton('Delete this section and all following text')).not.toBeNull();
      expect(
        t.titleButton(
          'Delete this section only. Following text stays and attaches to its predecessor.',
        ),
      ).not.toBeNull();
    });

    it('deletes the node and its subtree after confirmation', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
      await t.openChat([q1]);
      t.confirmResolves(true);
      t.createFixture(q1);

      await t.component.deleteNode();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')).toBeUndefined();
      // the app guarantees the active path ends on an empty question
      expect(t.chatService.nodes().some((n) => n.role === 'user' && !n.content?.trim())).toBe(true);
    });

    it('keeps the node when confirmation is declined', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
      await t.openChat([q1]);
      t.confirmResolves(false);
      t.createFixture(q1);

      await t.component.deleteNode();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')).not.toBeUndefined();
    });

    it('does not ask for confirmation on a trivial (empty) node', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      vi.spyOn(t.confirm, 'ask').mockResolvedValue(false);
      t.createFixture(q1);

      await t.component.deleteNode();
      t.fixture.detectChanges();

      expect(t.confirm.ask).not.toHaveBeenCalled();
      expect(t.chatService.nodes().find((n) => n.id === 'q1')).toBeUndefined();
    });

    it('remove keeps the children and reparents them to the parent', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.confirmResolves(true);
      t.createFixture(q1);

      await t.component.deleteNodeOnly();
      t.fixture.detectChanges();

      expect(t.chatService.nodes().find((n) => n.id === 'q1')).toBeUndefined();
      expect(t.chatService.nodes().find((n) => n.id === 'a1')?.parentId).toBeNull();
      // after removal the remaining child becomes active
      expect(t.emitted).toContain('a1');
    });

    it('disables the delete button while a generation is running', () => {
      t.chatService.startGeneration('n1');
      t.createFixture(node({ id: 'n1', content: 'Hello' }));
      t.expectButtonDisabled(t.titleButton('Delete this section and all following text'));
      t.chatService.stopGeneration();
    });
  });

  describe('copy button', () => {
    it('copies the node content to the clipboard and shows the copied state', async () => {
      const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
      (navigator as any).clipboard = clipboard;
      t.createFixture(node({ content: 'Copy me' }));

      await t.component.copyContent();
      t.fixture.detectChanges();

      expect(clipboard.writeText).toHaveBeenCalledWith('Copy me');
      expect(t.component.copied()).toBe(true);
      expect((t.fixture.nativeElement as HTMLElement).textContent).toContain('Copied');
    });
  });

  describe('thinking toggle', () => {
    it('exposes hasThinking and shows the thinking body once opened', () => {
      const cn = node({ role: 'assistant', content: 'Answer', thinking: 'Chain of thought' });
      t.createFixture(cn);

      expect(t.component.hasThinking()).toBe(true);
      expect(t.fixture.nativeElement.querySelector('.thinking-body')).toBeNull();

      const toggle = t.fixture.nativeElement.querySelector('.thinking-toggle') as HTMLButtonElement;
      expect(toggle).not.toBeNull();
      toggle.click();
      t.fixture.detectChanges();

      expect(t.component.thinkingClosed()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.thinking-body')).not.toBeNull();
    });

    it('hides the toggle when there is no thinking text', () => {
      t.createFixture(node({ role: 'assistant', content: 'Answer', thinking: null }));
      expect(t.component.hasThinking()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.thinking-toggle')).toBeNull();
    });

    it('thinking is hidden by default and stays open once the user opens it (even while live)', async () => {
      // jsdom has no scrollIntoView (not even defined); the live
      // follow-thinking path calls it.
      const original = (HTMLElement.prototype as any).scrollIntoView;
      (HTMLElement.prototype as any).scrollIntoView = () => {};
      try {
        const cn = node({ id: 'n1', role: 'assistant', content: '', thinking: 'Chain of thought' });
        await t.openChat([cn]);
        // Presented (live) node — but thinking must STILL be hidden by default.
        t.chatService.setPresentedNode(cn.id);
        t.createFixture(cn);
        await t.fixture.whenStable();
        await new Promise(r => setTimeout(r, 0)); // flush afterRenderEffect
        t.fixture.detectChanges();

        expect(t.component.thinkingClosed()).toBe(true); // default hidden
        expect(t.fixture.nativeElement.querySelector('.thinking-body')).toBeNull();

        // The user OPENS it — it appears and stays open while live.
        const toggle = t.fixture.nativeElement.querySelector('.thinking-toggle') as HTMLButtonElement;
        toggle.click();
        t.fixture.detectChanges();
        await new Promise(r => setTimeout(r, 0)); // flush afterRenderEffect
        expect(t.component.thinkingClosed()).toBe(false);
        expect(t.fixture.nativeElement.querySelector('.thinking-body')).not.toBeNull();

        // The user CLOSES it again.
        toggle.click();
        t.fixture.detectChanges();
        await new Promise(r => setTimeout(r, 0)); // flush afterRenderEffect
        expect(t.component.thinkingClosed()).toBe(true);
        expect(t.fixture.nativeElement.querySelector('.thinking-body')).toBeNull();
      } finally {
        (HTMLElement.prototype as any).scrollIntoView = original;
      }
    });

    it('pauses auto-follow (content + thinking) once the user scrolls, so the large toggle stays reachable', async () => {
      const original = (HTMLElement.prototype as any).scrollIntoView;
      (HTMLElement.prototype as any).scrollIntoView = () => {};
      try {
        const cn = node({ id: 'n1', role: 'assistant', content: '', thinking: 'Chain of thought' });
        await t.openChat([cn]);
        t.chatService.setPresentedNode(cn.id);
        t.createFixture(cn);
        await t.fixture.whenStable();
        await new Promise(r => setTimeout(r, 0)); // arm the follow listener
        t.fixture.detectChanges();
        expect((t.component as any).followPausedByUser).toBe(false);

        // The user scrolls (wheel) — auto-follow must pause so the view
        // stops re-snapping (allowing them to scroll up to the close toggle).
        document.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }));
        expect((t.component as any).followPausedByUser).toBe(true);
      } finally {
        (HTMLElement.prototype as any).scrollIntoView = original;
      }
    });
  });

  describe('generating assistant (incl. background buffer)', () => {
    it('shows a spinner instead of "Generation stopped" for a generating but NOT presented node', () => {
      // A background buffer of the presenter queue: an active LLM stream, but
      // NOT the presented (revealed) node.
      t.chatService.startGeneration('n1');
      t.createFixture(node({ id: 'n1', role: 'assistant', content: '', thinking: '' }));

      expect(t.component.isGeneratingAssistant()).toBe(true);
      expect(t.component.isThinkingLive()).toBe(false); // not the presented node
      const empty = t.fixture.nativeElement.querySelector('.empty-answer.generating');
      expect(empty).not.toBeNull();
      expect(empty.querySelector('.spinner')).not.toBeNull();
      expect(t.fixture.nativeElement.textContent).not.toContain('Generation stopped');
      t.chatService.stopGeneration();
    });

    it('still shows "Generation stopped" only for an idle empty assistant', () => {
      t.createFixture(node({ id: 'n1', role: 'assistant', content: '', thinking: '' }));
      expect(t.component.isGeneratingAssistant()).toBe(false);
      expect(t.fixture.nativeElement.textContent).toContain('Generation stopped');
    });
  });

  describe('prior versions toggle', () => {
    it('shows prior versions when opened', async () => {
      const prev = node({
        id: 'v1',
        chatId: 'chat-1',
        parentId: null,
        role: 'assistant',
        content: 'Older',
        previousVersionId: null,
        version: 1,
      });
      const cur = node({
        id: 'v2',
        chatId: 'chat-1',
        parentId: null,
        role: 'assistant',
        content: 'Newer',
        previousVersionId: 'v1',
        version: 2,
      });

      t.api.nodes = [prev, cur];
      await t.chatService.loadNodes('chat-1');
      t.createFixture(cur);

      expect(t.component.priorVersions().map((v) => v.id)).toEqual(['v1']);

      const toggle = t.fixture.nativeElement.querySelector('.prior-toggle') as HTMLButtonElement;
      expect(toggle).not.toBeNull();
      toggle.click();
      t.fixture.detectChanges();

      expect(t.component.showPriorVersions()).toBe(true);
      expect(t.fixture.nativeElement.querySelectorAll('.prior-version').length).toBe(1);
    });
  });

  describe('stop generation', () => {
    it('shows a stop button while generating and stops the generation on click', () => {
      t.chatService.startGeneration('n1');
      t.createFixture(node({ id: 'n1', content: 'Hello' }));

      const stop = t.titleButton('Stop generation');
      expect(stop).not.toBeNull();
      stop!.click();
      expect(t.chatService.generatingNodeId()).toBeNull();
    });

    it('shows a "Finish & stop" button that keeps the current stream alive', () => {
      t.chatService.startGeneration('n1');
      t.createFixture(node({ id: 'n1', content: 'Hello' }));

      const soft = t.titleButton(
        'Finish the current answer, keep what was generated so far, and stop any following generation'
      );
      expect(soft).not.toBeNull();
      expect(soft!.disabled).toBe(false);
      soft!.click();
      t.fixture.detectChanges();

      // The graceful stop is requested, but the in-flight stream is NOT
      // aborted — its (still being created) results are preserved.
      expect(t.chatService.gracefulStop()).toBe(true);
      expect(t.chatService.generatingNodeId()).toBe('n1');
      expect(t.chatService.isOperationCancelled()).toBe(false);
      expect(t.chatService.shouldStopAfterCurrentStep()).toBe(true);

      // Clear feedback that the press took effect: the button is disabled
      // and now reports "Finishing…" (and carries the .stopping class).
      expect(soft!.disabled).toBe(true);
      expect(soft!.textContent).toContain('Finishing…');
      expect(soft!.classList.contains('stopping')).toBe(true);
    });
  });

  describe('helper API', () => {
    it('isLeafNode / isQuestion / hasSiblings reflect the tree', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: '',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);

      expect(t.component.isQuestion()).toBe(false);
      expect(t.component.isLeafNode()).toBe(true);
      expect(t.component.hasSiblings).toBe(false);
    });

    it('resolves a preferred model from the enabled models', () => {
      t.createFixture(node({ content: 'Hi', role: 'user' }));
      expect(t.component.resolvePreferredModelId(node({ content: 'Hi' }))).toBe('alpha/model');
    });

    it('prefers the LAST USER node’s model for an unsent direction (never the chapter’s)', async () => {
      const q1 = node({ id: 'q1', content: 'Question', modelId: 'beta/model' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        modelId: 'alpha/model',
      });
      const draft = node({ id: 'd1', chatId: 'chat-1', parentId: 'a1', role: 'user', content: '' });
      await t.openChat([q1, a1, draft]);
      t.createFixture(draft);

      expect(t.component.resolvePreferredModelId(draft)).toBe('beta/model');
    });

    it('renderedHtml follows the node content', () => {
      t.createFixture(node({ content: '**Bold**' }));
      expect(t.component.renderedHtml()).toContain('Bold');
    });
  });
});
