import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';
import { NodeEditSession } from '../../core/chat/node-edit-session';
import { ModelRecencyService } from '../../core/settings/model-recency.service';

describe('ChatNodeComponent — editing', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });

  describe('editing: enter & cancel', () => {
    it('starts editing and opens the inline editor', async () => {
      t.createFixture(node({ content: 'Hello' }));
      expect(t.component.isEditing()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.inline-content-editor')).toBeNull();

      await t.startEditing(node({ content: 'Hello' }));
      expect(t.component.isEditing()).toBe(true);
      expect(t.fixture.nativeElement.querySelector('.inline-content-editor')).not.toBeNull();
    });

    it('re-includes an excluded node in the model stream the moment it is edited', async () => {
      await t.openChat([
        node({ id: 'q1', content: 'Question', excludeFromContext: true }),
        node({ id: 'a1', parentId: 'q1', role: 'assistant', content: 'Answer one', excludeAfterSend: true }),
      ]);
      t.createFixture(t.chatService.nodes().find(n => n.id === 'q1')!);
      await t.startEditing();
      t.fixture.detectChanges();

      // Both exclusion flags are cleared as soon as the editor opens.
      expect(t.chatService.nodes().find(n => n.id === 'q1')?.excludeFromContext).toBe(false);
      expect(t.chatService.nodes().find(n => n.id === 'q1')?.excludeAfterSend).toBe(false);
    });

    it('opens the editor from the edit button', async () => {
      t.createFixture(node({ content: 'Hello' }));
      const edit = t.titleButton('Edit this section in place');
      expect(edit).not.toBeNull();
      edit!.click();
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.component.isEditing()).toBe(true);
    });

    it('a single click activates the node without opening the editor', async () => {
      t.createFixture(node({ id: 'n1', role: 'assistant', content: 'A chapter with text.' }));
      const area = t.fixture.nativeElement.querySelector('.node-content.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      // The node becomes active, but the editor stays closed.
      expect(t.emitted).toEqual(['n1']);
      expect(t.component.isEditing()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.inline-content-editor')).toBeNull();
    });

    it('a single click on the draft node (last direction in the chain) opens the editor', async () => {
      t.createFixture(node({ id: 'n1', role: 'user', content: '' }));
      const area = t.fixture.nativeElement.querySelector('.empty-draft.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.emitted).toEqual(['n1']);
      expect(t.component.isEditing()).toBe(true);
    });

    it('a single click on a direction that already has an answer only activates', async () => {
      await t.openChat([
        node({ id: 'q1', content: 'Direction' }),
        node({ id: 'a1', parentId: 'q1', role: 'assistant', content: 'A chapter with text.' }),
      ]);
      t.createFixture(t.chatService.nodes().find(n => n.id === 'q1')!);
      const area = t.fixture.nativeElement.querySelector('.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.emitted).toEqual(['q1']);
      expect(t.component.isEditing()).toBe(false);
    });

    it('captures the single-clicked caret offset for the draft node', async () => {
      t.createFixture(node({ role: 'user', content: 'Some direction' }));
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(5);
      const start = vi.spyOn(t.component, 'startEdit').mockResolvedValue(undefined);
      const area = t.fixture.nativeElement.querySelector('.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }));
      expect(start).toHaveBeenCalledWith('user', 5);
    });

    it('a single click inside a link does not activate the node', async () => {
      t.createFixture(node({ id: 'n1', role: 'assistant', content: 'A chapter with text.' }));
      const area = t.fixture.nativeElement.querySelector('.node-content.click-to-edit') as HTMLElement;
      const link = document.createElement('a');
      link.href = '#';
      area.appendChild(link);
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }));
      await t.fixture.whenStable();
      expect(t.emitted).toEqual([]);
      expect(t.component.isEditing()).toBe(false);
    });

    it('starts editing when the empty question content is double-clicked', async () => {
      t.createFixture(node({ role: 'user', content: '' }));
      const area = t.fixture.nativeElement.querySelector('.empty-draft.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.component.isEditing()).toBe(true);
    });

    it('starts editing when the chapter content is double-clicked', async () => {
      t.createFixture(node({ role: 'assistant', content: 'A chapter with text.' }));
      const area = t.fixture.nativeElement.querySelector('.node-content.click-to-edit') as HTMLElement;
      expect(area).not.toBeNull();
      area.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.component.isEditing()).toBe(true);
    });

    it('captures the double-clicked caret offset and passes it to startEdit', async () => {
      t.createFixture(node({ role: 'assistant', content: 'A chapter with text.' }));
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(7);
      const start = vi.spyOn(t.component, 'startEdit').mockResolvedValue(undefined);
      const area = t.fixture.nativeElement.querySelector('.node-content.click-to-edit') as HTMLElement;
      area.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 40, clientY: 40 }));
      expect(start).toHaveBeenCalledWith('user', 7);
    });

    it('uses the double-clicked caret offset as the editor scroll/caret target', async () => {
      t.createFixture(node({ role: 'assistant', content: 'A chapter with text.' }));
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(7);
      const area = t.fixture.nativeElement.querySelector('.node-content.click-to-edit') as HTMLElement;
      area.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 40, clientY: 40 }));
      await t.fixture.whenStable();
      // The rAF polyfill ran before the editor rendered (no textarea yet), so
      // the restore target is still pending — it must be the clicked offset.
      expect((t.component as any).pendingScrollOffset).toBe(7);
    });

    it('prefills the draft with the current content', async () => {
      t.createFixture(node({ content: 'Original' }));
      await t.startEditing(node({ content: 'Original' }));
      expect(t.component.contentDraft()).toBe('Original');
    });

    it('cancel clears the draft and closes the editor', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      t.component.onDraftText('Changed');
      expect(t.component.isDraftEmpty()).toBe(false);
      t.confirmResolves(true);

      await t.component.cancelEdit();
      t.fixture.detectChanges();

      expect(t.component.isEditing()).toBe(false);
      expect(t.component.contentDraft()).toBe('');
      expect(t.fixture.nativeElement.querySelector('.inline-content-editor')).toBeNull();
    });

    it('asks for confirmation when cancelling a dirty editor', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      t.component.onDraftText('Changed');
      t.confirmResolves(false);

      await t.component.cancelEdit();
      t.fixture.detectChanges();

      expect(t.confirm.ask).toHaveBeenCalled();
      expect(t.component.isEditing()).toBe(true);
    });

    it('manual typing goes through onDraftText and syncs the edit session', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      t.component.onDraftText('Typed text');
      const session = TestBed.inject(NodeEditSession);
      expect(t.component.contentDraft()).toBe('Typed text');
      expect(session.isDirty()).toBe(true);
    });

    it('setDraftFromSearch updates the live draft and the edit session', async () => {
      t.createFixture(node({ content: 'Hello world' }));
      await t.startEditing(node({ content: 'Hello world' }));

      t.component.setDraftFromSearch('Hello evening');

      const session = TestBed.inject(NodeEditSession);
      expect(t.component.isEditing()).toBe(true);
      expect(t.component.contentDraft()).toBe('Hello evening');
      expect(session.state()?.draftText).toBe('Hello evening');
      // The textarea shows exactly what the next search will match against.
      // (ngModel pushes the new value to the DOM in a microtask.)
      t.fixture.detectChanges();
      await t.fixture.whenStable();
      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      expect(ta.value).toBe('Hello evening');
    });

    it('setDraftFromSearch is a no-op while the editor is closed', async () => {
      t.createFixture(node({ content: 'Hello' }));
      t.component.setDraftFromSearch('Changed');
      expect(t.component.isEditing()).toBe(false);
      expect(t.component.contentDraft()).toBe('');
      const session = TestBed.inject(NodeEditSession);
      expect(session.state()).toBeNull();
    });

    it('Ctrl+Enter saves a version from the editor', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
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
      t.component.onDraftText('Edited via shortcut');

      const textarea = t.fixture.nativeElement.querySelector(
        '.editor-textarea',
      ) as HTMLTextAreaElement;
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      );
      await t.fixture.whenStable();
      t.fixture.detectChanges();

      expect(
        t.chatService.nodes().some((n) => n.role === 'user' && n.content === 'Edited via shortcut'),
      ).toBe(true);
    });

    it('Escape cancels the editor', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      const textarea = t.fixture.nativeElement.querySelector(
        '.editor-textarea',
      ) as HTMLTextAreaElement;
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await t.fixture.whenStable();
      t.fixture.detectChanges();
      expect(t.component.isEditing()).toBe(false);
    });

    it('Ctrl+S saves the node and closes the editor', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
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
      t.component.onDraftText('Edited via Ctrl+S');

      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }),
      );
      await t.fixture.whenStable();
      t.fixture.detectChanges();

      expect(
        t.chatService.nodes().some((n) => n.role === 'user' && n.content === 'Edited via Ctrl+S'),
      ).toBe(true);
      expect(t.component.isEditing()).toBe(false);
    });

    it('Ctrl+S is ignored while the editor is closed', async () => {
      t.createFixture(node({ content: 'Hello' }));
      const save = vi.spyOn(t.component, 'saveAsVersion').mockResolvedValue(undefined);

      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }),
      );
      await t.fixture.whenStable();

      expect(save).not.toHaveBeenCalled();
    });
  });

  describe('editing: scroll continuity (ro → editor)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** Fake DOMRect standing in for jsdom's all-zero layout metrics. */
    function fakeRect(top: number, bottom: number): DOMRect {
      return {
        top,
        bottom,
        left: 0,
        right: 100,
        width: 100,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
    }

    it('captures the source offset of the first visible sentence in the ro view', async () => {
      const q1 = node({
        id: 'q1',
        role: 'user',
        content: 'First sentence one.\n\nSecond sentence two.\n\nThird sentence three.',
      });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      // jsdom has no layout: report the whole viewport as the visible band and
      // fake per-paragraph rects so only the SECOND paragraph is visible (the
      // first sits above the band, the third below it). jsdom's Range has no
      // getBoundingClientRect, so a fake range supplies the metrics.
      vi.spyOn(t.component as any, 'scrollParentOf').mockReturnValue(null);
      vi.spyOn(document, 'createRange').mockImplementation(() => {
        let startNode: Node | null = null;
        return {
          selectNodeContents(n: Node) {
            startNode = n;
          },
          get startContainer(): Node | null {
            return startNode;
          },
          getBoundingClientRect(): DOMRect {
            const text = (startNode?.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (text.startsWith('First sentence one.')) return fakeRect(-500, -480); // above
            if (text.startsWith('Second sentence two.')) return fakeRect(400, 430); // visible
            return fakeRect(900, 930); // below
          },
        } as unknown as Range;
      });

      const offset = (t.component as any).captureRoScrollOffset();
      // "Second sentence two." starts at index 21 in the markdown source.
      expect(offset).toBe(21);
    });

    it('applies the captured offset to the textarea when the editor opens', async () => {
      const q1 = node({ id: 'q1', content: 'Hello world' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);

      vi.spyOn(t.component as any, 'captureRoScrollOffset').mockReturnValue(6);
      const apply = vi
        .spyOn(t.component as any, 'scrollTextareaToSourceOffset')
        .mockImplementation(() => {});

      await t.startEditing(q1);
      // The synchronous rAF polyfill runs before the editor is rendered, so the
      // first resize found no textarea yet — re-run it now that it exists.
      t.fixture.detectChanges();
      t.component.resizeTextarea();

      expect(apply).toHaveBeenCalledWith(expect.anything(), 6);
      expect((t.component as any).pendingScrollOffset).toBeNull();
    });

    it('positions the caret + scroll at the captured offset after focus (not at the end)', async () => {
      const q1 = node({ id: 'q1', content: 'Hello world' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);

      vi.spyOn(t.component as any, 'captureRoScrollOffset').mockReturnValue(6);
      // jsdom has no layout — stub the mirror measurement so the restored
      // scrollTop is deterministic.
      vi.spyOn(t.component as any, 'scrollTopForOffset').mockReturnValue(42);

      await t.component.startEdit();
      t.fixture.detectChanges();
      // ngModel pushes the value to the DOM in a microtask — wait for it.
      await t.fixture.whenStable();
      // The rAF scheduled during startEdit is async (jsdom), so run the
      // focus/scroll/caret sequence directly now that the textarea exists.
      (t.component as any).applyEditorScrollAndCaret(6);

      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      expect(ta).not.toBeNull();
      // Without the explicit caret, focus() would put it at the END (position
      // 11 for 'Hello world') and auto-scroll to the bottom — the reported bug.
      expect(ta.value).toBe('Hello world');
      expect(ta.selectionStart).toBe(6);
      expect(ta.scrollTop).toBe(42);
      expect((t.component as any).pendingScrollOffset).toBeNull();
    });

    it('scrolls the outer container so the textarea top is on screen', async () => {
      const q1 = node({ id: 'q1', content: 'Hello world' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.component.startEdit();
      t.fixture.detectChanges();
      await t.fixture.whenStable();

      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      expect(ta).not.toBeNull();

      // Realistic scenario: after focus() the container is scrolled PAST the
      // textarea, so its top (viewport y = -50) sits ABOVE the visible band
      // [100..400] — the top must be pulled back down into view, which means
      // scrolling the container UP by `tRect.top - topTarget`.
      const fakeScroller = document.createElement('div');
      document.body.appendChild(fakeScroller);
      let capturedScrollTop = 1000; // container currently scrolled far down
      Object.defineProperty(fakeScroller, 'scrollTop', {
        get: () => capturedScrollTop,
        set: (v: number) => {
          capturedScrollTop = v;
        },
        configurable: true,
      });
      vi.spyOn(t.component as any, 'scrollParentOf').mockReturnValue(fakeScroller);
      vi.spyOn(fakeScroller, 'getBoundingClientRect').mockReturnValue(fakeRect(100, 400));
      vi.spyOn(ta, 'getBoundingClientRect').mockReturnValue(fakeRect(-50, 200));

      (t.component as any).ensureEditorTopVisible();

      // topTarget = 100 + 8 = 108; delta = tRect.top - topTarget = -50 - 108 = -158.
      expect(capturedScrollTop).toBe(1000 - 158);
      document.body.removeChild(fakeScroller);
    });

    it('scrolls the outer container down when the textarea sits below the fold', async () => {
      const q1 = node({ id: 'q1', content: 'Hello world' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.component.startEdit();
      t.fixture.detectChanges();
      await t.fixture.whenStable();

      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      const fakeScroller = document.createElement('div');
      document.body.appendChild(fakeScroller);
      let capturedScrollTop = 20;
      Object.defineProperty(fakeScroller, 'scrollTop', {
        get: () => capturedScrollTop,
        set: (v: number) => {
          capturedScrollTop = v;
        },
        configurable: true,
      });
      vi.spyOn(t.component as any, 'scrollParentOf').mockReturnValue(fakeScroller);
      vi.spyOn(fakeScroller, 'getBoundingClientRect').mockReturnValue(fakeRect(100, 400));
      // Textarea entirely BELOW the visible band [100..400].
      vi.spyOn(ta, 'getBoundingClientRect').mockReturnValue(fakeRect(500, 760));

      (t.component as any).ensureEditorTopVisible();

      // delta = tRect.top - topTarget = 500 - 108 = 392.
      expect(capturedScrollTop).toBe(20 + 392);
      document.body.removeChild(fakeScroller);
    });

    it('does not scroll the outer container when the textarea top is already visible', async () => {
      const q1 = node({ id: 'q1', content: 'Hello world' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.component.startEdit();
      t.fixture.detectChanges();
      await t.fixture.whenStable();

      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      const fakeScroller = document.createElement('div');
      document.body.appendChild(fakeScroller);
      let capturedScrollTop = 0;
      Object.defineProperty(fakeScroller, 'scrollTop', {
        get: () => capturedScrollTop,
        set: (v: number) => {
          capturedScrollTop = v;
        },
        configurable: true,
      });
      vi.spyOn(t.component as any, 'scrollParentOf').mockReturnValue(fakeScroller);
      vi.spyOn(fakeScroller, 'getBoundingClientRect').mockReturnValue(fakeRect(100, 400));
      // Textarea already within the visible band — no scroll expected.
      vi.spyOn(ta, 'getBoundingClientRect').mockReturnValue(fakeRect(150, 380));

      (t.component as any).ensureEditorTopVisible();

      expect(capturedScrollTop).toBe(0);
      document.body.removeChild(fakeScroller);
    });
  });

  describe('editing: save as version', () => {
    it('saves an edited user question as a new version and activates it', async () => {
      const q1 = node({ id: 'q1', content: 'Original question' });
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
      t.component.onDraftText('Rewritten question');

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      expect(t.component.isEditing()).toBe(false);
      const saved = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Rewritten question');
      expect(saved).not.toBeUndefined();
      expect(saved!.id).not.toBe('q1');
      expect(t.emitted).toContain(saved!.id);
    });

    it('saves an edited assistant answer as a new version', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Old answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);
      await t.startEditing(a1);
      t.component.onDraftText('New answer');

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      const saved = t.chatService
        .nodes()
        .find((n) => n.role === 'assistant' && n.content === 'New answer');
      expect(saved).not.toBeUndefined();
      expect(saved!.id).not.toBe('a1');
      expect(t.emitted).toContain(saved!.id);
    });

    it('closes the editor without a new node when nothing changed', async () => {
      const q1 = node({ id: 'q1', content: 'Same' });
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

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      expect(t.component.isEditing()).toBe(false);
      expect(t.chatService.nodes().filter((n) => n.role === 'user' && n.content?.trim()).length).toBe(
        1,
      );
    });

    it('the OK button is disabled while the editor draft is empty', async () => {
      const q1 = node({ id: 'q1', content: 'Hello' });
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
      t.component.onDraftText('');
      t.fixture.detectChanges();
      t.expectButtonDisabled(t.findButton('OK'));
    });

    it('OK persists the model selected in the editor onto the saved question', async () => {
      const q1 = node({ id: 'q1', content: 'Original question' });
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
      t.component.onDraftText('Rewritten question');
      // The user switches the editor model before saving the version.
      t.component.branchModelId.set('beta/model');

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      const saved = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Rewritten question');
      expect(saved).not.toBeUndefined();
      expect(saved!.id).not.toBe('q1');
      // The new version carries the editor-selected model + provider.
      expect(saved!.modelId).toBe('beta/model');
      expect(saved!.providerId).toBe('prov-1');
      expect(t.emitted).toContain(saved!.id);
    });

    it('OK keeps the node model when the editor model is unchanged', async () => {
      const q1 = node({
        id: 'q1', content: 'Original', modelId: 'alpha/model', providerId: 'prov-1',
      });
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
      t.component.onDraftText('Rewritten');
      // branchModelId is seeded to the node's own model — the version keeps it
      // without an extra patch.
      expect(t.component.branchModelId()).toBe('alpha/model');

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      const saved = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.content === 'Rewritten');
      expect(saved?.modelId).toBe('alpha/model');
    });
    it('OK saves a changed model even when the text is unchanged', async () => {
      const q1 = node({ id: 'q1', content: 'Original question' });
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
      // Only the model is switched — the direction text stays as it was.
      t.component.branchModelId.set('beta/model');

      await t.component.saveAsVersion();
      t.fixture.detectChanges();

      expect(t.component.isEditing()).toBe(false);
      // A new version was written (the model change alone is a change) and it
      // carries the selected model + provider.
      const saved = t.chatService
        .nodes()
        .find((n) => n.role === 'user' && n.isCurrent && n.content === 'Original question');
      expect(saved).not.toBeUndefined();
      expect(saved!.id).not.toBe('q1');
      expect(saved!.modelId).toBe('beta/model');
      expect(saved!.providerId).toBe('prov-1');
      expect(t.emitted).toContain(saved!.id);
    });
  });

  describe('editing: save keeps the reading position', () => {
    /** Fake DOMRect standing in for jsdom's all-zero layout metrics. */
    function fakeRect(top: number, bottom: number): DOMRect {
      return {
        top,
        bottom,
        left: 0,
        right: 100,
        width: 100,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
    }

    it('captures the editor\'s first visible line as a rendered fragment', async () => {
      const q1 = node({
        id: 'q1',
        role: 'user',
        content: 'First sentence one.\n\nSecond sentence two.',
      });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Answer',
      });
      await t.openChat([q1, a1]);
      t.createFixture(q1);
      await t.component.startEdit();
      t.fixture.detectChanges();
      await t.fixture.whenStable();

      const ta = t.fixture.nativeElement.querySelector('.editor-textarea') as HTMLTextAreaElement;
      const tree = document.createElement('div');
      document.body.appendChild(tree);
      vi.spyOn(t.component as any, 'scrollParentOf').mockReturnValue(tree);
      vi.spyOn(ta, 'getBoundingClientRect').mockReturnValue(fakeRect(100, 400));
      vi.spyOn(tree, 'getBoundingClientRect').mockReturnValue(fakeRect(0, 500));
      // The editor is scrolled to the second paragraph; the mirror measurement
      // reports the source offset of that line.
      vi.spyOn(t.component as any, 'offsetForContentTop').mockReturnValue(21);

      (t.component as any).captureSaveAnchor();

      // The anchor names the text that must stay put and the tree it lives in
      // (the card may be replaced by a new version before the restore runs).
      expect((t.component as any).pendingSaveAnchor).toMatchObject({
        fragment: 'Second sentence two.',
        tree,
      });

      (t.component as any).restoreSaveAnchor();
      expect((t.component as any).pendingSaveAnchor).toBeNull();
      document.body.removeChild(tree);
      vi.restoreAllMocks();
    });

    it('captures before saving and restores after the version was stored', async () => {
      const q1 = node({ id: 'q1', content: 'Original question' });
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
      t.component.onDraftText('Rewritten question');

      const capture = vi.spyOn(t.component as any, 'captureSaveAnchor').mockImplementation(() => {});
      const restore = vi.spyOn(t.component as any, 'restoreSaveAnchor').mockImplementation(() => {});

      await t.component.saveAsVersion();

      expect(capture).toHaveBeenCalled();
      expect(restore).toHaveBeenCalled();
      expect(capture.mock.invocationCallOrder[0]).toBeLessThan(
        restore.mock.invocationCallOrder[0],
      );
    });

    it('restores the position when saving changed nothing (editor just closes)', async () => {
      const q1 = node({ id: 'q1', content: 'Unchanged question' });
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

      const restore = vi.spyOn(t.component as any, 'restoreSaveAnchor').mockImplementation(() => {});
      await t.component.saveAsVersion();

      // No version was written, but the textarea → read-only switch still
      // changes the node's height, so the view must be put back as well.
      expect(restore).toHaveBeenCalled();
      expect(t.component.isEditing()).toBe(false);
    });
  });

  describe('editor model listbox', () => {
    /** Labels + option texts of the rendered (grouped) model select. */
    function renderedGroups(): { label: string; options: string[] }[] {
      const groups = Array.from(
        t.fixture.nativeElement.querySelectorAll('.model-select optgroup') as NodeListOf<HTMLOptGroupElement>,
      );
      return groups.map(g => ({
        label: g.getAttribute('label') ?? '',
        options: Array.from(g.querySelectorAll('option')).map(o => o.textContent?.trim() ?? ''),
      }));
    }

    it('lists the current model first, then the recently used ones, then the rest', async () => {
      const q1 = node({ id: 'q1', content: 'Direction', modelId: 'alpha/model' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer',
      });
      await t.openChat([q1, a1]);
      // Beta was used last (e.g. for the previous chapter).
      TestBed.inject(ModelRecencyService).remember('beta/model');

      t.createFixture(q1);
      await t.startEditing(q1);

      expect(renderedGroups()).toEqual([
        { label: 'Current model', options: ['Alpha'] },
        { label: 'Recently used', options: ['Beta'] },
      ]);
    });

    it('never repeats a model across the groups', async () => {
      // The direction's own model was used last too — it must not show up a
      // second time under "Recently used".
      const q1 = node({ id: 'q1', content: 'Direction', modelId: 'beta/model' });
      await t.openChat([q1]);
      const recency = TestBed.inject(ModelRecencyService);
      recency.remember('beta/model');
      recency.remember('alpha/model');

      t.createFixture(q1);
      await t.startEditing(q1);

      expect(renderedGroups()).toEqual([
        { label: 'Current model', options: ['Beta'] },
        { label: 'Recently used', options: ['Alpha'] },
      ]);
    });

    it('skips recently used models that are no longer enabled', async () => {
      const q1 = node({ id: 'q1', content: 'Direction', modelId: 'alpha/model' });
      await t.openChat([q1]);
      TestBed.inject(ModelRecencyService).remember('gone/model');

      t.createFixture(q1);
      await t.startEditing(q1);

      // Only the current model (no recently-used group, no vanished model).
      expect(renderedGroups()).toEqual([
        { label: 'Current model', options: ['Alpha'] },
        { label: 'All models', options: ['Beta'] },
      ]);
    });

    it('picking a model updates the editor draft model', async () => {
      const q1 = node({ id: 'q1', content: 'Direction', modelId: 'alpha/model' });
      await t.openChat([q1]);
      t.createFixture(q1);
      await t.startEditing(q1);

      const select = t.fixture.nativeElement.querySelector('.model-select') as HTMLSelectElement;
      select.value = 'beta/model';
      select.dispatchEvent(new Event('change'));
      t.fixture.detectChanges();

      expect(t.component.branchModelId()).toBe('beta/model');
    });
  });

  describe('editor preview', () => {
    it('toggles the preview panel and rerenders the markdown', async () => {
      t.createFixture(node({ content: '# Heading' }));
      await t.startEditing(node({ content: '# Heading' }));

      const previewBtn = t.findButton('Show Preview');
      expect(previewBtn).not.toBeNull();
      previewBtn!.click();
      t.fixture.detectChanges();

      expect(t.component.showPreview()).toBe(true);
      expect(t.fixture.nativeElement.querySelector('.editor-preview')).not.toBeNull();
      expect(t.fixture.nativeElement.querySelector('.editor-preview')).not.toBeNull();

      const hideBtn = t.findButton('Hide Preview');
      expect(hideBtn).not.toBeNull();
    });

    it('renders the markdown preview via MarkdownService', async () => {
      t.createFixture(node({ content: '**bold**' }));
      await t.startEditing(node({ content: '**bold**' }));
      t.component.showPreview.set(true);
      t.fixture.detectChanges();

      const preview = t.fixture.nativeElement.querySelector('.editor-preview') as HTMLElement;
      expect(preview.textContent).toContain('bold');
    });
  });
});
