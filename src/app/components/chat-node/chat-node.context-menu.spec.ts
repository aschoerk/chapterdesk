import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
} from '../../../../test-helpers/chat-node-harness';
import { PacedReadService } from '../../core/llm/paced-read.service';
import { MarkNoteDialogService } from '../../core/dialogs/mark-note-dialog.service';
import { ReadingMarksService } from '../../core/chat/reading-marks.service';
import { ChatElaborateService } from '../../core/dialogs/chat-elaborate.service';
import { PostprocessService } from '../../core/dialogs/postprocess.service';

describe('ChatNodeComponent — right-click context menu', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('right-click context menu', () => {
    /** A minimal right-click event with viewport coordinates + a target. */
    function ctxEvent(el: HTMLElement | null = null, x = 120, y = 90) {
      return {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        clientX: x,
        clientY: y,
        target: el ?? t.fixture.nativeElement.querySelector('.node'),
      } as unknown as MouseEvent;
    }

    it('opens the menu at the pointer and suppresses the native menu', () => {
      t.createFixture(node({ role: 'assistant', content: 'Chapter' }));
      const ev = ctxEvent();
      t.component.openNodeMenu(ev);

      expect(ev.preventDefault).toHaveBeenCalled();
      expect(t.component.ctxMenu()).toEqual({ x: 120, y: 90 });
      t.fixture.detectChanges();
      expect(t.fixture.nativeElement.querySelector('.context-menu')).not.toBeNull();
    });

    it('keeps the native menu for editor internals and links/images', () => {
      t.createFixture(node({ role: 'assistant', content: 'Chapter' }));
      const targets: HTMLElement[] = [];
      for (const sel of ['textarea', 'input', 'select', 'a', 'img']) {
        targets.push(document.createElement(sel));
      }
      const link = document.createElement('a');
      link.className = 'file-link';
      targets.push(link);

      for (const el of targets) {
        const ev = { preventDefault: vi.fn(), clientX: 10, clientY: 10, target: el } as unknown as MouseEvent;
        t.component.openNodeMenu(ev);
        expect(ev.preventDefault).not.toHaveBeenCalled();
        expect(t.component.ctxMenu()).toBeNull();
      }
    });

    it('lists the common + destructive actions for a structure node', () => {
      t.createFixture(node({ role: 'structural', content: '' }));
      const items = t.component.ctxMenuItems();
      expect(items.filter((i) => !i.divider).map((i) => i.label)).toEqual([
        'Copy',
        'Edit',
        'Remove section',
        'Delete section & following',
      ]);
      expect(items.filter((i) => i.divider).length).toBe(1);
    });

    it('lists the assistant actions (heading, regenerate, illustrate) grouped with separators', async () => {
      const q1 = node({ id: 'q1', content: 'Question' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        modelId: 'alpha/model', providerId: 'prov-1',
      });
      await t.openChat([q1, a1]);
      t.createFixture(a1);

      const items = t.component.ctxMenuItems();
      expect(items.filter((i) => !i.divider).map((i) => i.label)).toEqual([
        'Copy',
        'Edit',
        'Rewrite selection…',
        'Add heading',
        'Regenerate',
        'Rewrite in place',
        'Illustrate',
        'Create image of selection…',
        'Continue',
        'Multiple Characters',
        'Elaborate',
        'Insert chapter before…',
        'Post-process…',
        'Set next read position here',
        'Mark this position (notice)',
        'Add notice to the marked text',
        'Remove section',
        'Delete section & following',
      ]);
      expect(items.filter((i) => i.divider).length).toBe(3);
      // The regenerate action is enabled (nothing is generating).
      expect(items.find((i) => i.label === 'Regenerate')?.disabled).toBe(false);
    });

    it('opens the elaborate dialog anchored at the right-clicked assistant chapter', () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
      });
      t.createFixture(a1);
      const elaborate = TestBed.inject(ChatElaborateService);
      const openSpy = vi.spyOn(elaborate, 'openElaborateDialog').mockImplementation(() => undefined);

      const item = t.component.ctxMenuItems().find((i) => i.label === 'Elaborate')!;
      expect(item).toBeTruthy();
      t.component.runCtxAction(item);

      expect(openSpy).toHaveBeenCalledWith(a1);
      vi.restoreAllMocks();
    });

    it('opens the post-processing dialog for the right-clicked assistant chapter', () => {
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
      });
      t.createFixture(a1);
      const postprocess = TestBed.inject(PostprocessService);
      const openSpy = vi.spyOn(postprocess, 'openForNode').mockResolvedValue(undefined);

      const item = t.component.ctxMenuItems().find((i) => i.label === 'Post-process…')!;
      expect(item).toBeTruthy();
      t.component.runCtxAction(item);

      expect(openSpy).toHaveBeenCalledWith(a1);
      vi.restoreAllMocks();
    });

    it('disables the chapter authoring actions on an empty assistant chapter', () => {
      t.createFixture(node({ id: 'a1', role: 'assistant', content: '' }));
      const items = t.component.ctxMenuItems();
      for (const label of ['Continue', 'Multiple Characters', 'Elaborate', 'Post-process…']) {
        expect(items.find((i) => i.label === label)?.disabled, label).toBe(true);
      }
    });

    it('gives an unsent question the Continue and Multiple Characters items and no Prepend', async () => {
      const q1 = node({ id: 'q1', content: '' });
      await t.openChat([q1]);
      t.createFixture(q1);

      const labels = t.component.ctxMenuItems().filter((i) => !i.divider).map((i) => i.label);
      expect(labels).toContain('Continue');
      expect(labels).toContain('Multiple Characters');
      expect(labels).not.toContain('Prepend director');
    });

    it('runs an item action and closes the menu', () => {
      t.createFixture(node({ role: 'assistant', content: 'Copy me' }));
      t.component.openNodeMenu(ctxEvent());
      t.fixture.detectChanges();
      expect(t.component.ctxMenu()).not.toBeNull();

      const copyItem = t.component.ctxMenuItems().find((i) => i.label === 'Copy')!;
      const copySpy = vi
        .spyOn(t.component, 'copyContent')
        .mockResolvedValue(undefined);
      t.component.runCtxAction(copyItem);
      t.fixture.detectChanges();

      expect(copySpy).toHaveBeenCalled();
      expect(t.component.ctxMenu()).toBeNull();
    });

    it('sets the next read position at the right-clicked character', () => {
      const a1 = node({ id: 'a1', role: 'assistant', content: 'Chapter text here' });
      t.createFixture(a1);
      // jsdom has no layout — stub the caret mapping to a known offset.
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(8);

      t.component.openNodeMenu(ctxEvent());
      t.fixture.detectChanges();
      const item = t.component.ctxMenuItems().find((i) => i.label === 'Set next read position here')!;
      expect(item).toBeTruthy();

      t.component.runCtxAction(item);
      t.fixture.detectChanges();

      const paced = TestBed.inject(PacedReadService) as PacedReadService;
      expect(paced.pendingStart()).toEqual({ nodeId: 'a1', offset: 8 });
      // The chapter header shows the pending marker.
      expect(t.component.readPositionPending()).toBe(true);
      // The menu offers to clear it again.
      expect(t.component.ctxMenuItems().map((i) => i.label)).toContain('Clear next read position');

      // Clearing removes it.
      t.component.clearNextReadPosition();
      expect(paced.pendingStart()).toBeNull();
      expect(t.component.readPositionPending()).toBe(false);
      paced.clearNextReadPosition();
    });

    it('asks for the notice in the MODAL and stores it with the mark', async () => {
      const a1 = node({ id: 'a1', role: 'assistant', content: 'Chapter text here' });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1]);
      t.createFixture(a1);
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(8);

      // The right-click captures the character under the cursor.
      t.component.openNodeMenu(ctxEvent());
      const dialog = TestBed.inject(MarkNoteDialogService) as MarkNoteDialogService;
      const creating = t.component.markPosition();
      await t.fixture.whenStable();

      // The modal is open; the mark does not exist until it is saved.
      expect(dialog.current()).toMatchObject({ isPosition: true, note: '' });
      expect(t.component.nodeMarks()).toHaveLength(0);

      dialog.submit('check this later');
      await creating;
      t.fixture.detectChanges();

      expect(t.component.nodeMarks()).toHaveLength(1);
      expect(t.component.nodeMarks()[0]).toMatchObject({
        nodeId: 'a1', start: 8, end: 8, note: 'check this later'
      });

      // Cancelling the modal for a NEW mark creates nothing.
      const cancelled = t.component.markPosition();
      await t.fixture.whenStable();
      dialog.cancel();
      await cancelled;
      expect(t.component.nodeMarks()).toHaveLength(1);

      // Editing an existing notice goes through the same modal.
      const edit = t.component.editMarkNote(t.component.nodeMarks()[0]);
      await t.fixture.whenStable();
      expect(dialog.current()?.note).toBe('check this later');
      dialog.submit('changed');
      await edit;
      expect(t.component.nodeMarks()[0].note).toBe('changed');

      await t.component.deleteMark(t.component.nodeMarks()[0]);
      await t.fixture.whenStable();
      expect(t.component.nodeMarks()).toHaveLength(0);
    });

    it('marks a finished section while its card runs a stream (busy) — the mark stays enabled', async () => {
      // "Continue" from a chapter (and every composer send) keeps the card that
      // STARTED the send busy until the new answer has finished streaming, so
      // the marks must not be gated on the busy state.
      const a1 = node({ id: 'a1', role: 'assistant', content: 'Chapter text here' });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1]);
      t.createFixture(a1);
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(8);

      const actions = (t.component as any).actions;
      actions.loading.set(true);
      actions.pending.set('continue');
      t.chatService.startGeneration('a2'); // the answer being streamed
      t.chatService.setPresentedNode('a2');

      t.component.openNodeMenu(ctxEvent());
      const item = t.component.ctxMenuItems().find((i) => i.label === 'Mark this position (notice)')!;
      expect(item.disabled ?? false).toBe(false);

      const dialog = TestBed.inject(MarkNoteDialogService) as MarkNoteDialogService;
      const creating = t.component.markPosition();
      await t.fixture.whenStable();
      dialog.submit('note taken mid-stream');
      await creating;
      t.fixture.detectChanges();

      expect(t.component.nodeMarks()).toHaveLength(1);
      expect(t.component.nodeMarks()[0]).toMatchObject({ nodeId: 'a1', start: 8, note: 'note taken mid-stream' });

      actions.end();
      t.chatService.stopGeneration();
      t.chatService.setPresentedNode(null);
    });

    it('does not auto-follow while a notice is being typed, and resumes after it closes', async () => {
      const cn = node({ id: 'a1', role: 'assistant', content: 'Streaming chapter' });
      await t.openChat([cn]);
      t.chatService.setPresentedNode(cn.id);
      t.createFixture(cn);
      await t.fixture.whenStable();
      await new Promise(r => setTimeout(r, 0));

      const follow = vi.spyOn(t.component as any, 'followLive');
      const dialog = TestBed.inject(MarkNoteDialogService) as MarkNoteDialogService;
      void dialog.open({ isPosition: true, note: '' });
      await t.fixture.whenStable();

      // A chunk arrives while the modal is open — the view must stay put.
      t.component.renderedHtml.set('<p>more text</p>');
      t.fixture.detectChanges();
      await new Promise(r => setTimeout(r, 0));
      expect(follow).not.toHaveBeenCalled();

      // Closed again → the next chunk follows normally.
      dialog.cancel();
      t.component.renderedHtml.set('<p>even more text</p>');
      t.fixture.detectChanges();
      await new Promise(r => setTimeout(r, 0));
      expect(follow).toHaveBeenCalled();

      t.chatService.setPresentedNode(null);
    });

    it('shows … at the reveal position while the paced read is paused', async () => {
      const a1 = node({
        id: 'a1',
        role: 'assistant',
        content: 'First paragraph of the chapter.\n\nSecond paragraph follows.'
      });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1]);
      t.createFixture(a1);
      const paced = TestBed.inject(PacedReadService) as PacedReadService;

      // Nothing is cut off while no read runs.
      expect(t.component.pacedTruncated()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.paced-ellipsis')).toBeNull();

      void paced.start([{ key: 'a1', text: a1.content }]);
      // Simulate a reveal stopped mid-text, then paused.
      (paced as any).revealedText.set('First paragraph of the chapter.');
      paced.pause();
      t.fixture.detectChanges();

      expect(t.component.pacedTruncated()).toBe(true);
      const cursor = t.fixture.nativeElement.querySelector('.paced-ellipsis') as HTMLElement;
      expect(cursor).not.toBeNull();
      expect(cursor.textContent).toBe('…');
      // It sits INSIDE the last rendered paragraph, right after the text.
      expect(cursor.parentElement?.tagName.toLowerCase()).toBe('p');
      expect(cursor.parentElement?.textContent).toContain('First paragraph');

      // Once the reveal caught up with the text, no ellipsis is shown.
      (paced as any).revealedText.set(a1.content);
      t.fixture.detectChanges();
      expect(t.component.pacedTruncated()).toBe(false);
      expect(t.fixture.nativeElement.querySelector('.paced-ellipsis')).toBeNull();

      // Resuming also removes it (it marks a PAUSED cut only).
      (paced as any).revealedText.set('First paragraph of the chapter.');
      paced.resume();
      t.fixture.detectChanges();
      expect(t.fixture.nativeElement.querySelector('.paced-ellipsis')).toBeNull();

      paced.stop();
    });

    it('applies "set next read position" immediately while the read is paused', async () => {
      const a1 = node({ id: 'a1', role: 'assistant', content: 'Chapter one text' });
      const a2 = node({ id: 'a2', parentId: 'a1', role: 'assistant', content: 'Chapter two text' });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1, a2]);
      t.createFixture(a2);
      const paced = TestBed.inject(PacedReadService) as PacedReadService;

      // A read is running on chapter one; the user pauses it.
      void paced.start([
        { key: 'a1', text: 'Chapter one text' },
        { key: 'a2', text: 'Chapter two text' }
      ]);
      paced.pause();
      expect(paced.currentKey()).toBe('a1');
      expect(paced.paused()).toBe(true);

      // Right-clicking inside chapter two and choosing the command relocates
      // the (paused) session right away.
      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(8);
      t.component.openNodeMenu(ctxEvent());
      t.component.setNextReadPosition();

      expect(paced.active()).toBe(true);
      expect(paced.paused()).toBe(true);
      expect(paced.currentKey()).toBe('a2');
      expect(paced.revealedText()).toBe('Chapter ');
      // No pending position is left over — it was applied, not deferred.
      expect(paced.pendingStart()).toBeNull();
      paced.stop();
    });

    it('defers the position when no read is running', async () => {
      const a1 = node({ id: 'a1', role: 'assistant', content: 'Chapter one text' });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1]);
      t.createFixture(a1);
      const paced = TestBed.inject(PacedReadService) as PacedReadService;

      vi.spyOn(t.component as any, 'captureRoClickOffset').mockReturnValue(4);
      t.component.openNodeMenu(ctxEvent());
      t.component.setNextReadPosition();

      expect(paced.active()).toBe(false);
      expect(paced.pendingStart()).toEqual({ nodeId: 'a1', offset: 4 });
      paced.clearNextReadPosition();
    });

    it('reveals a mark by selecting its exact text, and reports a stale mark', async () => {
      const a1 = node({
        id: 'a1',
        role: 'assistant',
        content: 'The hero enters the old tower and climbs.'
      });
      await t.openChat([node({ id: 'q1', content: 'Q' }), a1]);
      t.createFixture(a1);
      const mark = await (t.component.readingMarks as ReadingMarksService).add({
        nodeId: 'a1', start: 18, end: 31, quote: 'the old tower'
      });

      // jsdom has no real Selection: install one that records the range.
      let selected = '';
      vi.spyOn(window, 'getSelection').mockReturnValue({
        removeAllRanges: vi.fn(),
        addRange: (r: Range) => { selected = r.toString(); }
      } as unknown as Selection);

      expect(t.component.revealMark(mark!)).toBe(true);
      expect(selected).toBe('the old tower');
      // A stale mark (text gone) is reported so the caller can fall back.
      expect(t.component.revealMark({ ...mark!, quote: 'a vanished sentence' })).toBe(false);
      vi.restoreAllMocks();
    });

    it('ignores disabled and divider items', () => {
      t.createFixture(node({ role: 'user', content: 'x' }));
      const copyItem = t.component.ctxMenuItems().find((i) => i.label === 'Copy')!;
      copyItem.disabled = true;
      const copySpy = vi
        .spyOn(t.component, 'copyContent')
        .mockResolvedValue(undefined);
      const dividerAction = vi.fn();

      t.component.runCtxAction(copyItem);
      t.component.runCtxAction({ label: '', action: dividerAction, divider: true });

      expect(copySpy).not.toHaveBeenCalled();
      expect(dividerAction).not.toHaveBeenCalled();
    });

    it('closes on Escape', () => {
      t.createFixture(node({ content: 'x' }));
      t.component.openNodeMenu(ctxEvent());
      t.fixture.detectChanges();
      expect(t.component.ctxMenu()).not.toBeNull();

      t.component.onCtxEscape();
      expect(t.component.ctxMenu()).toBeNull();
    });

    it('clamps the position into the viewport', () => {
      t.createFixture(node({ role: 'assistant', content: 'Chapter' }));
      t.component.openNodeMenu(ctxEvent(undefined, 10_000, 10_000));
      t.fixture.detectChanges();

      const left = t.component.ctxMenuLeftPx();
      const top = t.component.ctxMenuTopPx();
      expect(left).toBeLessThan(window.innerWidth);
      expect(top).toBeLessThan(window.innerHeight);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(top).toBeGreaterThanOrEqual(8);
    });
  });
});
