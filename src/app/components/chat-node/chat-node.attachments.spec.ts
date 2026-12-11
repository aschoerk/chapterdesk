import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  ChatNodeTestContext,
  setupChatNodeTest,
  node,
  attachment,
} from '../../../../test-helpers/chat-node-harness';
import { LightboxService } from '../../core/dialogs/lightbox.service';
import { decodeDataUrlToText } from '../../core/llm/llm-message';
import { ChatNode } from '../../models/chat';

describe('ChatNodeComponent — attachments', () => {
  let t: ChatNodeTestContext;

  beforeEach(async () => {
    t = await setupChatNodeTest();
  });
  describe('attachments', () => {
    it('renders read-only attachment chips with a file link', () => {
      const cn = node({
        content: 'With file',
        attachments: [attachment({ mimeType: 'text/plain' })],
      });
      t.createFixture(cn);
      expect(t.fixture.nativeElement.querySelector('.attachment-chips.read-only')).not.toBeNull();
      expect(t.fixture.nativeElement.querySelector('.file-link')).not.toBeNull();
    });

    it('renders an image thumbnail for image attachments', () => {
      const cn = node({
        content: 'With image',
        attachments: [
          attachment({
            id: 'img',
            name: 'pic.png',
            mimeType: 'image/png',
            dataUrl: 'data:image/png;base64,AAAA',
          }),
        ],
      });
      t.createFixture(cn);
      expect(t.fixture.nativeElement.querySelector('.thumb')).not.toBeNull();
    });

    it('opens the lightbox (not window.open) when an image is clicked', () => {
      const lightbox = TestBed.inject(LightboxService);
      lightbox.close();
      const a1 = attachment({
        id: 'img1',
        name: 'a.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,AAAA',
      });
      const a2 = attachment({
        id: 'img2',
        name: 'b.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,BBBB',
      });
      const cn = node({ content: 'x', attachments: [a1, a2] });
      t.createFixture(cn);

      const spy = vi.fn();
      (window as any).open = spy;
      t.component.openImage(a1.dataUrl);
      expect(spy).not.toHaveBeenCalled();
      expect(lightbox.current()).toEqual({ urls: [a1.dataUrl, a2.dataUrl], index: 0 });
    });

    it('adds attachments from the file input', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));

      const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
      const input = t.fixture.nativeElement.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      await t.component.onEditorFilesSelected({ target: input } as any);
      t.fixture.detectChanges();

      expect(t.component.editAttachments().length).toBe(1);
      expect(t.component.editAttachments()[0].name).toBe('hello.txt');
      expect(
        t.fixture.nativeElement.querySelector('.attachment-chips.editable .chip'),
      ).not.toBeNull();
    });

    it('removes an attachment via the chip × button', async () => {
      const a = attachment();
      t.createFixture(node({ content: 'Hello', attachments: [a] }));
      await t.startEditing(node({ content: 'Hello', attachments: [a] }));

      t.component.removeEditAttachment(a.id);
      t.fixture.detectChanges();

      expect(t.component.editAttachments()).toEqual([]);
    });

    it('opens the file picker when the attach button is clicked', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      const input = t.fixture.nativeElement.querySelector('input[type="file"]') as HTMLInputElement;
      input.click = vi.fn();
      const add = t.titleButton('Add attachment');
      expect(add).not.toBeNull();
      add!.click();
      expect(input.click).toHaveBeenCalled();
    });

    it('handles dropped files through onEditorDrop', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));

      const file = new File(['dropped'], 'drop.txt', { type: 'text/plain' });
      const dt = { files: [file] };
      const event = {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        dataTransfer: dt,
      } as unknown as DragEvent;
      await t.component.onEditorDrop(event);

      expect(t.component.editAttachments().length).toBe(1);
      expect(t.component.editAttachments()[0].name).toBe('drop.txt');
    });

    it('toggles the drag-over state for drag events', async () => {
      t.createFixture(node({ content: 'Hello' }));
      await t.startEditing(node({ content: 'Hello' }));
      const over = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as DragEvent;
      const leave = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as DragEvent;

      t.component.onEditorDragOver(over);
      expect(t.component.isEditorDragOver()).toBe(true);

      t.component.onEditorDragLeave(leave);
      expect(t.component.isEditorDragOver()).toBe(false);
    });

    it('classifies recorded prompt attachments (prompt-N.txt / refused-prompt-N.txt)', () => {
      const ok = attachment({
        id: 'ok',
        name: 'prompt-2.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent('A scene'),
      });
      const refused = attachment({
        id: 'ref',
        name: 'refused-prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Prompt used:\nA scene\n\nModel reply:\nNo',
        ),
      });
      const plain = attachment({ id: 'plain', name: 'notes.txt', mimeType: 'text/plain' });
      t.createFixture(node({ content: 'x', attachments: [ok, refused, plain] }));

      expect(t.component.isPromptAttachment(ok)).toBe(true);
      expect(t.component.isPromptAttachment(refused)).toBe(true);
      expect(t.component.isPromptAttachment(plain)).toBe(false);
      expect(t.component.isRefusedPromptAttachment(refused)).toBe(true);
      expect(t.component.isRefusedPromptAttachment(ok)).toBe(false);

      // promptAttachmentPrompt extracts only the prompt part of a refused record.
      expect(t.component.promptAttachmentPrompt(refused)).toBe('A scene');
    });

    it('shows the recorded prompt text inline instead of only a download link', () => {
      const ok = attachment({
        id: 'ok',
        name: 'prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Medium shot: a lantern-lit bazaar at night.',
        ),
      });
      t.createFixture(node({ content: 'x', attachments: [ok] }));

      // Prompt attachments are NOT plain download links any more.
      expect(t.fixture.nativeElement.querySelector('.file-link')).toBeNull();
      expect(t.fixture.nativeElement.querySelector('.prompt-toggle')).not.toBeNull();

      // Collapsed by default — no inline text yet.
      expect(t.fixture.nativeElement.querySelector('.prompt-text')).toBeNull();

      t.component.togglePrompt(ok);
      t.fixture.detectChanges();
      const text = t.fixture.nativeElement.querySelector('.prompt-text')?.textContent ?? '';
      expect(text).toContain('lantern-lit bazaar');

      // Toggling again collapses.
      t.component.togglePrompt(ok);
      t.fixture.detectChanges();
      expect(t.fixture.nativeElement.querySelector('.prompt-text')).toBeNull();
    });

    it('adapts a refused prompt and re-renders it in place', async () => {
      const refused = attachment({
        id: 'ref',
        name: 'refused-prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Prompt used:\nA dungeon scene\n\nModel reply:\nI cannot generate that image.',
        ),
      });
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Chapter',
        attachments: [refused],
      });
      await t.openChat([q1, a1]);

      t.runner.run.mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,QQ==' }] },
        storyboard: {
          status: 'ok',
          value: [{
            scene: 1,
            prompt: 'Illustrate this beat\n\nAssistant:\nA brighter dungeon scene, lit by torchlight',
            images: [{ url: 'data:image/png;base64,QQ==' }],
            refused: false,
            content: ''
          }]
        }
      });

      t.createFixture(a1, 'a1');
      t.component.startPromptEdit(refused);
      t.fixture.detectChanges();

      // Editor opens pre-filled with the prompt portion only (no "Model reply").
      expect(t.component.editingPromptId()).toBe('ref');
      expect(t.component.promptEditDraft()).toBe('A dungeon scene');
      expect(t.fixture.nativeElement.querySelector('.prompt-editor')).not.toBeNull();

      // Re-render via the orchestration `image-generation` use case: single
      // picture, count 1, no planning — the adapted prompt IS the scene.
      t.component.promptEditDraft.set('A brighter dungeon scene, lit by torchlight');
      await t.component.rerenderPrompt(refused);
      t.fixture.detectChanges();

      expect(t.runner.run).toHaveBeenCalledTimes(1);
      const build = t.runner.run.mock.calls[0][0] as {
        usecase?: string;
        vars?: { promptText?: string; count?: number };
      };
      expect(build.usecase).toBe('image-generation');
      expect(build.vars?.count).toBe(1);
      expect(build.vars?.promptText).toContain('brighter dungeon scene, lit by torchlight');

      // editAssistant versions the chapter — read the current assistant child.
      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      // The refused record is replaced by an image + its prompt file.
      expect(chapter.attachments?.some(a => a.name === 'refused-prompt-1.txt')).toBe(false);
      expect(chapter.attachments?.some(a => a.name === 'illustration-1.png')).toBe(true);
      const promptFile = chapter.attachments!.find(a => a.name === 'prompt-1.txt');
      expect(promptFile).toBeTruthy();
      // The adapted prompt is what got recorded next to the new image.
      expect(decodeDataUrlToText(promptFile!.dataUrl!)).toContain('brighter dungeon scene');
      expect(t.emitted).toContain(chapter.id);
    });

    it('attaches re-rendered pictures when the service returns per-scene records (real shape)', async () => {
      const refused = attachment({
        id: 'ref',
        name: 'refused-prompt-2.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Prompt used:\nA dungeon scene\n\nModel reply:\nNo',
        ),
      });
      // Chapter already has a successful scene 1 + the refused scene 2.
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Chapter',
        attachments: [
          attachment({ id: 'img1', name: 'illustration-1.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }),
          attachment({ id: 'p1', name: 'prompt-1.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;charset=utf-8,scene-1' }),
          refused,
        ],
      });
      await t.openChat([q1, a1]);

      // Mirrors the orchestration `image-generation` slots shape (storyboard
      // populated).
      t.runner.run.mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,BBBB' }] },
        storyboard: {
          status: 'ok',
          value: [{
            scene: 1,
            prompt: 'adapted scene prompt',
            images: [{ url: 'data:image/png;base64,BBBB' }],
            refused: false
          }]
        }
      });

      t.createFixture(a1, 'a1');
      t.component.startPromptEdit(refused);
      t.component.promptEditDraft.set('A brighter dungeon scene');
      await t.component.rerenderPrompt(refused);
      t.fixture.detectChanges();

      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      const names = (chapter.attachments || []).map(a => a.name);
      // Keeps scene 1, replaces refused scene 2 with illustration-2 + prompt-2.
      expect(names.some(a => a === 'illustration-1.png')).toBe(true);
      expect(names.some(a => a === 'refused-prompt-2.txt')).toBe(false);
      expect(names.some(a => a === 'illustration-2.png')).toBe(true);
      expect(names.some(a => a === 'prompt-2.txt')).toBe(true);
    });

    it('alerts and saves an updated refused record when the re-render is refused again', async () => {
      const refused = attachment({
        id: 'ref',
        name: 'refused-prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Prompt used:\nA scene\n\nModel reply:\nNo',
        ),
      });
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1',
        chatId: 'chat-1',
        parentId: 'q1',
        role: 'assistant',
        content: 'Chapter',
        attachments: [refused],
      });
      await t.openChat([q1, a1]);

      // Model refuses again: no images, refused scene with a reply.
      t.runner.run.mockResolvedValueOnce({
        images: { status: 'refused', value: null },
        storyboard: {
          status: 'ok',
          value: [{
            scene: 1,
            // In the real flow scene.prompt is the anchor, which embeds the
            // user's adapted draft text.
            prompt: 'Illustrate... chapter to illustrate:\nA softer scene',
            images: [],
            refused: true,
            content: 'I cannot help with that.'
          }]
        }
      });

      t.createFixture(a1, 'a1');
      t.component.startPromptEdit(refused);
      t.component.promptEditDraft.set('A softer scene');
      await t.component.rerenderPrompt(refused);
      t.fixture.detectChanges();

      // No picture attached, but the refusal is surfaced — no silent success.
      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.some(a => a.name === 'illustration-1.png')).toBe(false);
      // The adapted prompt is preserved in the updated refused record.
      const kept = chapter.attachments!.find(a => a.name === 'refused-prompt-1.txt');
      expect(kept).toBeTruthy();
      expect(decodeDataUrlToText(kept!.dataUrl!)).toContain('A softer scene');
      expect(window.alert).not.toHaveBeenCalled();
      expect(t.toast.toasts().some(t => t.kind === 'error' && t.text.includes('I cannot help with that.'))).toBe(true);
      // Editor resets after the attempt.
      expect(t.component.editingPromptId()).toBeNull();
      expect(t.component.expandedPromptId()).toBeNull();
    });

    it('adapts & re-renders a SUCCESSFUL prompt by replacing its paired illustration', async () => {
      const prompt = attachment({
        id: 'p1',
        name: 'prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent('A castle scene'),
      });
      const img = attachment({
        id: 'img1',
        name: 'illustration-1.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,OLDDATA',
      });
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        attachments: [img, prompt],
      });
      await t.openChat([q1, a1]);

      t.runner.run.mockResolvedValueOnce({
        images: { status: 'ok', value: [{ url: 'data:image/png;base64,NEWDATA' }] },
        storyboard: {
          status: 'ok',
          value: [{
            scene: 1,
            prompt: 'Illustrate this beat\n\nAssistant:\nA brighter castle at dusk',
            images: [{ url: 'data:image/png;base64,NEWDATA' }],
            refused: false,
            content: ''
          }]
        }
      });

      t.createFixture(a1, 'a1');
      t.component.startPromptEdit(prompt);
      t.component.promptEditDraft.set('A brighter castle at dusk');
      await t.component.rerenderPrompt(prompt);
      t.fixture.detectChanges();

      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      // The OLD illustration is replaced, not duplicated.
      const images = (chapter.attachments || []).filter(a => a.name === 'illustration-1.png');
      expect(images).toHaveLength(1);
      expect(images[0].dataUrl).toBe('data:image/png;base64,NEWDATA');
      // The OLD prompt record is replaced with the adapted one.
      const prompts = (chapter.attachments || []).filter(a => a.name === 'prompt-1.txt');
      expect(prompts).toHaveLength(1);
      expect(decodeDataUrlToText(prompts[0].dataUrl!)).toContain('brighter castle at dusk');
    });

    it('deletes a prompt attachment after confirmation (image kept, editor closed)', async () => {
      const prompt = attachment({
        id: 'p1',
        name: 'prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent('A castle scene'),
      });
      const img = attachment({
        id: 'img1',
        name: 'illustration-1.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,KEEPME',
      });
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        attachments: [img, prompt],
      });
      await t.openChat([q1, a1]);

      t.createFixture(a1, 'a1');
      t.component.startPromptEdit(prompt); // keep the editor open — it must close on delete
      t.confirmResolves(true);
      await t.component.deletePromptAttachment(prompt);
      t.fixture.detectChanges();

      expect(t.confirm.ask).toHaveBeenCalled();
      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.some(a => a.id === 'p1')).toBe(false);
      expect(chapter.attachments?.some(a => a.id === 'img1')).toBe(true);
      // Editor state reset.
      expect(t.component.editingPromptId()).toBeNull();
      expect(t.component.expandedPromptId()).toBeNull();
    });

    it('keeps the prompt record when deletion is cancelled', async () => {
      const prompt = attachment({
        id: 'p1',
        name: 'refused-prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent(
          'Prompt used:\nA scene\n\nModel reply:\nNo',
        ),
      });
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const a1 = node({
        id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter',
        attachments: [prompt],
      });
      await t.openChat([q1, a1]);

      t.createFixture(a1, 'a1');
      t.confirmResolves(false);
      await t.component.deletePromptAttachment(prompt);
      t.fixture.detectChanges();

      const chapter = t.chatService.getChildren('q1')
        .find(c => c.role === 'assistant' && c.isCurrent)!;
      expect(chapter.attachments?.some(a => a.id === 'p1')).toBe(true);
    });

    it('pre-fills the editor from a SUCCESSFUL prompt for adapt & re-render', async () => {
      const prompt = attachment({
        id: 'p1',
        name: 'prompt-2.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent('A lantern-lit bazaar at night.'),
      });
      t.createFixture(node({ role: 'assistant', content: 'Chapter', attachments: [prompt] }));

      t.component.startPromptEdit(prompt);
      expect(t.component.editingPromptId()).toBe('p1');
      expect(t.component.promptEditDraft()).toBe('A lantern-lit bazaar at night.');
    });

    it('renders adapt & re-render AND delete for a non-refused prompt in the box', async () => {
      const prompt = attachment({
        id: 'p1',
        name: 'prompt-1.txt',
        mimeType: 'text/plain',
        dataUrl: 'data:text/plain;charset=utf-8,' + encodeURIComponent('A castle scene'),
      });
      t.createFixture(node({ role: 'assistant', content: 'Chapter', attachments: [prompt] }));
      t.component.togglePrompt(prompt);
      t.fixture.detectChanges();

      const text = (t.fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Adapt prompt & re-render');
      expect(text).toContain('Delete prompt');
    });

    // Attachment multi-selection + copy / cut / paste
    // ------------------------------------------------------------------

    /** The CURRENT (isCurrent) assistant chapter whose content includes `text`. */
    function currentChapter(text: string): ChatNode {
      const found = t.chatService
        .getChildren('q1')
        .filter(c => c.role === 'assistant' && c.isCurrent)
        .find(c => (c.content ?? '').includes(text));
      expect(found).toBeDefined();
      return found!;
    }

    function img(id: string, name = 'pic.png'): ReturnType<typeof attachment> {
      return attachment({
        id,
        name,
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${id.toUpperCase().repeat(4)}`,
      });
    }

    it('toggles multi-selection on chip click and marks the chip', () => {
      const a1 = img('img1');
      const a2 = img('img2');
      t.createFixture(node({ content: 'x', attachments: [a1, a2] }));

      const chips = t.fixture.nativeElement.querySelectorAll(
        '.attachment-chips.read-only .chip',
      );
      expect(chips.length).toBe(2);

      (chips[0] as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
      t.fixture.detectChanges();

      expect(t.component.isAttachmentSelected('img1')).toBe(true);
      expect(t.component.isAttachmentSelected('img2')).toBe(false);
      expect((chips[0] as HTMLElement).classList.contains('selected')).toBe(true);
      expect((chips[1] as HTMLElement).classList.contains('selected')).toBe(false);
      expect(t.component.selectedCount()).toBe(1);

      // Clicking again deselects.
      t.component.toggleAttachmentSelection(a1);
      expect(t.component.isAttachmentSelected('img1')).toBe(false);
    });

    it('Ctrl+click on an image thumb selects instead of opening the lightbox', () => {
      const a1 = img('img1');
      const lightbox = TestBed.inject(LightboxService);
      const openSpy = vi.spyOn(lightbox, 'open').mockImplementation(() => {});
      t.createFixture(node({ content: 'x', attachments: [a1] }));

      const thumb = t.fixture.nativeElement.querySelector('.thumb') as HTMLElement;
      const ev = new MouseEvent('click', { bubbles: true, ctrlKey: true });
      thumb.dispatchEvent(ev);
      t.fixture.detectChanges();

      expect(t.component.isAttachmentSelected('img1')).toBe(true);
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('copies selected attachments and pastes a CLONE into another node', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter one', attachments: [a1],
      });
      const n2 = node({
        id: 'n2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter two',
      });
      await t.openChat([q1, n1, n2]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.copySelectedAttachments();
      expect(t.component.attachmentClipboard.hasContent()).toBe(true);
      expect(t.component.attachmentClipboard.action()).toBe('copy');

      t.createFixture(n2, 'n2');
      await t.component.pasteAttachments();
      t.fixture.detectChanges();

      // The source keeps its attachment, the target gets a clone with a NEW id.
      const n1Cur = currentChapter('Chapter one');
      expect(n1Cur.attachments?.some(a => a.id === 'img1')).toBe(true);
      const n2Cur = currentChapter('Chapter two');
      expect(n2Cur.attachments?.length).toBe(1);
      expect(n2Cur.attachments![0].id).not.toBe('img1');
      expect(n2Cur.attachments![0].dataUrl).toBe(a1.dataUrl);
      expect(t.component.attachmentClipboard.hasContent()).toBe(false);
    });

    it('cut stages WITHOUT removing, and paste MOVES the attachments', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter one', attachments: [a1],
      });
      const n2 = node({
        id: 'n2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Chapter two',
      });
      await t.openChat([q1, n1, n2]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.cutSelectedAttachments();
      expect(t.component.attachmentClipboard.action()).toBe('cut');
      // Cut is only real when pasted: the source still has the attachment.
      expect(currentChapter('Chapter one').attachments?.some(a => a.id === 'img1')).toBe(true);
      expect(t.component.isAttachmentCut(a1)).toBe(true);

      t.createFixture(n2, 'n2');
      await t.component.pasteAttachments();
      t.fixture.detectChanges();

      // Moved: the source lost it (new version), the target gained it (same id).
      expect(currentChapter('Chapter one').attachments?.some(a => a.id === 'img1')).toBe(false);
      expect(currentChapter('Chapter two').attachments?.some(a => a.id === 'img1')).toBe(true);
      expect(t.component.attachmentClipboard.hasContent()).toBe(false);
    });

    it('cutting then cancelling keeps the attachments untouched', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter', attachments: [a1],
      });
      await t.openChat([q1, n1]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.cutSelectedAttachments();
      t.component.cancelAttachmentClipboard();

      expect(t.component.attachmentClipboard.hasContent()).toBe(false);
      expect(currentChapter('Chapter').attachments?.some(a => a.id === 'img1')).toBe(true);
      // No version was created by the cut itself.
      expect(
        t.chatService.getChildren('q1').filter(c => c.role === 'assistant' && c.isCurrent).length,
      ).toBe(1);
    });

    it('pasting a cut back into the SAME node is a no-op but clears the staging', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter', attachments: [a1],
      });
      await t.openChat([q1, n1]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.cutSelectedAttachments();
      await t.component.pasteAttachments();
      t.fixture.detectChanges();

      expect(t.component.attachmentClipboard.hasContent()).toBe(false);
      expect(currentChapter('Chapter').attachments?.some(a => a.id === 'img1')).toBe(true);
      // Still exactly one current chapter — no extra version was created.
      expect(
        t.chatService.getChildren('q1').filter(c => c.role === 'assistant' && c.isCurrent).length,
      ).toBe(1);
    });

    it('deletes the selected attachments from a read-only node after confirmation', async () => {
      const a1 = img('img1');
      const a2 = img('img2', 'other.png');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter', attachments: [a1, a2],
      });
      await t.openChat([q1, n1]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.toggleAttachmentSelection(a2);
      t.confirmResolves(true);
      await t.component.deleteSelectedAttachments();
      t.fixture.detectChanges();

      expect(t.confirm.ask).toHaveBeenCalled();
      const nCur = currentChapter('Chapter');
      expect(nCur.attachments ?? []).toHaveLength(0);
      expect(t.component.selectedCount()).toBe(0);
    });

    it('keeps the attachments when deletion is cancelled', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter', attachments: [a1],
      });
      await t.openChat([q1, n1]);

      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.confirmResolves(false);
      await t.component.deleteSelectedAttachments();
      t.fixture.detectChanges();

      expect(currentChapter('Chapter').attachments?.some(a => a.id === 'img1')).toBe(true);
    });

    it('deletes the selected attachments from the unsaved DRAFT while editing', async () => {
      const a1 = img('img1');
      const a2 = img('img2', 'other.png');
      t.createFixture(node({ content: 'Hello', attachments: [a1, a2] }));
      await t.startEditing(node({ content: 'Hello', attachments: [a1, a2] }));

      const confirmSpy = vi.spyOn(t.confirm, 'ask').mockResolvedValue(true);
      t.component.toggleAttachmentSelection(a1);
      await t.component.deleteSelectedAttachments();
      t.fixture.detectChanges();

      expect(t.component.editAttachments().map(a => a.id)).toEqual(['img2']);
      expect(t.component.selectedCount()).toBe(0);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('paste while editing appends to the draft (copy)', async () => {
      const a1 = img('img1');
      const q1 = node({ id: 'q1', chatId: 'chat-1', role: 'user', content: 'Dir' });
      const n1 = node({
        id: 'n1', chatId: 'chat-1', parentId: 'q1', role: 'assistant',
        content: 'Chapter', attachments: [a1],
      });
      await t.openChat([q1, n1]);
      t.createFixture(n1, 'n1');
      t.component.toggleAttachmentSelection(a1);
      t.component.copySelectedAttachments();

      // Reuse the SAME component but flip it into edit mode.
      await t.startEditing();
      t.fixture.detectChanges();
      await t.component.pasteAttachments();
      t.fixture.detectChanges();

      expect(t.component.editAttachments().length).toBe(2);
      expect(t.component.attachmentClipboard.hasContent()).toBe(false);
      // The persisted source still has the original attachment.
      expect(currentChapter('Chapter').attachments?.some(a => a.id === 'img1')).toBe(true);
    });
  });
});
