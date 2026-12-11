import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { ChatComponent } from './chat.component';
import { CHAT_API } from '../../api/chat-api.token';
import {
  ChatNode
} from '../../models/chat';
import { ChatService } from '../../core/chat/chat.service';
import { MarkNoteDialogService } from '../../core/dialogs/mark-note-dialog.service';
import { NameReplaceDialogService } from '../../core/dialogs/name-replace-dialog.service';
import { chapterPlanRecord, parseStrictChapterPlan } from '../../core/llm/chapter-plan';
import { isChatLoreNode } from '../../core/chat/chat-lore.service';
import { SettingsService } from '../../core/settings/settings.service';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';
import { LlmOrchestratorService } from '../../core/llm/orchestration';
import { ChatElaborateService } from '../../core/dialogs/chat-elaborate.service';
import { PostprocessService } from '../../core/dialogs/postprocess.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { NodeClipboardService } from '../../core/clipboard/node-clipboard.service';
import { NodeEditSession } from '../../core/chat/node-edit-session';
import { ConfirmService } from '../../core/dialogs/confirm.service';
import { PromptDefaultsService } from '../../core/prompts/prompt-defaults.service';
import { ZoomService } from '../../core/settings/zoom.service';
import { MAX_COMPLETION_DIRECTIONS } from '../../core/util/helpers';
import { seedApi } from '../../../../test-helpers/factories';

import { InMemoryChatApi } from '../../../../test-helpers/in-memory-chat-api'
import { setupChatTestContext, ChatTestContext } from '../../../../test-helpers/chat.harness';


