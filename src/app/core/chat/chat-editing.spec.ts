import { TestBed } from '@angular/core/testing';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ChatService } from './chat.service';
import { NodeEditSession } from './node-edit-session';
import { ConfirmService } from '../dialogs/confirm.service';
import { CHAT_API } from '../../api/chat-api.token';
import { InMemoryChatApi } from '../../../../test-helpers/in-memory-chat-api';
import { ChatNode, CreateNodeRequest } from '../../models/chat';

/**
 * Chat-editing use cases (insert / remove / delete) on the Angular side.
 * Insert is simulated without an LLM: branchQuestion + addNode(answer) + reparentNodes.
 * startGeneration() freezes ensureDraftAtLeaf so draft nodes do not appear mid-assert.
 */

function ids(nodes: ChatNode[]): string[] {
  return nodes.map(n => n.id);
}

function byId(nodes: ChatNode[], id: string): ChatNode {
  const n = nodes.find(x => x.id === id);
  if (!n) throw new Error(`missing node ${id}`);
  return n;
}

describe('ChatService edit ops (insert / remove / delete)', () => {
  let api: InMemoryChatApi;
  let chat: ChatService;
  let chatId: string;

  beforeEach(async () => {
    api = new InMemoryChatApi();
    localStorage.removeItem('chat.currentChatId');
    localStorage.removeItem('chat.scrollByChatId');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ChatService,
        NodeEditSession,
        ConfirmService,
        { provide: CHAT_API, useValue: api }
      ]
    });
    chat = TestBed.inject(ChatService);

    const row = await chat.createChat('edit-ops');
    chatId = row.id;
    await chat.selectChat(chatId);
    chat.startGeneration('freeze-drafts');

    const leftover = chat.nodes().filter(n => n.chatId === chatId);
    for (const n of leftover) {
      // Purge (not soft-delete) so the fake starts each test with a clean slate.
      await chat.purgeBranch(chatId, n.id);
    }
    await chat.loadNodes(chatId);
    await chat.loadDeletedNodes(chatId);
    expect(chat.nodes().filter(n => n.chatId === chatId)).toEqual([]);
  });

  async function add(data: CreateNodeRequest): Promise<ChatNode> {
    return chat.addNode(chatId, data);
  }

  /** Linear thread: u0 → a0 → u1 → a1 → u2 → a2 (u0 is the root). */
  async function linear() {
    const u0 = await add({ parentId: null, role: 'user', content: 'Q0' });
    const a0 = await add({ parentId: u0.id, role: 'assistant', content: 'A0' });
    const u1 = await add({ parentId: a0.id, role: 'user', content: 'Q1' });
    const a1 = await add({ parentId: u1.id, role: 'assistant', content: 'A1' });
    const u2 = await add({ parentId: a1.id, role: 'user', content: 'Q2' });
    const a2 = await add({ parentId: u2.id, role: 'assistant', content: 'A2' });
    chat.setActiveChild(null, u0.id);
    chat.setActiveChild(u0.id, a0.id);
    chat.setActiveChild(a0.id, u1.id);
    chat.setActiveChild(u1.id, a1.id);
    chat.setActiveChild(a1.id, u2.id);
    chat.setActiveChild(u2.id, a2.id);
    return { u0, a0, u1, a1, u2, a2 };
  }

  /**
   * Insert without streaming: sibling question + answer, then adopt every
   * previous node that shared the insertion parent's children list.
   */
  async function insertAt(question: ChatNode, text = 'inserted Q') {
    const parentId = question.parentId ?? null;
    const newQ = await chat.branchQuestion(chatId, question.id, text);
    const newA = await add({ parentId: newQ.id, role: 'assistant', content: 'inserted A' });
    const adoptIds = chat.nodes()
      .filter(n => n.chatId === chatId && (n.parentId ?? null) === parentId && n.id !== newQ.id)
      .map(n => n.id);
    await chat.reparentNodes(chatId, adoptIds, newA.id);
    return { newQ, newA, adoptIds, parentId };
  }

  describe('firstUserPromptAbove (original prompt of an answer)', () => {
    it('returns the nearest user message above an answer', async () => {
      const t = await linear();
      expect(chat.firstUserPromptAbove(t.a1.id)?.id).toBe(t.u1.id);
      expect(chat.firstUserPromptAbove(t.a2.id)?.id).toBe(t.u2.id);
    });

    it('skips structural and lore nodes while walking up the history', async () => {
      const q = await add({ parentId: null, role: 'user', content: 'Original direction' });
      const lore = await add({ parentId: q.id, role: 'lore', content: '[lore]' });
      const heading = await add({ parentId: lore.id, role: 'structural', content: 'Heading' });
      const answer = await add({ parentId: heading.id, role: 'assistant', content: 'Chapter' });

      expect(chat.firstUserPromptAbove(answer.id)?.id).toBe(q.id);
    });

    it('returns undefined when the history has no user message', async () => {
      const root = await add({ parentId: null, role: 'assistant', content: 'Orphan answer' });
      expect(chat.firstUserPromptAbove(root.id)).toBeUndefined();
    });
  });

  describe('editing keeps the ORIGINAL as a version', () => {
    it('editUser retires the original and links the new version back to it', async () => {
      const t = await linear();
      const saved = await chat.editUser(chatId, t.u1.id, 'Edited direction');

      expect(saved.id).not.toBe(t.u1.id);
      expect(saved.content).toBe('Edited direction');
      expect(saved.previousVersionId).toBe(t.u1.id);
      expect(saved.version).toBe(2);
      const original = chat.nodes().find(n => n.id === t.u1.id)!;
      expect(original.content).toBe('Q1');
      expect(original.isCurrent).toBe(false);
      expect(chat.getPriorVersions(saved).map(n => n.content)).toEqual(['Q1']);
      // The subtree moved onto the new version (the original has no children).
      expect(chat.getChildren(saved.id).map(n => n.id)).toEqual([t.a1.id]);
      expect(chat.getChildren(t.u1.id)).toEqual([]);
    });

    it('a whole version chain stays reachable after repeated edits', async () => {
      const t = await linear();
      await chat.editUser(chatId, t.u1.id, 'Second');
      const third = await chat.editUser(
        chatId,
        chat.nodes().find(n => n.content === 'Second')!.id,
        'Third',
      );

      expect(third.version).toBe(3);
      expect(chat.getPriorVersions(third).map(n => n.content)).toEqual(['Second', 'Q1']);
    });

    it('synthesizes the version link when a backend returns an unlinked copy', async () => {
      const t = await linear();
      // A backend that forgets the link must not lose the original: the writer
      // owns the contract (previousVersionId + bumped version).
      const unlinked = { ...t.u1, id: 'node-unlinked', content: 'Edited', version: 1 };
      vi.spyOn(api, 'editUser').mockResolvedValueOnce(unlinked);

      const saved = await chat.editUser(chatId, t.u1.id, 'Edited');

      expect(saved.previousVersionId).toBe(t.u1.id);
      expect(saved.version).toBe(2);
      expect(saved.isCurrent).toBe(true);
      expect(chat.getPriorVersions(saved).map(n => n.content)).toEqual(['Q1']);
    });

    it('discardNode drops a transient paint node without a trash entry', async () => {
      const t = await linear();
      // A streamed answer is painted into a throwaway node before it becomes
      // the new version of the rewritten answer — that node must vanish
      // completely (no trash item, no active-path residue).
      const paint = await add({ parentId: t.u1.id, role: 'assistant', content: 'streaming…' });
      chat.setActiveChild(t.u1.id, paint.id);

      await chat.discardNode(chatId, paint.id);

      expect(chat.nodes().some(n => n.id === paint.id)).toBe(false);
      expect(await api.getDeletedNodes(chatId)).toEqual([]);
      expect(chat.getActiveChildId(t.u1.id)).not.toBe(paint.id);
    });
  });

  describe('delete cascade (remove subtree)', () => {
    it('deletes a leaf assistant and leaves the rest of the path intact', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a2.id);

      const left = chat.nodes();
      expect(ids(left).sort()).toEqual(ids([t.u0, t.a0, t.u1, t.a1, t.u2]).sort());
      expect(chat.getChildren(t.u2.id)).toEqual([]);
      // Soft delete: gone from the live list, still tombstoned (restorable).
      expect((await api.getNodes(chatId)).find(n => n.id === t.a2.id)).toBeUndefined();
    });

    it('deletes a mid-tree answer and every descendant', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a1.id);

      const left = chat.nodes();
      expect(ids(left).sort()).toEqual(ids([t.u0, t.a0, t.u1]).sort());
      expect(left.some(n => n.id === t.u2.id || n.id === t.a2.id)).toBe(false);
      expect((await api.getNodes(chatId)).map(n => n.id).sort())
        .toEqual(ids(left).sort());
    });

    it('deletes the root question and the entire tree', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.u0.id);

      expect(chat.nodes().filter(n => n.chatId === chatId)).toEqual([]);
      expect(await api.getNodes(chatId)).toEqual([]);
      // Every deleted node is recoverable from the trash.
      const trash = await api.getDeletedNodes(chatId);
      expect(trash.length).toBeGreaterThan(0);
      expect(trash.map(n => n.id).sort()).toEqual([t.u0.id]);
    });

    it('rejects delete of a missing node', async () => {
      await linear();
      await expect(chat.deleteNode(chatId, 'no-such-node')).rejects.toThrow(/not found/i);
    });
  });

  describe('delete keepChildren (remove node only)', () => {
    it('reparents mid-tree children onto the deleted node\'s parent', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a1.id, { keepChildren: true });

      const left = chat.nodes();
      expect(left.find(n => n.id === t.a1.id)).toBeUndefined();
      expect(byId(left, t.u2.id).parentId).toBe(t.u1.id);
      expect(byId(left, t.a2.id).parentId).toBe(t.u2.id);
      expect(ids(chat.getChildren(t.u1.id))).toEqual([t.u2.id]);
    });

    it('promotes children of a deleted root to new roots', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.u0.id, { keepChildren: true });

      const left = chat.nodes();
      expect(left.find(n => n.id === t.u0.id)).toBeUndefined();
      expect(byId(left, t.a0.id).parentId).toBeNull();
      expect(ids(chat.getChildren(null))).toEqual([t.a0.id]);
      expect(byId(left, t.u1.id).parentId).toBe(t.a0.id);
    });

    it('removing a leaf with keepChildren is the same as cascade', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a2.id, { keepChildren: true });
      expect(chat.nodes().find(n => n.id === t.a2.id)).toBeUndefined();
      expect(ids(chat.getChildren(t.u2.id))).toEqual([]);
    });
  });

  describe('insert (branch + reparent)', () => {
    it('inserts above a mid-tree question and hangs the old subtree under the new answer', async () => {
      const t = await linear();
      const { newQ, newA, parentId } = await insertAt(t.u1);

      expect(newQ.parentId).toBe(parentId);
      expect(newQ.parentId).toBe(t.a0.id);
      expect(byId(chat.nodes(), t.u1.id).parentId).toBe(newA.id);
      expect(byId(chat.nodes(), t.a1.id).parentId).toBe(t.u1.id);
      expect(ids(chat.getChildren(t.a0.id))).toEqual([newQ.id]);
      expect(ids(chat.getChildren(newA.id))).toEqual([t.u1.id]);
    });

    it('inserts above the root question: new root, old root adopted under the new answer', async () => {
      const t = await linear();
      const { newQ, newA } = await insertAt(t.u0, 'new root Q');

      expect(newQ.parentId).toBeNull();
      expect(byId(chat.nodes(), t.u0.id).parentId).toBe(newA.id);
      expect(ids(chat.getChildren(null))).toEqual([newQ.id]);
      expect(ids(chat.getChildren(newA.id))).toEqual([t.u0.id]);
      expect(byId(chat.nodes(), t.a0.id).parentId).toBe(t.u0.id);
    });

    it('inserts above a leaf question (no further descendants yet)', async () => {
      const t = await linear();
      const { newQ, newA } = await insertAt(t.u2);

      expect(newQ.parentId).toBe(t.a1.id);
      expect(byId(chat.nodes(), t.u2.id).parentId).toBe(newA.id);
      expect(ids(chat.getChildren(t.a1.id))).toEqual([newQ.id]);
      expect(ids(chat.getChildren(newA.id))).toEqual([t.u2.id]);
    });

    it('insert among several siblings adopts every previous sibling, not just the edited one', async () => {
      const t = await linear();
      const u1b = await add({ parentId: t.a0.id, role: 'user', content: 'Q1-sibling' });
      const { newQ, newA } = await insertAt(t.u1);

      const adopted = chat.getChildren(newA.id).map(n => n.id).sort();
      expect(adopted).toEqual([t.u1.id, u1b.id].sort());
      expect(ids(chat.getChildren(t.a0.id))).toEqual([newQ.id]);
    });
  });

  describe('reparentNodes fringe cases', () => {
    it('skips a self-parent request (no API write, tree unchanged)', async () => {
      const t = await linear();
      await chat.reparentNodes(chatId, [t.u1.id], t.u1.id);
      expect(byId(chat.nodes(), t.u1.id).parentId).toBe(t.a0.id);
    });

    it('moves a mid-tree node under another existing node', async () => {
      const t = await linear();
      await chat.reparentNodes(chatId, [t.u2.id], t.a0.id);
      expect(byId(chat.nodes(), t.u2.id).parentId).toBe(t.a0.id);
      expect(ids(chat.getChildren(t.a1.id))).toEqual([]);
    });

    it('can lift a node to root by passing parentId null', async () => {
      const t = await linear();
      await chat.reparentNodes(chatId, [t.u1.id], null);
      expect(byId(chat.nodes(), t.u1.id).parentId).toBeNull();
      expect(ids(chat.getChildren(null)).sort()).toEqual([t.u0.id, t.u1.id].sort());
    });
  });

  describe('ensureDraftAtLeaf after delete', () => {
    it('does not spawn a draft while generation is frozen', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a2.id);
      expect(chat.nodes().some(n => chat.isDraftQuestion(n))).toBe(false);
    });

    it('creates a root draft after the last node is deleted once generation is cleared', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.u0.id);
      expect(chat.nodes()).toEqual([]);

      chat.stopGeneration();
      await chat.ensureDraftAtLeaf(chatId);

      const draft = chat.nodes().find(n => chat.isDraftQuestion(n));
      expect(draft).toBeTruthy();
      expect(draft!.parentId).toBeNull();
      expect(draft!.role).toBe('user');
    });

    it('adds a draft question under a remaining leaf answer', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.u2.id);
      chat.stopGeneration();
      chat.setActiveChild(t.u1.id, t.a1.id);
      await chat.ensureDraftAtLeaf(chatId);

      const kids = chat.getChildren(t.a1.id);
      expect(kids).toHaveLength(1);
      expect(chat.isDraftQuestion(kids[0])).toBe(true);
    });

    it('creates a draft leaf under the remaining question after deleting its answer (Delete Continuation)', async () => {
      const t = await linear();
      chat.stopGeneration();
      // Delete the last answer a2 → the active path ends on u2 (a user node).
      await chat.deleteNode(chatId, t.a2.id);

      // The generic ensureDraftAtLeaf does NOT hang a composer under a user
      // node (that would spawn spurious leaves mid-send); the Delete
      // Continuation entry point calls ensureDraftUnderUserLeaf for that.
      const leaf = chat.getActivePath().at(-1)!;
      expect(chat.isDraftQuestion(leaf)).toBe(false);
      await chat.ensureDraftUnderUserLeaf(chatId);
      const nowLeaf = chat.getActivePath().at(-1)!;
      expect(chat.isDraftQuestion(nowLeaf)).toBe(true);
      expect(nowLeaf.parentId).toBe(t.u2.id);
    });

    it('creates a draft leaf when a chat’s seeds end on a user node (no greeting)', async () => {
      chat.stopGeneration();
      const u0 = await add({ parentId: null, role: 'user', content: 'Env prompt' });
      chat.setActiveChild(null, u0.id);
      await chat.ensureDraftUnderUserLeaf(chatId);

      const leaf = chat.getActivePath().at(-1)!;
      expect(chat.isDraftQuestion(leaf)).toBe(true);
      expect(leaf.parentId).toBe(u0.id);
    });

    it('does not spawn a composer under a question that is mid-send (regression: no spurious leaves)', async () => {
      const u0 = await add({ parentId: null, role: 'user', content: 'Q0' });
      const a0 = await add({ parentId: u0.id, role: 'assistant', content: 'A0' });
      const u1 = await add({ parentId: a0.id, role: 'user', content: '' });
      chat.setActiveChild(null, u0.id);
      chat.setActiveChild(u0.id, a0.id);
      chat.setActiveChild(a0.id, u1.id);
      chat.stopGeneration();

      // Simulate the persist→answer gap: the active draft just gained content
      // but its answer node has not appeared yet. ensureDraftAtLeaf must NOT
      // create a spurious draft under it (that happened on every send before
      // this fix).
      await chat.persistQuestion(chatId, u1.id, 'Q1', [], 'm-1', 'p-1');
      await chat.ensureDraftAtLeaf(chatId);
      expect(chat.getChildren(u1.id)).toHaveLength(0);
    });

    it('adds a draft leaf under an empty-text assistant chapter with an image attachment (image-only answer)', async () => {
      // An image-capable model answered the direction with ONLY a picture: the
      // assistant node has an illustration attachment but no text. It is still
      // an ANSWERED chapter and must get the next composer leaf.
      const u0 = await add({ parentId: null, role: 'user', content: 'Draw the scene' });
      const pic = {
        id: 'pic-1', name: 'illustration-1.png', mimeType: 'image/png', size: 4,
        dataUrl: 'data:image/png;base64,AAAA'
      };
      const a0 = await add({
        parentId: u0.id, role: 'assistant', content: '', attachments: [pic]
      });
      chat.setActiveChild(null, u0.id);
      chat.setActiveChild(u0.id, a0.id);
      chat.stopGeneration();
      await chat.ensureDraftAtLeaf(chatId);

      const kids = chat.getChildren(a0.id);
      expect(kids).toHaveLength(1);
      expect(chat.isDraftQuestion(kids[0])).toBe(true);
      expect(chat.getActiveChild(a0.id)?.id).toBe(kids[0].id);
    });

    it('a new composer leaf inherits the LAST USER node’s model, not the chapter’s', async () => {
      // A chapter can carry a different model than the direction that produced
      // it (in-place rewrite / post-process, swapped regenerate). Continue /
      // Multiple characters must keep writing with the author’s model.
      chat.stopGeneration();
      const q1 = await add({
        parentId: null, role: 'user', content: 'Write the story',
        modelId: 'user/model', providerId: 'user-prov',
      });
      const a1 = await add({
        parentId: q1.id, role: 'assistant', content: 'Chapter',
        modelId: 'rewrite/model', providerId: 'rewrite-prov',
      });
      chat.setActiveChild(null, q1.id);
      chat.setActiveChild(q1.id, a1.id);

      await chat.ensureDraftAtLeaf(chatId);

      const draft = chat.getChildren(a1.id).find(n => chat.isDraftQuestion(n))!;
      expect(draft.modelId).toBe('user/model');
      expect(draft.providerId).toBe('user-prov');
    });

    it('does NOT add a draft leaf under an empty assistant chapter whose only attachment is a non-image record', async () => {
      // A refused generation only attached text metadata (no image, no text):
      // nothing was produced, so no composer leaf either.
      const u0 = await add({ parentId: null, role: 'user', content: 'Draw the scene' });
      const record = {
        id: 'r-1', name: 'refused-prompt-1.txt', mimeType: 'text/plain', size: 9,
        dataUrl: 'data:text/plain;charset=utf-8,refused'
      };
      const a0 = await add({
        parentId: u0.id, role: 'assistant', content: '', attachments: [record]
      });
      chat.setActiveChild(null, u0.id);
      chat.setActiveChild(u0.id, a0.id);
      chat.stopGeneration();
      await chat.ensureDraftAtLeaf(chatId);

      expect(chat.getChildren(a0.id)).toHaveLength(0);
      expect(chat.getActivePath().at(-1)?.id).toBe(a0.id);
    });

    it('a second ensureDraftAtLeaf while one is in flight awaits the same operation (fixes batch stopping after lore sends)', async () => {
      const t = await linear();
      chat.stopGeneration();

      const realAdd = chat.addNode.bind(chat);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const addSpy = vi
        .spyOn(chat, 'addNode')
        .mockImplementationOnce(async (cid: string, data: CreateNodeRequest) => {
          await gate;
          return realAdd(cid, data);
        });

      // First caller reaches the (blocked) addNode inside the draft creation.
      const first = chat.ensureDraftAtLeaf(chatId);
      await Promise.resolve();

      // Second caller (the batch loop / chat-page effect) must NOT early-return
      // while the first is in flight — it awaits the SAME operation.
      let secondSettled = false;
      const second = chat.ensureDraftAtLeaf(chatId).then(() => { secondSettled = true; });
      await Promise.resolve();
      expect(secondSettled).toBe(false);

      release();
      await Promise.all([first, second]);
      addSpy.mockRestore();

      const leaf = chat.getActivePath().at(-1)!;
      expect(chat.isDraftQuestion(leaf)).toBe(true);
      expect(chat.getChildren(t.a2.id).filter(n => chat.isDraftQuestion(n))).toHaveLength(1);
    });
  });

  describe('ensureDraftUnderAnswer (batch composer leaf)', () => {
    it('creates ONE composer leaf when the housekeeping effect races the batch loop', async () => {
      // The batched Continue loop hangs the next composer under the FINALIZED
      // answer, while the chat-page housekeeping effect calls
      // `ensureDraftAtLeaf` in the same gap (after the generation slot is
      // released). Unserialized, both pass the "no empty user child" check and
      // both create a leaf — the duplicate lingers as a superfluous empty
      // sibling next to the materialized chat-lore node.
      const t = await linear();
      chat.stopGeneration();

      const [fromBatch, fromHousekeeping] = await Promise.all([
        chat.ensureDraftUnderAnswer(chatId, t.a2.id),
        chat.ensureDraftAtLeaf(chatId)
      ]);

      expect(fromBatch).toBeTruthy();
      expect(fromHousekeeping).toBeUndefined();
      const drafts = chat.getChildren(t.a2.id).filter(n => chat.isDraftQuestion(n));
      expect(drafts).toHaveLength(1);
      expect(chat.getActiveChild(t.a2.id)?.id).toBe(drafts[0].id);
      expect(chat.getActivePath().at(-1)?.id).toBe(drafts[0].id);
    });

    it('reuses an existing empty draft instead of adding a superfluous sibling', async () => {
      const t = await linear();
      chat.stopGeneration();
      const draft = await add({ parentId: t.a2.id, role: 'user', content: '' });
      chat.setActiveChild(t.a2.id, draft.id);

      const before = chat.nodes().length;
      const leaf = await chat.ensureDraftUnderAnswer(chatId, t.a2.id);

      expect(chat.nodes().length).toBe(before); // nothing created
      expect(leaf?.id).toBe(draft.id);
      expect(chat.getActiveChild(t.a2.id)?.id).toBe(draft.id);
    });

    it('reuses a typed but unsent user child under the answer', async () => {
      const t = await linear();
      chat.stopGeneration();
      const typed = await add({ parentId: t.a2.id, role: 'user', content: 'next direction' });

      const leaf = await chat.ensureDraftUnderAnswer(chatId, t.a2.id);

      expect(leaf?.id).toBe(typed.id);
      expect(chat.getChildren(t.a2.id)).toHaveLength(1);
    });

    it('does not hang a composer under a still-streaming empty answer', async () => {
      const t = await linear();
      chat.stopGeneration();
      const streaming = await add({ parentId: t.a2.id, role: 'assistant', content: '' });

      const leaf = await chat.ensureDraftUnderAnswer(chatId, streaming.id);

      expect(leaf).toBeNull();
      expect(chat.getChildren(streaming.id)).toHaveLength(0);
    });

    it('does not hang a composer under a non-assistant node', async () => {
      const t = await linear();
      chat.stopGeneration();
      const before = chat.getChildren(t.u2.id).map(n => n.id);
      const leaf = await chat.ensureDraftUnderAnswer(chatId, t.u2.id);
      expect(leaf).toBeNull();
      // Nothing new hung under the user node (its existing answer stays alone).
      expect(chat.getChildren(t.u2.id).map(n => n.id)).toEqual(before);
      expect(chat.getChildren(t.u2.id).filter(n => chat.isDraftQuestion(n))).toHaveLength(0);
    });

    it('the batch composer leaf inherits the LAST USER node’s model, not the chapter’s', async () => {
      chat.stopGeneration();
      const q1 = await add({
        parentId: null, role: 'user', content: 'Q1',
        modelId: 'user/model', providerId: 'user-prov',
      });
      const a1 = await add({
        parentId: q1.id, role: 'assistant', content: 'Chapter',
        modelId: 'rewrite/model', providerId: 'rewrite-prov',
      });
      const q2 = await add({
        parentId: a1.id, role: 'user', content: 'Q2',
        modelId: 'user2/model', providerId: 'user2-prov',
      });
      const a2 = await add({
        parentId: q2.id, role: 'assistant', content: 'Chapter 2',
        modelId: 'rewrite/model', providerId: 'rewrite-prov',
      });
      chat.setActiveChild(null, q1.id);
      chat.setActiveChild(q1.id, a1.id);
      chat.setActiveChild(a1.id, q2.id);
      chat.setActiveChild(q2.id, a2.id);

      const leaf = await chat.ensureDraftUnderAnswer(chatId, a2.id);

      expect(leaf?.modelId).toBe('user2/model');
      expect(leaf?.providerId).toBe('user2-prov');
    });

    it('falls back to the chapter’s model when the history has no user direction', async () => {
      chat.stopGeneration();
      const greeting = await add({
        parentId: null, role: 'assistant', content: 'Welcome',
        modelId: 'greeting/model', providerId: 'greeting-prov',
      });
      chat.setActiveChild(null, greeting.id);

      const leaf = await chat.ensureDraftUnderAnswer(chatId, greeting.id);

      expect(leaf?.modelId).toBe('greeting/model');
      expect(leaf?.providerId).toBe('greeting-prov');
    });

    it('hangs a composer under an image-only answered chapter', async () => {
      const u0 = await add({ parentId: null, role: 'user', content: 'Draw the scene' });
      const pic = {
        id: 'pic-2', name: 'illustration-1.png', mimeType: 'image/png', size: 4,
        dataUrl: 'data:image/png;base64,AAAA'
      };
      const a0 = await add({
        parentId: u0.id, role: 'assistant', content: '', attachments: [pic]
      });
      chat.setActiveChild(null, u0.id);
      chat.setActiveChild(u0.id, a0.id);
      chat.stopGeneration();

      const leaf = await chat.ensureDraftUnderAnswer(chatId, a0.id);

      expect(leaf).toBeTruthy();
      expect(chat.isDraftQuestion(leaf!)).toBe(true);
      expect(chat.getActiveChild(a0.id)?.id).toBe(leaf!.id);
    });
  });

  describe('trash (soft delete / restore / purge)', () => {
    it('lists only the branch root in the trash after a subtree delete', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a1.id); // deletes a1 → u2 → a2

      const trash = await api.getDeletedNodes(chatId);
      expect(trash.map(n => n.id)).toEqual([t.a1.id]);
    });

    it('restores a deleted branch back into the tree', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a1.id);
      expect(chat.nodes().some(n => n.id === t.u2.id)).toBe(false);

      await chat.restoreBranch(chatId, t.a1.id);

      const nodes = chat.nodes();
      expect(nodes.some(n => n.id === t.a1.id)).toBe(true);
      expect(nodes.some(n => n.id === t.u2.id)).toBe(true);
      expect(nodes.some(n => n.id === t.a2.id)).toBe(true);
      expect(byId(nodes, t.u2.id).parentId).toBe(t.a1.id);
      expect(byId(nodes, t.a2.id).parentId).toBe(t.u2.id);
      expect(await api.getDeletedNodes(chatId)).toEqual([]);
    });

    it('purges a deleted branch permanently', async () => {
      const t = await linear();
      await chat.deleteNode(chatId, t.a1.id);
      await chat.purgeBranch(chatId, t.a1.id);

      expect(chat.nodes().some(n =>
        n.id === t.a1.id || n.id === t.u2.id || n.id === t.a2.id)).toBe(false);
      expect(await api.getDeletedNodes(chatId)).toEqual([]);
      expect((await api.getNodes(chatId)).some(n => n.id === t.a1.id)).toBe(false);
    });
  });

  describe('graceful stop (finish current stream, then stop)', () => {
    it('requestGracefulStop does NOT abort the running generation or the operation', () => {
      const signal = chat.beginOperation('continue');
      expect(signal.aborted).toBe(false);

      chat.requestGracefulStop();

      // The current stream must keep running — nothing is aborted.
      expect(chat.generatingNodeId()).toBe('freeze-drafts');
      expect(chat.isOperationCancelled()).toBe(false);
      expect(signal.aborted).toBe(false);
      // … but the between-step guard fires: the run must end after this step.
      expect(chat.gracefulStop()).toBe(true);
      expect(chat.shouldStopAfterCurrentStep()).toBe(true);
    });

    it('hard Stop still aborts the operation and satisfies the between-step guard', () => {
      chat.beginOperation('continue');
      chat.stopGeneration();

      expect(chat.isOperationCancelled()).toBe(true);
      expect(chat.shouldStopAfterCurrentStep()).toBe(true);
      expect(chat.gracefulStop()).toBe(false);
    });

    it('a graceful stop is cleared when a new operation begins', () => {
      const first = chat.beginOperation('continue');
      chat.requestGracefulStop();
      expect(chat.shouldStopAfterCurrentStep()).toBe(true);

      const second = chat.beginOperation('elaborate');
      expect(first.aborted).toBe(true); // beginOperation aborts the previous op
      expect(chat.gracefulStop()).toBe(false);
      expect(chat.shouldStopAfterCurrentStep()).toBe(false);
      expect(second.aborted).toBe(false);
    });

    it('a graceful stop is cleared when the operation ends', async () => {
      chat.beginOperation('headings');
      chat.requestGracefulStop();
      expect(chat.shouldStopAfterCurrentStep()).toBe(true);

      chat.endOperation();

      expect(chat.gracefulStop()).toBe(false);
      expect(chat.shouldStopAfterCurrentStep()).toBe(false);
      expect(chat.isOperationCancelled()).toBe(false);
    });

    it('graceful stop does not leak into a later plain send (no operation)', () => {
      // A graceful stop requested during a single stream (no multi-call
      // operation) is inert for a later send: beginOperation clears it.
      chat.requestGracefulStop();
      expect(chat.gracefulStop()).toBe(true);

      chat.beginOperation('continue');
      expect(chat.gracefulStop()).toBe(false);
    });

    it('chat-scoped Stop aborts THAT chat only and keeps it cancelled until its run ends', () => {
      const a = chat.beginChatOperation('chat-a', 'continue')!;
      const b = chat.beginChatOperation('chat-b', 'elaborate')!;
      expect(a.aborted).toBe(false);
      expect(b.aborted).toBe(false);

      chat.stopGeneration('chat-a');

      // The batch of chat-a saw ITS OWN signal abort …
      expect(a.aborted).toBe(true);
      // … while the other chat keeps running.
      expect(b.aborted).toBe(false);
      // The run is still alive (draining / cleaning up), so the chat stays
      // busy until its own endChatOperation() runs.
      expect(chat.isChatBusy('chat-a')).toBe(true);
      expect(chat.isChatBusy('chat-b')).toBe(true);

      chat.endChatOperation('chat-a');
      expect(chat.isChatBusy('chat-a')).toBe(false);
      expect(b.aborted).toBe(false); // the other chat's operation is untouched
    });

    it('a Stop of the single running chat operation satisfies the between-step guard', () => {
      const signal = chat.beginChatOperation('chat-a', 'continue')!;
      chat.stopGeneration('chat-a');

      expect(signal.aborted).toBe(true);
      expect(chat.isOperationCancelled()).toBe(true);
      expect(chat.shouldStopAfterCurrentStep()).toBe(true);
      expect(chat.gracefulStop()).toBe(false);
    });
  });
});
