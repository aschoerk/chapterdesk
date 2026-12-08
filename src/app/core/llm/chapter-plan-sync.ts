import type { ChatNode, NodeAttachment } from '../../models/chat';
import {
  chapterListSection,
  chapterPlanRecord,
  isChapterPlanRecordAttachment,
  parseChapterPlan,
  parseStrictChapterPlan,
  readChapterPlan,
  type ChapterPlan,
  type ChapterPlanAnchors,
} from './chapter-plan';

/**
 * The minimal writer surface the sync needs. `ChatService` satisfies it, so
 * this module stays free of the chat service (and of Angular DI) and can be
 * used from the editor controller, the search service and the flows alike.
 */
export interface PlanRecordWriter {
  nodes(): ChatNode[];
  patchNode(
    chatId: string,
    nodeId: string,
    data: { attachments?: NodeAttachment[] },
  ): Promise<unknown>;
}

/**
 * Re-derive the `chapter-plan.json` record of a node from its (edited) text.
 *
 * Called after every path that rewrites a node's CONTENT outside the send
 * flows (inline editor, rewrite in place, find & replace, reader replace) —
 * those used to keep the STALE record of the old text, so the Elaborate
 * dialog kept using the pre-edit plan.
 *
 * Rules:
 *  - only acts when the node ALREADY carries a record — a normal chapter that
 *    merely contains an enumeration is never promoted to a plan;
 *  - no `chapterCount` anchor is passed on purpose: `parseChapterPlan` trims
 *    to that count, so adding/removing chapters in the editor must survive;
 *  - unparseable text keeps the stored record (an edit in progress must not
 *    destroy the plan) — removing it is an explicit action in the plan editor.
 *
 * Returns the stored plan, or null when nothing was written.
 */
export async function syncPlanRecord(
  writer: PlanRecordWriter,
  chatId: string,
  nodeId: string,
  text: string,
  anchors: ChapterPlanAnchors = {},
): Promise<ChapterPlan | null> {
  const node = writer.nodes().find((n) => n.id === nodeId);
  if (!node || !readChapterPlan(node)) return null;

  const section = chapterListSection(text);
  const parsed = parseStrictChapterPlan(section, anchors) ?? parseChapterPlan(section, anchors);
  if (parsed.entries.length === 0) return null;

  const plan: ChapterPlan = {
    ...parsed,
    firstChapter: anchors.firstChapter ?? parsed.entries[0].chapter,
    // The edited list is authoritative — never the old dialog parameter.
    chapterCount: parsed.entries.length,
  };
  const kept = (node.attachments ?? []).filter((a) => !isChapterPlanRecordAttachment(a));
  await writer.patchNode(chatId, nodeId, { attachments: [...kept, chapterPlanRecord(plan)] });
  return plan;
}