describe('Chat', () => {
  let ctx: ChatTestContext;
  let component: ChatComponent;
  let fixture: ComponentFixture<ChatComponent>;
  let api: InMemoryChatApi;
  let chatService: ChatService;
  let llm: {
    askLlm: ReturnType<typeof vi.fn>;
    resolveForCurrentChat: ReturnType<typeof vi.fn>;
    toLlmExtras: ReturnType<typeof vi.fn>;
    streamAnswer: ReturnType<typeof vi.fn>;
  };
  let orch: {
    completion: ReturnType<typeof vi.fn>;
    completeImage: ReturnType<typeof vi.fn>;
    images: ReturnType<typeof vi.fn>;
  };
  let openStory: () => Promise<void>;
  let openChapteredStory: () => Promise<void>;



  beforeEach(async () => {
    ctx = await setupChatTestContext();
    api = ctx.api;
    component = ctx.component;
    fixture = ctx.fixture;
    chatService = ctx.chatService;
    llm = ctx.llm;
    orch = ctx.orch;
    openStory = ctx.openStory;
    openChapteredStory = ctx.openChapteredStory;
  });



  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // ----------------------------------------------------------------------
  // Search / replace: node scope searches the LIVE draft in node-edit mode
  // ----------------------------------------------------------------------

  it('node scope searches committed content when nothing is edited', async () => {
    await openStory(); // active path: q1 → a1 (+ auto-created empty draft leaf)
    const leaf = component.getCurrentLeaf()!;
    const units = (component as unknown as { searchUnits(scope: string): { key: string; text: string; role?: string }[] })
      .searchUnits('node');
    // Without editing a node the scope targets the current leaf's COMMITTED content.
    expect(units).toEqual([{ key: leaf.id, text: leaf.content ?? '', role: leaf.role }]);
  });

  it('node scope searches the LIVE draft of a node being edited, not the committed content', async () => {
    await openStory();
    const a1 = chatService.nodes().find((n) => n.id === 'a1')!;
    const editSession = TestBed.inject(NodeEditSession);
    await editSession.begin({ chatId: 'chat-1', nodeId: a1.id, text: a1.content ?? '', attachments: [] });
    // The user typed an unsaved edit that shifts all offsets after the first char.
    editSession.patch(a1.id, 'X' + (a1.content ?? ''), []);

    const units = (component as unknown as { searchUnits(scope: string): { key: string; text: string; role?: string }[] })
      .searchUnits('node');
    expect(units).toEqual([{ key: a1.id, text: 'X' + (a1.content ?? ''), role: a1.role }]);
  });

  it('reveals a search match in the edited node by scrolling the textarea AND the tree', async () => {
    await openStory();
    fixture.detectChanges();
    const tree = (component as any).tree()?.nativeElement as HTMLElement;
    expect(tree).not.toBeUndefined();
    const ta = document.createElement('textarea');
    ta.className = 'editor-textarea';
    ta.value = 'x'.repeat(2000);
    tree.appendChild(ta);

    // jsdom clamps real scrollTop on sized elements, so capture the tree's
    // scroll mutation via an intercepting property.
    let capturedScrollTop = 0;
    Object.defineProperty(tree, 'scrollTop', {
      get: () => capturedScrollTop,
      set: (v: number) => {
        capturedScrollTop = v;
      },
      configurable: true,
    });
    // visible band [0..400]; textarea sits below the fold (top 500).
    vi.spyOn(tree, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, left: 0, right: 300, width: 300, height: 400, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(ta, 'getBoundingClientRect').mockReturnValue({
      top: 500, bottom: 760, left: 0, right: 300, width: 300, height: 260, x: 0, y: 500, toJSON: () => ({}),
    } as DOMRect);
    // The mirror measurement finds the caret at contentTop 500 (wrapped deep in
    // the paragraph) — the kind of position the old row-count math missed.
    const metricsSpy = vi.spyOn(component as any, 'measureSearchCaret')
      .mockReturnValue({ contentTop: 500, paddingTop: 12, lineHeight: 16 });

    (component as any).revealSearchMatchInEditor(ta, 123);

    // Inner reveal: caret line placed one line-height from the textarea top.
    expect(ta.scrollTop).toBe(500 - 16);
    // Outer reveal: caretY = ta.top(500) + padTop(12) + (500 - 484 = 16) = 528;
    // lower bound 400-40=360 → the tree scrolls down by 528-360 = 168 so the
    // match line is visible in the conversation viewport.
    expect(capturedScrollTop).toBe(168);

    tree.removeChild(ta);
    metricsSpy.mockRestore();
  });

  it('shows a "Finish & stop" toolbar button while generating and gives feedback once pressed', async () => {
    await openStory();
    fixture.detectChanges();
    chatService.startGeneration('a1');
    fixture.detectChanges();

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
    );
    const soft = buttons.find((b) => b.getAttribute('title') ===
      'Finish the current answer, keep what was generated so far, and stop any following generation');
    expect(soft).not.toBeNull();
    expect(soft!.disabled).toBe(false);

    soft!.click();
    fixture.detectChanges();

    // Feedback that the press took effect: disabled + "Finishing…" + state.
    expect(soft!.disabled).toBe(true);
    expect(soft!.textContent).toContain('Finishing…');
    expect(soft!.classList.contains('stopping')).toBe(true);
    expect(chatService.gracefulStop()).toBe(true);
    // The in-flight stream keeps running (results preserved).
    expect(chatService.generatingNodeId()).toBe('a1');
    expect(chatService.isOperationCancelled()).toBe(false);
  });

  it('passes the currently visible node when opening the reader', async () => {
    await openStory();
    component.visibleNodeId.set('q1');
    const navigate = vi.spyOn((component as any).router, 'navigate').mockResolvedValue(true);

    component.openReader();

    expect(navigate).toHaveBeenCalledWith(['/read'], { state: { activeNodeId: 'q1' } });
  });

  it('shows the stream controls only while an answer is streaming', async () => {
    await openStory();
    fixture.detectChanges();

    const prefs = (): HTMLElement | null =>
      fixture.nativeElement.querySelector('.view-prefs') as HTMLElement | null;

    // Idle: no streaming → controls are not rendered at all.
    expect(prefs()).toBeNull();

    // Streaming: the reveal pump is running → controls appear.
    chatService.startGeneration('a1');
    fixture.detectChanges();
    expect(prefs()).not.toBeNull();
    expect(prefs()!.querySelector('.gen-spinner')).not.toBeNull();

    // Generation finished → controls disappear again.
    chatService.clearGeneration();
    fixture.detectChanges();
    expect(prefs()).toBeNull();
  });

  it('generates a title that wraps the whole story', async () => {
    await openStory();
    orch.completion.mockResolvedValueOnce({
      text: { status: 'ok', value: 'Generated structure' }
    });

    await component.generateTitle();

    const structural = chatService.nodes().filter(n => n.role === 'structural');
    expect(structural.length).toBe(1);
    const title = structural[0];
    expect(title.content).toBe('Generated structure');
    expect(title.parentId).toBeNull();
    // the title wraps the first story node
    expect(chatService.nodes().find(n => n.id === 'q1')?.parentId).toBe(title.id);
    expect(chatService.getActivePath()[0].id).toBe(title.id);
    expect(orch.completion).toHaveBeenCalledTimes(1);
    // the generated title also becomes the chat title
    expect(chatService.chats().find(c => c.id === 'chat-1')?.title).toBe('Generated structure');
  });

  it('uses every assistant node as context for title/introduction', async () => {
    await openStory();

    await component.generateIntroduction();

    const req = orch.completion.mock.calls[0][1] as {
      messages: { role: string; content: string }[];
    };
    const userMsg = req.messages.find(m => m.role === 'user')!;
    expect(userMsg.content).toContain('Answer one');
    expect(userMsg.content).toContain('Answer two');
    expect(userMsg.content).not.toContain('Question');
    // the overview task now defaults to an introduction prompt
    expect(userMsg.content).toContain('introduction');
  });

  it('places the introduction first and wraps the story when no structure node exists', async () => {
    await openStory();
    orch.completion.mockResolvedValueOnce({
      text: { status: 'ok', value: 'Generated structure' }
    });

    await component.generateIntroduction();

    const intro = chatService.nodes().find(n => n.role === 'structural');
    expect(intro?.content).toBe('Generated structure');
    expect(intro?.parentId).toBeNull();
    // the intro wraps the first story node → it becomes the 1st node
    expect(chatService.nodes().find(n => n.id === 'q1')?.parentId).toBe(intro?.id);
    // (a draft leaf may be appended at the end by ensureDraftAtLeaf)
    expect(chatService.getActivePath().slice(0, 3).map(n => n.id)).toEqual([intro?.id, 'q1', 'a1']);
  });

  it('places the introduction second, right after an existing structure node', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 't1', chatId: 'chat-1', parentId: null, role: 'structural', content: 'Story title' },
        { id: 'q1', chatId: 'chat-1', parentId: 't1', role: 'user', content: 'Question' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer two' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 't1');
    chatService.setActiveChild('t1', 'q1');
    chatService.setActiveChild('q1', 'a1');
    orch.completion.mockResolvedValueOnce({
      text: { status: 'ok', value: 'Generated structure' }
    });

    await component.generateIntroduction();

    const structural = chatService.nodes().filter(n => n.role === 'structural');
    expect(structural.length).toBe(2); // title + introduction
    const intro = structural.find(n => n.content === 'Generated structure')!;
    // the intro sits right after the existing structure node (2nd in the story)
    expect(intro.parentId).toBe('t1');
    expect(chatService.nodes().find(n => n.id === 'q1')?.parentId).toBe(intro.id);
    // (a draft leaf may be appended at the end by ensureDraftAtLeaf)
    expect(chatService.getActivePath().slice(0, 4).map(n => n.id)).toEqual(['t1', intro.id, 'q1', 'a1']);
  });

  it('generates a heading for each assistant node on the active path', async () => {
    await openChapteredStory();
    orch.completion.mockClear();

    await component.generateHeadings();

    expect(orch.completion).toHaveBeenCalledTimes(2);
    const structural = chatService.nodes().filter(n => n.role === 'structural');
    expect(structural.length).toBe(2);

    // each answer is now wrapped by its own heading
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    expect(chatService.nodes().find(n => n.id === a1.parentId)?.role).toBe('structural');
    const a2 = chatService.nodes().find(n => n.id === 'a2')!;
    expect(chatService.nodes().find(n => n.id === a2.parentId)?.role).toBe('structural');
  });

  it('provides previous chapters incl. their headings as context for the last one', async () => {
    await openChapteredStory();
    orch.completion.mockClear();
    orch.completion.mockResolvedValueOnce({ text: { status: 'ok', value: 'First Heading' } });
    orch.completion.mockResolvedValueOnce({ text: { status: 'ok', value: 'Second Heading' } });

    await component.generateHeadings();

    const calls = orch.completion.mock.calls;
    const userOf = (i: number) =>
      (calls[i][1] as { messages: { role: string; content: string }[] }).messages
        .find(m => m.role === 'user')!.content;

    // first call: only its own chapter, no prior heading
    expect(userOf(0)).toContain('Answer one');
    expect(userOf(0)).not.toContain('Answer two');
    // second call: previous chapter + its generated heading + the current (last) one
    expect(userOf(1)).toContain('Answer one');
    expect(userOf(1)).toContain('"First Heading"');
    expect(userOf(1)).toContain('Answer two');
  });

  it('skips chapters that already have a heading but keeps them in context', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Q1' },
        { id: 'h1', chatId: 'chat-1', parentId: 'q1', role: 'structural', content: 'Existing Heading' },
        { id: 'a1', chatId: 'chat-1', parentId: 'h1', role: 'assistant', content: 'Answer one' },
        { id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Q2' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Answer two' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'h1');
    chatService.setActiveChild('h1', 'a1');
    chatService.setActiveChild('a1', 'q2');
    chatService.setActiveChild('q2', 'a2');
    orch.completion.mockClear();
    orch.completion.mockResolvedValueOnce({ text: { status: 'ok', value: 'New Heading' } });

    await component.generateHeadings();

    // only a2 needs a heading – a1 already has one
    expect(orch.completion).toHaveBeenCalledTimes(1);
    const structural = chatService.nodes().filter(n => n.role === 'structural');
    expect(structural.length).toBe(2); // h1 (existing) + new one
    expect(structural.some(n => n.content === 'Existing Heading')).toBe(true);
    expect(chatService.nodes().find(n => n.id === 'a2')!.parentId).not.toBe('q2');

    // the pre-existing heading still appears in the context for a2
    const content = (orch.completion.mock.calls[0][1] as {
      messages: { role: string; content: string }[];
    }).messages.find((m: { role: string }) => m.role === 'user')!.content;
    expect(content).toContain('"Existing Heading"');
    expect(content).toContain('Answer two');
  });



  it('jumpToMark asks the section to reveal the exact spot, else scrolls to the section', async () => {
    await openStory();
    fixture.detectChanges();

    const reveal = vi.fn().mockReturnValue(true);
    const nodeComps = (component as any).nodeComps as () => { node: () => ChatNode; revealMark: typeof reveal }[];
    const first = nodeComps()[0];
    vi.spyOn(first, 'revealMark').mockImplementation(reveal);

    const mark = { id: 'm1', nodeId: first.node().id, start: 3, end: 9, quote: 'Answer', note: 'n', createdAt: '' };
    component.jumpToMark(mark as any);
    expect(reveal).toHaveBeenCalledWith(mark);

    // Stale mark: the section cannot reveal it → the marks service falls back
    // to scrolling (it owns the DOM query now).
    reveal.mockReturnValue(false);
    const scroll = vi.spyOn((component as any).chatMarks, 'scrollToNode').mockImplementation(() => {});
    component.jumpToMark(mark as any);
    expect(scroll).toHaveBeenCalledWith(mark.nodeId);
    vi.restoreAllMocks();
  });

  it('Read from a mark relocates a paused read instead of stopping it', async () => {
    await openChapteredStory();
    fixture.detectChanges();

    // A paused read on the first chapter.
    void component.pacedRead.start([{ key: 'a1', text: 'Answer one' }]);
    component.pacedRead.pause();
    expect(component.pacedRead.paused()).toBe(true);

    component.readFromMark({
      id: 'm1', nodeId: 'a2', start: 2, end: 8, quote: 'Answer', note: '', createdAt: ''
    } as any);

    expect(component.pacedRead.active()).toBe(true);
    expect(component.pacedRead.paused()).toBe(true);
    expect(component.pacedRead.currentKey()).toBe('a2');
    component.pacedRead.stop();
  });

  it('Ctrl/Cmd +, - and 0 zoom the stories view like a browser (desktop shell)', () => {
    // Page zoom is the app's job only in the Electron shell (browsers zoom natively).
    window.electronAPI = { isElectron: true };
    const zoom = TestBed.inject(ZoomService);
    zoom.reset();

    try {
      const prevent = vi.fn();
      component.onKey({ key: '=', ctrlKey: true, preventDefault: prevent } as unknown as KeyboardEvent);
      expect(prevent).toHaveBeenCalled();
      expect(zoom.percent()).toBe(110);

      component.onKey({ key: '-', ctrlKey: true, preventDefault: vi.fn() } as unknown as KeyboardEvent);
      expect(zoom.percent()).toBe(100);
      component.onKey({ key: '-', metaKey: true, preventDefault: vi.fn() } as unknown as KeyboardEvent);
      expect(zoom.percent()).toBe(90);

      component.onKey({ key: '0', ctrlKey: true, preventDefault: vi.fn() } as unknown as KeyboardEvent);
      expect(zoom.percent()).toBe(100);
      expect(document.documentElement.style.zoom).toBe('');
    } finally {
      delete window.electronAPI;
      zoom.reset();
    }
  });

  it('Ctrl+M marks the position of the visible section and opens the notice modal', async () => {
    await openStory();
    fixture.detectChanges();

    // The section at the top of the tree is the target when nothing is selected.
    component.visibleNodeId.set('a1');
    const prevent = vi.fn();
    component.onKey({ key: 'm', ctrlKey: true, preventDefault: prevent } as unknown as KeyboardEvent);
    expect(prevent).toHaveBeenCalled();

    const dialog = TestBed.inject(MarkNoteDialogService) as MarkNoteDialogService;
    expect(dialog.current()).toMatchObject({ isPosition: true });

    dialog.submit('chapter one note');
    await fixture.whenStable();

    const marks = chatService.chats().find(c => c.id === 'chat-1')?.readingMarks ?? [];
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ nodeId: 'a1', note: 'chapter one note' });
    component.pacedRead.stop();
  });

  it('starts paced reading with Ctrl+R and interrupts/resumes it with P (no LLM call)', async () => {
    await openStory();
    fixture.detectChanges();

    const prevent = vi.fn();
    component.onKey({ key: 'r', ctrlKey: true, preventDefault: prevent } as unknown as KeyboardEvent);
    expect(prevent).toHaveBeenCalled();
    expect(component.pacedRead.active()).toBe(true);
    expect(component.pacedRead.paused()).toBe(false);

    component.onKey({ key: 'p', preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(component.pacedRead.paused()).toBe(true);

    // Space works as the same interrupt/resume command.
    component.onKey({ key: ' ', preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(component.pacedRead.paused()).toBe(false);

    component.onKey({ key: 'Escape', preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(component.pacedRead.active()).toBe(false);
    component.pacedRead.stop();
  });

  it('hides direction nodes in the conversation tree while a paced read runs', async () => {
    await openStory();
    fixture.detectChanges();

    // Idle: the direction node is part of the rendered tree.
    expect(component.treePath().some(n => n.id === 'q1')).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-node-id="q1"]')).not.toBeNull();

    void component.pacedRead.start([{ key: 'a1', text: 'Answer one' }]);
    fixture.detectChanges();

    // Reading in the Normal view: sent directions are hidden, chapters stay.
    expect(component.pacedRead.active()).toBe(true);
    expect(component.treePath().some(n => n.id === 'q1')).toBe(false);
    expect(component.treePath().some(n => n.id === 'a1')).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-node-id="q1"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-node-id="a1"]')).not.toBeNull();

    component.pacedRead.stop();
    fixture.detectChanges();

    // Stopping restores the direction nodes.
    expect(component.treePath().some(n => n.id === 'q1')).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-node-id="q1"]')).not.toBeNull();
  });

  it('passes the per-chat handled names to the Replace-names dialog and persists them', async () => {
    await openStory();
    // A name was handled in this chat before.
    await chatService.patchChatMeta('chat-1', { handledNames: ['Liz'] });

    const nameReplace = TestBed.inject(NameReplaceDialogService);
    const openSpy = vi.spyOn(nameReplace, 'open').mockResolvedValue([]);

    await component.openNameReplace();

    expect(openSpy).toHaveBeenCalledTimes(1);
    const state = openSpy.mock.calls[0][0] as any;
    // The already-handled name reaches the dialog.
    expect(state.handled).toEqual(['Liz']);

    // The dialog can add/remove handled names — persisted on the chat record.
    await state.saveHandled(['Liz', 'Rivers']);
    const chat = chatService.chats().find((c) => c.id === 'chat-1');
    expect(chat?.handledNames).toEqual(['Liz', 'Rivers']);

    // … and a RE-OPEN sees the updated list.
    openSpy.mockClear();
    await component.openNameReplace();
    const reopened = openSpy.mock.calls[0][0] as any;
    expect(reopened.handled).toEqual(['Liz', 'Rivers']);
    vi.restoreAllMocks();
  });

  it('keeps handled names locally when the backend drops the field (stale server)', async () => {
    await openStory();
    // An OLDER API server silently drops patch fields it does not know.
    const original = api.patchChat.bind(api);
    vi.spyOn(api, 'patchChat').mockImplementation(async (id: string, data: any) => {
      const { handledNames: _dropped, ...rest } = data ?? {};
      return original(id, rest);
    });

    await chatService.patchChatMeta('chat-1', { handledNames: ['Liz'] });

    // The local chat record still carries them, so the dialog hides the name.
    expect(chatService.chats().find((c) => c.id === 'chat-1')?.handledNames).toEqual(['Liz']);
    vi.restoreAllMocks();
  });


  it('pastes a copied chapter at the top of the current chat', async () => {
    await openStory();
    const clipboard = TestBed.inject(NodeClipboardService);
    const src = chatService.nodes().find(n => n.id === 'a2')!;
    clipboard.copy(src);
    expect(clipboard.hasContent()).toBe(true);

    await component.pasteAtTop();

    const pasted = chatService.nodes().filter(n => n.content === 'Answer two' && n.id !== 'a2');
    expect(pasted.length).toBe(1);
    expect(pasted[0].parentId).toBeNull();
    expect(pasted[0].chatId).toBe('chat-1');
  });

  it('keeps the "exclude from model context" flag when copying/pasting a node', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Question', excludeFromContext: true, excludeAfterSend: true },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');

    const clipboard = TestBed.inject(NodeClipboardService);
    const src = chatService.nodes().find(n => n.id === 'q1')!;
    clipboard.copy(src);
    expect(clipboard.clipboard()!.nodes[0].excludeFromContext).toBe(true);
    expect(clipboard.clipboard()!.nodes[0].excludeAfterSend).toBe(true);

    await component.pasteAtTop();

    const pasted = chatService.nodes().filter(n => n.content === 'Question' && n.id !== 'q1');
    expect(pasted.length).toBe(1);
    expect(pasted[0].excludeFromContext).toBe(true);
    expect(pasted[0].excludeAfterSend).toBe(true);
  });



});

