import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChatComponent } from './chat.component';
import { ChatService } from '../../core/chat/chat.service';
import { NodeClipboardService } from '../../core/clipboard/node-clipboard.service';
import { ConfirmService } from '../../core/dialogs/confirm.service';
import { seedApi } from '../../../../test-helpers/factories';

import { InMemoryChatApi } from '../../../../test-helpers/in-memory-chat-api'
import { setupChatTestContext, ChatTestContext } from '../../../../test-helpers/chat.harness';


describe('Chat', () => {
  let ctx: ChatTestContext;
  let component: ChatComponent;
  let fixture: ComponentFixture<ChatComponent>;
  let api: InMemoryChatApi;
  let chatService: ChatService;
  let openStory: () => Promise<void>;
  let openChapteredStory: () => Promise<void>;



  beforeEach(async () => {
    ctx = await setupChatTestContext();
    api = ctx.api;
    component = ctx.component;
    fixture = ctx.fixture;
    chatService = ctx.chatService;
    openStory = ctx.openStory;
    openChapteredStory = ctx.openChapteredStory;
  });

  // ----------------------------------------------------------------------
  // Navbar multi-selection (Ctrl+click / Ctrl+drag / copy-cut-delete / paste-after)
  // ----------------------------------------------------------------------

  it('copies the selected nodes as an ordered sequence', async () => {
    await openStory();
    const clipboard = TestBed.inject(NodeClipboardService);
    component.toggleNavSelection('q1');
    component.toggleNavSelection('a1');
    component.copyNavSelection();
    const contents = clipboard.clipboard()!.nodes.map(n => n.content);
    expect(contents).toEqual(['Question', 'Answer one']);
  });

  it('cuts selected nodes: clipboard + trash, following text stays', async () => {
    await openStory();
    const clipboard = TestBed.inject(NodeClipboardService);
    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    component.toggleNavSelection('a1');
    await component.cutNavSelection();

    expect(clipboard.clipboard()!.nodes.map(n => n.content)).toEqual(['Answer one']);
    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    expect(chatService.deletedNodes().some(n => n.id === 'a1')).toBe(true);
  });

  it('deletes selected nodes (single node only, children stay)', async () => {
    await openStory();
    component.toggleNavSelection('a1');
    await component.deleteNavSelection();

    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    // the following answer attaches to the question again
    expect(chatService.nodes().find(n => n.id === 'a2')?.parentId).toBe('q1');
    expect(chatService.deletedNodes().some(n => n.id === 'a1')).toBe(true);
  });

  it('extract COPIES a selected node whose child stays behind', async () => {
    // q1 → a1 → a2: only a1 is selected. a2 hangs BELOW a1 and is NOT
    // extracted, so a1 must not be removed — it is COPIED into the new story
    // and stays in the origin (removing it would orphan a2).
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story', lore: 'Ashley is married.' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Question' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' },
        { id: 'a2', chatId: 'chat-1', parentId: 'a1', role: 'assistant', content: 'Answer two' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');
    chatService.setActiveChild('a1', 'a2');

    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    component.toggleNavSelection('a1');
    await component.extractNavSelection();

    // A new story got a COPY of the extracted node AND the source story's lore…
    const newChat = chatService.chats().find(c => c.id !== 'chat-1')!;
    expect(newChat).toBeDefined();
    expect(chatService.currentChatId()).toBe(newChat.id);
    expect(chatService.chats().find(c => c.id === newChat.id)?.lore).toBe('Ashley is married.');
    expect(chatService.nodes().some(n => n.content === 'Answer one')).toBe(true);
    // …but NOT the child of the extracted node.
    expect(chatService.nodes().some(n => n.content === 'Answer two')).toBe(false);

    // The origin keeps BOTH nodes, unchanged: a1 is still there with a2 below.
    const originNodes = await api.getNodes('chat-1');
    const a1 = originNodes.find(n => n.id === 'a1');
    expect(a1).toBeDefined();
    expect(a1!.parentId).toBe('q1');
    const a2 = originNodes.find(n => n.id === 'a2');
    expect(a2).toBeDefined();
    expect(a2!.parentId).toBe('a1');
  });

  it('extract with visible subtree takes the visible continuation along', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story', lore: 'Ashley is married.' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Question' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' },
        { id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Q2' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Answer two' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');
    chatService.setActiveChild('a1', 'q2');
    chatService.setActiveChild('q2', 'a2');

    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    // The auto-created draft leaf at the end of the visible path.
    const draftId = chatService.getActivePath().at(-1)!.id;
    expect(chatService.isDraftQuestion(chatService.getActivePath().at(-1)!)).toBe(true);

    // Only q2 is selected — the visible continuation (a2) must come along.
    component.toggleNavSelection('q2');
    await component.extractNavSelection(true);

    const newChat = chatService.chats().find(c => c.id !== 'chat-1')!;
    expect(newChat).toBeDefined();
    expect(chatService.currentChatId()).toBe(newChat.id);
    expect(chatService.chats().find(c => c.id === newChat.id)?.lore).toBe('Ashley is married.');
    expect(chatService.nodes().some(n => n.content === 'Q2')).toBe(true);
    expect(chatService.nodes().some(n => n.content === 'Answer two')).toBe(true);

    // The empty draft node of the origin is NOT part of the extracted subtree:
    // exactly one empty user node exists in the destination, and it is a FRESH
    // one created after the extraction (not the copied origin draft).
    const destEmpty = chatService.nodes().filter(
      n => n.role === 'user' && !n.content?.trim()
    );
    expect(destEmpty).toHaveLength(1);
    expect(destEmpty[0].id).not.toBe(draftId);
    expect(chatService.getActivePath().at(-1)?.id).toBe(destEmpty[0].id);

    // The origin keeps only the part above the cut (an auto-created draft leaf
    // may remain and is irrelevant here).
    const originNodes = await api.getNodes('chat-1');
    const originIds = originNodes.map(n => n.id);
    expect(originIds).not.toContain('q2');
    expect(originIds).not.toContain('a2');
    expect(originIds).toContain('q1');
    expect(originIds).toContain('a1');
  });

  it('extract with visible subtree keeps a node whose branch stays behind', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Question' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' },
        // a sibling branch hanging off a1 — NOT part of the visible path
        { id: 'a1b', chatId: 'chat-1', parentId: 'a1', role: 'assistant', content: 'Answer one (other branch)' },
        { id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Q2' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Answer two' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');
    chatService.setActiveChild('a1', 'q2');
    chatService.setActiveChild('q2', 'a2');

    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    // Select a1 → the visible continuation is a1 → q2 → a2.
    component.toggleNavSelection('a1');
    await component.extractNavSelection(true);

    // New story gets the whole visible chain …
    const newChat = chatService.chats().find(c => c.id !== 'chat-1')!;
    expect(chatService.currentChatId()).toBe(newChat.id);
    expect(chatService.nodes().some(n => n.content === 'Answer one')).toBe(true);
    expect(chatService.nodes().some(n => n.content === 'Q2')).toBe(true);
    expect(chatService.nodes().some(n => n.content === 'Answer two')).toBe(true);
    // … but NOT the dangling sibling branch.
    expect(chatService.nodes().some(n => n.content === 'Answer one (other branch)')).toBe(false);

    // a1 has a branch (a1b) that stays behind → a1 is COPIED, not cut. q2/a2
    // are complete subtrees, so they are really removed.
    const originNodes = await api.getNodes('chat-1');
    const originIds = originNodes.map(n => n.id);
    expect(originIds).toContain('q1');
    expect(originIds).toContain('a1');
    expect(originIds).toContain('a1b');
    expect(originNodes.find(n => n.id === 'a1')!.parentId).toBe('q1');
    expect(originNodes.find(n => n.id === 'a1b')!.parentId).toBe('a1');
    expect(originIds).not.toContain('q2');
    expect(originIds).not.toContain('a2');
  });

  it('extract copies parent nodes whose invisible branch stays behind (A→B→C→D with C→E)', async () => {
    // Visible path: A → B → C → D. Invisible branch: C → E.
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'nA', chatId: 'chat-1', parentId: null, role: 'user', content: 'A' },
        { id: 'nB', chatId: 'chat-1', parentId: 'nA', role: 'assistant', content: 'B' },
        { id: 'nC', chatId: 'chat-1', parentId: 'nB', role: 'user', content: 'C' },
        { id: 'nD', chatId: 'chat-1', parentId: 'nC', role: 'assistant', content: 'D' },
        // invisible continuation hanging off C
        { id: 'nE', chatId: 'chat-1', parentId: 'nC', role: 'user', content: 'E' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'nA');
    chatService.setActiveChild('nA', 'nB');
    chatService.setActiveChild('nB', 'nC');
    chatService.setActiveChild('nC', 'nD');

    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    // Select B and extract it together with its visible subtree (B → C → D).
    component.toggleNavSelection('nB');
    await component.extractNavSelection(true);

    // New story: the chain B → C → D.
    const newChat = chatService.chats().find(c => c.id !== 'chat-1')!;
    expect(chatService.currentChatId()).toBe(newChat.id);
    const dest = chatService.nodes();
    const b = dest.find(n => n.content === 'B')!;
    const c = dest.find(n => n.content === 'C')!;
    const d = dest.find(n => n.content === 'D')!;
    expect(b).toBeDefined();
    expect(c.parentId).toBe(b.id);
    expect(d.parentId).toBe(c.id);
    expect(dest.some(n => n.content === 'E')).toBe(false);

    // Origin: A → B → C → E (B and C were COPIED, only D was cut).
    const originNodes = await api.getNodes('chat-1');
    const byId = new Map(originNodes.map(n => [n.id, n]));
    expect(byId.get('nB')?.parentId).toBe('nA');
    expect(byId.get('nC')?.parentId).toBe('nB');
    expect(byId.get('nE')?.parentId).toBe('nC');
    expect(byId.has('nD')).toBe(false);
  });

  it('does not paste left of the empty terminal direction node', async () => {
    await openStory(); // path: q1 → a1 → [empty draft direction]
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    const draft = chatService.getActivePath().at(-1)!;
    expect(chatService.isDraftQuestion(draft)).toBe(true); // the empty terminal direction
    clipboard.copySequence([q1, a1]); // chain q1 (root) → a1 (child)

    // The paste button after a1 would sit LEFT of the empty terminal direction
    // (draft) — it is not offered, and clicking pastes nothing.
    expect(component.canPasteAfter(a1)).toBe(false);
    expect(component.canPasteAfter(draft)).toBe(true); // pasting at the very end stays allowed
    await component.pasteNavSelectionAfter('a1');
    expect(chatService.nodes().filter(n => n.content === 'Question' && n.id !== 'q1')).toEqual([]);
  });

  it('pastes a copied chain at the very end, behind the empty terminal direction node', async () => {
    await openStory(); // path: q1 → a1 → [empty draft direction]
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    const draft = chatService.getActivePath().at(-1)!;
    clipboard.copySequence([q1, a1]); // chain q1 (root) → a1 (child)

    // paste behind the empty terminal direction node → linear continuation
    await component.pasteNavSelectionAfter(draft.id);

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Question').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;

    // the chain root hangs under the empty terminal direction node, subtree kept
    expect(pastedQ.parentId).toBe(draft.id);
    expect(pastedA.parentId).toBe(pastedQ.id);
    const ids = chatService.getActivePath().map(n => n.id);
    expect(ids.slice(0, 5)).toEqual(['q1', a1.id, draft.id, pastedQ.id, pastedA.id]);
  });

  it('pastes a copied chain between the two visible navbar nodes around the paste button', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    clipboard.copySequence([q1, a1]); // chain q1 (root) → a1 (child)

    // the paste button sits between a1 (left) and q2 (right) on the visible chain
    await component.pasteNavSelectionAfter('a1');

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Q1').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;

    // the chain root hangs under the LEFT node …
    expect(pastedQ.parentId).toBe('a1');
    expect(pastedA.parentId).toBe(pastedQ.id);
    // … and the RIGHT node (q2) is re-hung under the chain's last node, so the
    // chain is spliced into the visible linear order: a1 → chain → q2
    expect(chatService.nodes().find(n => n.id === 'q2')?.parentId).toBe(pastedA.id);
    // q2's own subtree (a2) stays untouched under q2
    expect(chatService.nodes().find(n => n.id === 'a2')?.parentId).toBe('q2');
    const ids = chatService.getActivePath().map(n => n.id);
    expect(ids.slice(1, 5)).toEqual([a1.id, pastedQ.id, pastedA.id, 'q2']);

    // both the reparent (patchNode) and the ordering survive a reload
    await chatService.loadNodes('chat-1');
    expect(chatService.nodes().find(n => n.id === 'q2')?.parentId).toBe(pastedA.id);
  });

  it('opens the paste-button context menu offering Insert and Append', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    clipboard.copySequence([chatService.nodes().find(n => n.id === 'q1')!]);

    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavPasteMenu({
      clientX: 120,
      clientY: 80,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent, a1);

    const menu = component.navPasteMenu();
    expect(menu).not.toBeNull();
    expect(menu!.leftId).toBe('a1');
    expect(menu!.rightId).toBe('q2');

    const items = component.navPasteMenuItems(menu!);
    expect(items.length).toBe(2);
    expect(items[0].label).toContain('Insert');
    expect(items[1].label).toContain('Append');
    expect(component.navPasteMenuLeftPx()).toBeGreaterThanOrEqual(8);
    expect(component.navPasteMenuTopPx()).toBeGreaterThanOrEqual(8);
  });

  it('appending from the paste-button menu keeps the chain invisible: root under the left node, sibling of the right node', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    clipboard.copySequence([q1, a1]); // chain q1 (root) → a1 (child)

    // Append between a1 (left) and q2 (right): q2 must stay the active child.
    await component.appendNavSelectionAfter('a1');

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Q1').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;

    // the chain root hangs under the LEFT node …
    expect(pastedQ.parentId).toBe('a1');
    expect(pastedA.parentId).toBe(pastedQ.id);
    // … as a SIBLING of the right node — q2 is NOT re-hung under the chain
    expect(chatService.nodes().find(n => n.id === 'q2')?.parentId).toBe('a1');
    // the pasted chain never becomes visible in the navbar: the first four
    // visible nodes stay q1 → a1 → q2 → a2 (a draft follows a2)
    const ids = chatService.getActivePath().map(n => n.id);
    expect(ids.slice(0, 4)).toEqual(['q1', 'a1', 'q2', 'a2']);
    // … but both are siblings under a1 and the chain root comes right before q2
    const kids = chatService.getChildren('a1').map(n => n.id);
    expect(kids.indexOf(pastedQ.id) + 1).toBe(kids.indexOf('q2'));
  });

  it('appending at the end makes the pasted chain visible', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2 → [draft]
    fixture.detectChanges(); // render the nav bar — the paste targets need its host
    const clipboard = TestBed.inject(NodeClipboardService);
    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    clipboard.copySequence([q1, a1]); // chain q1 (root) → a1 (child)

    // Paste button behind the LAST visible node → no right node.
    const lastVisible = chatService.getActivePath().at(-1)!;
    await component.appendNavSelectionAfter(lastVisible.id);

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Q1').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;

    expect(pastedQ.parentId).toBe(lastVisible.id);
    expect(pastedA.parentId).toBe(pastedQ.id);
    // with no right node the chain becomes the visible continuation
    const ids = chatService.getActivePath().map(n => n.id);
    const qIdx = ids.indexOf(pastedQ.id);
    expect(qIdx).toBeGreaterThanOrEqual(0);
    expect(qIdx).toBe(ids.indexOf(lastVisible.id) + 1);
    expect(ids[qIdx + 1]).toBe(pastedA.id);
  });

  it('normalises navbar selection to a contiguous chain', async () => {
    await openChapteredStory(); // active path ids: q1, a1, q2, a2
    fixture.detectChanges(); // initialise the path-key effect

    // toggling two non-adjacent nodes fills the gap → one unbroken chain
    component.toggleNavSelection('q1');
    component.toggleNavSelection('q2');
    expect(component.navSelectedIds()).toEqual(['q1', 'a1', 'q2']);

    // deselecting the lower endpoint shrinks the chain to the rest
    component.toggleNavSelection('q1');
    expect(component.navSelectedIds()).toEqual(['a1', 'q2']);
  });

  it('clears the navbar selection as soon as a child is switched', async () => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Q' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A1' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A2' },
        { id: 'a3', chatId: 'chat-1', parentId: 'a1', role: 'assistant', content: 'A3' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');
    chatService.setActiveChild('a1', 'a3');
    fixture.detectChanges(); // initialise the path-key effect

    component.toggleNavSelection('a1');
    expect(component.isNavNodeSelected('a1')).toBe(true);

    // switching the active child under q1 from a1 to a2 changes the path
    chatService.setActiveChild('q1', 'a2');
    fixture.detectChanges();
    expect(component.navSelectedIds()).toEqual([]);
    expect(component.isNavNodeSelected('a1')).toBe(false);
  });

  it('deleting a chain reparents following text to the topmost surviving ancestor', async () => {
    await openChapteredStory(); // q1 -> a1 -> q2 -> a2
    fixture.detectChanges();

    component.toggleNavSelection('a1');
    component.toggleNavSelection('q2');
    expect(component.navSelectedIds()).toEqual(['a1', 'q2']);

    await component.deleteNavSelection();

    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    expect(chatService.nodes().find(n => n.id === 'q2')).toBeUndefined();
    // a2 (the following text) is re-attached under q1 — the chain's
    // topmost surviving ancestor.
    expect(chatService.nodes().find(n => n.id === 'a2')?.parentId).toBe('q1');
    expect(chatService.deletedNodes().some(n => n.id === 'a1')).toBe(true);
  });

  it('cutting a chain puts the chain in the clipboard and reparents the following text', async () => {
    await openChapteredStory(); // q1 -> a1 -> q2 -> a2
    fixture.detectChanges();
    const clipboard = TestBed.inject(NodeClipboardService);
    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);

    component.toggleNavSelection('a1');
    component.toggleNavSelection('q2');
    expect(component.navSelectedIds()).toEqual(['a1', 'q2']);

    await component.cutNavSelection();

    expect(clipboard.clipboard()!.nodes.map(n => n.content)).toEqual(['Answer one', 'Q2']);
    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    expect(chatService.nodes().find(n => n.id === 'q2')).toBeUndefined();
    // a2 is re-attached under the topmost surviving ancestor (q1)
    expect(chatService.nodes().find(n => n.id === 'a2')?.parentId).toBe('q1');
  });

  // ----------------------------------------------------------------------
  // Navbar-node right-click context menu
  // ----------------------------------------------------------------------

  function nodeMenuItems(): ReturnType<ChatComponent['navNodeMenuItems']> {
    return component.navNodeMenuItems();
  }

  /** Find a menu row by its EXACT label (divider rows have label ''). */
  function nodeMenuItem(label: string): ReturnType<ChatComponent['navNodeMenuItems']>[number] {
    const item = nodeMenuItems().find(i => !i.divider && i.label === label);
    expect(item).toBeDefined();
    return item!;
  }

  function navMenuEvent(x = 10, y = 10): MouseEvent {
    return { clientX: x, clientY: y, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent;
  }

  /** Menu actions are emitted from the nav bar up to the page's ASYNC handlers
   *  (fire-and-forget) — yield a macrotask so their promise chains settle. */
  const flushAsync = () => new Promise<void>(resolve => setTimeout(resolve));

  it('switches to a sibling continuation from the navbar-node menu', async () => {
    await openStory(); // siblings under q1: a1 (active), a2
    fixture.detectChanges();
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    component.runNavNodeAction(nodeMenuItem('Next fork'));

    expect(chatService.getActiveChildId('q1')).toBe('a2');
    expect(component.getActivePath().some(n => n.id === 'a2')).toBe(true);
    // the menu closed itself after the action
    expect(component.navNodeMenu()).toBeNull();
  });

  it('starts a parallel branch from the navbar-node menu (empty direction leaf beside the node)', async () => {
    await openStory(); // path: q1 → a1 (active); a2 is a sibling of a1 under q1
    fixture.detectChanges();
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    await component.runNavNodeAction(nodeMenuItem('Start branch here'));
    await flushAsync();

    // A new EMPTY direction leaf hangs beside a1 under the same parent (q1).
    const siblings = chatService.getChildren('q1');
    const draft = siblings.find(n => n.role === 'user' && !n.content?.trim());
    expect(draft).toBeDefined();
    expect(draft!.parentId).toBe(a1.parentId); // same parent → parallel to a1
    expect(chatService.isDraftQuestion(draft!)).toBe(true);
    // The active path now follows the new branch leaf.
    expect(chatService.getActiveChildId('q1')).toBe(draft!.id);
    expect(chatService.getActivePath().map(n => n.id)).toEqual(['q1', draft!.id]);
    // the menu closed itself after the action
    expect(component.navNodeMenu()).toBeNull();
  });

  it('starts a parallel branch even from a nested navbar node', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges();
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    await component.runNavNodeAction(nodeMenuItem('Start branch here'));
    await flushAsync();

    const draft = chatService
      .getChildren('q1')
      .find(n => n.role === 'user' && !n.content?.trim());
    expect(draft).toBeDefined();
    // same parent as a1 → branch sits in parallel, and the path picks it up
    expect(draft!.parentId).toBe(a1.parentId);
    expect(chatService.getActivePath().map(n => n.id)).toEqual(['q1', draft!.id]);
  });

  it('copies a single navbar node from its context menu', async () => {
    await openStory();
    fixture.detectChanges(); // render the nav bar — it is the menu's host
    const clipboard = TestBed.inject(NodeClipboardService);
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    component.runNavNodeAction(nodeMenuItem('Copy'));

    expect(clipboard.clipboard()!.nodes.map(n => n.content)).toEqual(['Answer one']);
  });

  it('cuts a single navbar node from its context menu (following text stays)', async () => {
    await openStory();
    fixture.detectChanges(); // render the nav bar — it is the menu's host
    const clipboard = TestBed.inject(NodeClipboardService);
    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    await component.runNavNodeAction(nodeMenuItem('Cut'));
    await flushAsync();

    expect(clipboard.clipboard()!.nodes.map(n => n.content)).toEqual(['Answer one']);
    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    expect(chatService.deletedNodes().some(n => n.id === 'a1')).toBe(true);
  });

  it('deletes a single navbar node from its context menu (following text stays)', async () => {
    await openStory();
    fixture.detectChanges(); // render the nav bar — it is the menu's host
    const confirm = TestBed.inject(ConfirmService);
    vi.spyOn(confirm, 'ask').mockResolvedValue(true);
    const a1 = chatService.nodes().find(n => n.id === 'a1')!;
    component.openNavNodeMenu(navMenuEvent(), a1);

    await component.runNavNodeAction(nodeMenuItem('Delete'));
    await flushAsync();

    expect(chatService.nodes().find(n => n.id === 'a1')).toBeUndefined();
    expect(chatService.deletedNodes().some(n => n.id === 'a1')).toBe(true);
  });

  it('pastes in front of a navbar node from its context menu (splice into the path)', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges();
    const clipboard = TestBed.inject(NodeClipboardService);
    clipboard.copySequence([
      chatService.nodes().find(n => n.id === 'q1')!,
      chatService.nodes().find(n => n.id === 'a1')!,
    ]);

    const q2 = chatService.nodes().find(n => n.id === 'q2')!;
    component.openNavNodeMenu(navMenuEvent(), q2);

    const before = nodeMenuItem('Paste in front');
    expect(before.disabled).toBe(false);
    await component.runNavNodeAction(before);
    await flushAsync();

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Q1').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;
    // the chain root hangs under the LEFT node (a1) …
    expect(pastedQ.parentId).toBe('a1');
    expect(pastedA.parentId).toBe(pastedQ.id);
    // … and the right-clicked node (q2) is re-hung under the chain's last node
    expect(chatService.nodes().find(n => n.id === 'q2')?.parentId).toBe(pastedA.id);
    const ids = chatService.getActivePath().map(n => n.id);
    expect(ids.slice(1, 5)).toEqual(['a1', pastedQ.id, pastedA.id, 'q2']);
  });

  it('pastes behind a navbar node from its context menu (splice into the path)', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges();
    const clipboard = TestBed.inject(NodeClipboardService);
    clipboard.copySequence([
      chatService.nodes().find(n => n.id === 'q1')!,
      chatService.nodes().find(n => n.id === 'a1')!,
    ]);

    const q2 = chatService.nodes().find(n => n.id === 'q2')!;
    component.openNavNodeMenu(navMenuEvent(), q2);

    const after = nodeMenuItem('Paste behind');
    expect(after.disabled).toBe(false);
    await component.runNavNodeAction(after);
    await flushAsync();

    const byContent = (c: string) =>
      chatService.nodes().filter(n => n.content === c && n.isCurrent);
    const pastedQ = byContent('Q1').find(n => n.id !== 'q1')!;
    const pastedA = byContent('Answer one').find(n => n.id !== 'a1')!;
    // the chain root hangs under q2 …
    expect(pastedQ.parentId).toBe('q2');
    expect(pastedA.parentId).toBe(pastedQ.id);
    // … and the follower (a2) is re-hung under the chain's last node
    expect(chatService.nodes().find(n => n.id === 'a2')?.parentId).toBe(pastedA.id);
    const ids = chatService.getActivePath().map(n => n.id);
    expect(ids.slice(2, 6)).toEqual(['q2', pastedQ.id, pastedA.id, 'a2']);
  });

  it('disables paste-in-front on the first visible navbar node', async () => {
    await openChapteredStory(); // path: q1 → a1 → q2 → a2
    fixture.detectChanges();
    const clipboard = TestBed.inject(NodeClipboardService);
    clipboard.copySequence([chatService.nodes().find(n => n.id === 'q1')!]);

    const q1 = chatService.nodes().find(n => n.id === 'q1')!;
    component.openNavNodeMenu(navMenuEvent(), q1);

    expect(nodeMenuItem('Paste in front').disabled).toBe(true);
    expect(nodeMenuItem('Paste behind').disabled).toBe(false);
  });

  it('gives the terminal empty direction no navbar-node menu', async () => {
    await openStory(); // path: q1 → a1 → [empty draft direction]
    const draft = chatService.getActivePath().at(-1)!;
    expect(chatService.isDraftQuestion(draft)).toBe(true);

    component.openNavNodeMenu(navMenuEvent(), draft);

    expect(component.navNodeMenu()).toBeNull();
  });

  // ----------------------------------------------------------------------
  // Node-nav-bar vertical separator (resizable height)
  // ----------------------------------------------------------------------

  it('re-applies the per-chat nav-bar height on chat switch (no empty lines across chats)', async () => {
    seedApi(api, {
      chats: [
        { id: 'chat-1', title: 'Story A' },
        { id: 'chat-2', title: 'Story B' },
      ],
      nodes: [
        { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Q1' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A1' },
        { id: 'a1-newer', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'A1 newer', updatedAt: '2026-01-02T00:00:00.000Z' },
        { id: 'q2', chatId: 'chat-2', parentId: null, role: 'user', content: 'Q2' },
        { id: 'a2', chatId: 'chat-2', parentId: 'q2', role: 'assistant', content: 'A2' },
      ],
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q1');
    chatService.setActiveChild('q1', 'a1');
    fixture.detectChanges();

    // chat-1 was manually resized; chat-2 was not.
    localStorage.setItem('chat-client.navbar.height.chat-1', '180');

    // Choose a branch other than the newest one before leaving the chat.
    chatService.setActiveChild('q1', 'a1');
    await chatService.selectChat('chat-2');
    fixture.detectChanges();
    expect(component.navBarHeight()).toBeNull();
    expect(chatService.getActivePath().map(node => node.id)).toContain('q2');

    // Returning restores the exact active branch, not the timestamp-newest one.
    await chatService.selectChat('chat-1');
    fixture.detectChanges();
    expect(component.navBarHeight()).toBe(180);
    expect(chatService.getActivePath().map(node => node.id)).toContain('a1');
    expect(chatService.getActivePath().map(node => node.id)).not.toContain('a1-newer');
  });


});

