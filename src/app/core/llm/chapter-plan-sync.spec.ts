import { describe, it, expect, vi } from 'vitest';
import type { ChatNode, NodeAttachment } from '../../models/chat';
import {
  chapterPlanRecord,
  isChapterPlanRecordAttachment,
  parseStrictChapterPlan,
  readChapterPlan,
} from './chapter-plan';
import { syncPlanRecord, type PlanRecordWriter } from './chapter-plan-sync';

function node(id: string, content: string, attachments: NodeAttachment[] = []): ChatNode {
  return {
    id, chatId: 'c1', parentId: null, role: 'assistant', content, attachments,
    createdAt: '2025-01-01T00:00:00Z',
  } as ChatNode;
}

function writer(nodes: ChatNode[]): PlanRecordWriter & { patchNode: ReturnType<typeof vi.fn> } {
  return {
    nodes: () => nodes,
    patchNode: vi.fn(async (_chatId: string, nodeId: string, data: { attachments?: NodeAttachment[] }) => {
      const n = nodes.find((x) => x.id === nodeId);
      if (n) n.attachments = data.attachments;
      return n;
    }),
  };
}

const PLAN = parseStrictChapterPlan(
  '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.',
  { firstChapter: 1, chapterCount: 2 },
)!;

describe('chapter-plan-sync — re-derive the record after a manual edit', () => {
  it('replaces the record from the edited text', async () => {
    const n = node('a1', '1. The Gate — Mara finds the key.\n\n2. The Road — They leave before dawn.',
      [chapterPlanRecord(PLAN)]);
    const w = writer([n]);

    const plan = await syncPlanRecord(w, 'c1', 'a1',
      '1. The Gate — Mara finds the key.\n\n2. The Road — They leave at noon.\n\n3. The Ledger — A creditor is named.');

    expect(w.patchNode).toHaveBeenCalledTimes(1);
    expect(plan?.entries).toHaveLength(3);
    expect(plan?.entries[1].text).toContain('at noon');
    // The edited count is authoritative (no stale chapterCount trimming).
    expect(plan?.chapterCount).toBe(3);
    const stored = readChapterPlan(n)!;
    expect(stored.entries).toHaveLength(3);
    // Exactly ONE record remains.
    expect((n.attachments ?? []).filter(isChapterPlanRecordAttachment)).toHaveLength(1);
  });

  it('keeps other attachments', async () => {
    const other: NodeAttachment = {
      id: 'x', name: 'notes.txt', mimeType: 'text/plain', size: 1, dataUrl: 'data:text/plain,hi',
    };
    const n = node('a1', '1. A — x\n\n2. B — y', [other, chapterPlanRecord(PLAN)]);
    const w = writer([n]);
    await syncPlanRecord(w, 'c1', 'a1', '1. A — x\n\n2. B — y\n\n3. C — z');
    expect((n.attachments ?? []).map((a) => a.name)).toEqual(['notes.txt', 'chapter-plan.json']);
  });

  it('does nothing for a node without a record (never promotes a chapter)', async () => {
    const n = node('a1', '1. A — x\n\n2. B — y', []);
    const w = writer([n]);
    expect(await syncPlanRecord(w, 'c1', 'a1', '1. A — x\n\n2. B — y')).toBeNull();
    expect(w.patchNode).not.toHaveBeenCalled();
  });

  it('keeps the stored record when the edited text no longer parses', async () => {
    const n = node('a1', '1. A — x\n\n2. B — y', [chapterPlanRecord(PLAN)]);
    const w = writer([n]);
    expect(await syncPlanRecord(w, 'c1', 'a1', 'just some prose now')).toBeNull();
    expect(w.patchNode).not.toHaveBeenCalled();
    expect(readChapterPlan(n)?.entries).toHaveLength(2);
  });

  it('ignores an unknown node', async () => {
    const w = writer([]);
    expect(await syncPlanRecord(w, 'c1', 'missing', '1. A — x')).toBeNull();
    expect(w.patchNode).not.toHaveBeenCalled();
  });

  it('keeps the story-concept prose above the CHAPTER LIST marker', async () => {
    const n = node('a1', 'concept\n\nCHAPTER LIST\n\n1. A — x\n\n2. B — y', [chapterPlanRecord(PLAN)]);
    const w = writer([n]);
    const plan = await syncPlanRecord(w, 'c1', 'a1',
      'concept\n\nCHAPTER LIST\n\n1. A — x\n\n2. B — y\n\n3. C — z');
    expect(plan?.entries).toHaveLength(3);
  });
});
