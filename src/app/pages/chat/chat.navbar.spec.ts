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
  let openElaborateStory: () => Promise<void>;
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
    openElaborateStory = ctx.openElaborateStory;
    openChapteredStory = ctx.openChapteredStory;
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