// ---------------------------------------------------------------------------
// Integration: REAL LlmService + mocked SSE fetch. Exercises the actual
// streaming path (startGeneration/stopGeneration, editAssistant versioning,
// requestAnimationFrame reveal). Regression test for "the generation stopped
// after the first elaboration".
// ---------------------------------------------------------------------------
describe('Chat · elaborate with real streaming', () => {
  let component: ChatComponent;
  let fixture: ComponentFixture<ChatComponent>;
  let api: InMemoryChatApi;
  let chatService: ChatService;
  let fetchMock: ReturnType<typeof vi.fn>;

  function sseResponse(content: string): object {
    const body = [
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n`,
      `data: [DONE]\n`,
      ''
    ].join('\n');
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'text/event-stream' : null
      },
      body: new ReadableStream({
        start(controller: any) {
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        }
      }),
      json: async () => ({ choices: [{ message: { content } }] }),
      text: async () => ''
    };
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    api = new InMemoryChatApi();
    localStorage.clear();

    if (typeof window.requestAnimationFrame !== 'function') {
      (window as any).requestAnimationFrame = (cb: FrameRequestCallback) => { cb(0); return 0; };
    }
    if (typeof window.cancelAnimationFrame !== 'function') {
      (window as any).cancelAnimationFrame = () => {};
    }

    fetchMock = vi.fn(() => Promise.resolve(sseResponse('Elaborated chapter.')));
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', fetchMock);

    await TestBed.configureTestingModule({
      imports: [ChatComponent],
      providers: [
        provideHttpClient(),
        { provide: CHAT_API, useValue: api }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ChatComponent);
    component = fixture.componentInstance;
    chatService = TestBed.inject(ChatService);
    const settings = TestBed.inject(SettingsService);
    TestBed.inject(I18nService).setLocale('en');

    seedApi(api, {
      providers: [{ id: 'prov-1' }],
      models: [{ id: 'm-1', modelId: 'alpha/model', providerId: 'prov-1' }],
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q0', chatId: 'chat-1', parentId: null, role: 'user', content: 'Chapters', createdAt: '2025-01-01T00:00:00Z' },
        {
          id: 'a0', chatId: 'chat-1', parentId: 'q0', role: 'assistant',
          content: 'Chapter 1 and Chapter 2 are described here',
          modelId: 'alpha/model', providerId: 'prov-1',
          createdAt: '2025-01-02T00:00:00Z'
        }
      ]
    });
    await settings.loadAll();
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q0');
    chatService.setActiveChild('q0', 'a0');
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks the LLM once for every requested chapter', async () => {
    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');

    await component.confirmElaborate();

    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter'))
      .map(n => n.content)
      .sort();
    expect(questions.map(q => q.split('\n')[0])).toEqual([
      'elaborate on chapter 1',
      'elaborate on chapter 2'
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The active path must follow the whole elaboration chain (chapters 1 and 2),
    // not get re-pointed to a stray draft under the first answer.
    const q2 = chatService.nodes().find(n => n.content?.startsWith('elaborate on chapter 2'))!;
    // chapter-1 answer is the parent of chapter-2's question
    const a1 = chatService.nodes().find(n => n.id === q2.parentId)!;
    const a2 = chatService.nodes().find(n =>
      n.role === 'assistant' && n.parentId === q2.id && n.isCurrent)!;

    const path = chatService.getActivePath();
    const pathIds = path.map(n => n.id);
    expect(pathIds).toContain(q2.id);
    expect(pathIds).toContain(a2.id);
    // the only user node hanging off chapter-1's answer is chapter-2's question
    const userChildrenOfA1 = chatService.getChildren(q2.parentId ?? null)
      .filter(n => n.role === 'user');
    expect(userChildrenOfA1.map(n => n.id)).toEqual([q2.id]);
  });

  it('a "Finish & stop" pressed while the next chapter is prefetched drops that chapter', async () => {
    // The chain prefetches chapter 2 in the background while chapter 1's tail
    // reveals. "Finish & stop" must end the chain with chapter ONE — the
    // prefetched chapter is rolled back (it never reached the screen), not
    // finalized as an extra chapter.
    let calls = 0;
    fetchMock.mockImplementation(() => {
      calls++;
      if (calls === 2) chatService.requestGracefulStop();
      return Promise.resolve(sseResponse('Elaborated chapter.'));
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');

    await component.confirmElaborate();

    // Chapter 2's question + placeholder answer are gone again.
    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter'));
    expect(questions.map(q => q.content?.split('\n')[0])).toEqual(['elaborate on chapter 1']);
    // Exactly ONE elaborated chapter was kept, and the chain state is clean.
    const chapters = chatService.nodes()
      .filter(n => n.role === 'assistant' && n.content === 'Elaborated chapter.' && n.isCurrent);
    expect(chapters).toHaveLength(1);
    expect(chatService.batchProgress()).toBeNull();
    expect(component.isElaborating()).toBe(false);
    expect(chatService.isChatBusy('chat-1')).toBe(false);
  });
});
