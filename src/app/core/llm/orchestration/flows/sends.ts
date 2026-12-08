import { ChatMessage, ChatNode, type NodeAttachment } from '../../../../models/chat';
import { canGenerateImages } from '../../../../models/chat-config';
import type { NodeAttachmentLike } from '../context';
import type { LlmImagePart } from '../../llm-message';
import type { ParsedUsage } from '../../usage';
import type { LlmLogEntry } from '../../llm-log.service';
import { makeSlot, okSlot } from '../slots';
import type { EvalSlots, FlowResult } from '../types';
import {
  flowEmpty,
  imageOnlyAnswerContent,
  mergeAnswerAttachments,
  persistInterpretation,
  prepareTextSend,
  streamAnswerNode
} from './text-send';
import { startHeldAnswerStream, type HeldAnswerStreamDeps } from '../../held-answer-stream';
import { isChatLoreNode } from '../../../chat/chat-lore.service';
import {
  CHAPTER_PLAN_FORMAT_CONTRACT,
  STORY_CONCEPT_FORMAT_CONTRACT,
  STORY_CONCEPT_FORMAT_CONTRACT_OPEN,
  chapterListSection,
  chapterPlanRecord,
  isChapterPlanRecordAttachment,
  parseChapterPlan,
  parseStrictChapterPlan,
  type ChapterPlanAnchors,
} from '../../chapter-plan';
import type { FlowEnv, FlowController, HeldRun } from './env';

// ---------------------------------------------------------------------------
// Chapter-plan record upkeep
// ---------------------------------------------------------------------------

/** The flow's own parameter lines (never part of the editable prompt). */
const PLAN_COUNT_LINE = /^Number of chapters to plan:\s*(\d+)\s*$/m;
const PLAN_FIRST_LINE = /^First chapter number:\s*(\d+)\s*$/m;

/**
 * The dialog anchors of a chapter-description REQUEST, or null when the
 * direction was not produced by that flow. The two parameter lines are
 * appended by the flow itself, so they are a dependable marker (the editable
 * prompt text is irrelevant).
 */
function chapterPlanAnchors(question: ChatNode | null | undefined): ChapterPlanAnchors | null {
  const text = question?.content ?? '';
  const count = PLAN_COUNT_LINE.exec(text);
  if (!count) return null;
  const first = PLAN_FIRST_LINE.exec(text);
  // "Number of chapters to plan: 0" means "let the model decide": the count is
  // UNKNOWN (null), never clamped to 1. The story-concept flow writes this so
  // its plan record can be re-derived from the question on regenerate/rewrite.
  const countValue = Math.floor(Number(count[1]));
  return {
    chapterCount: Number.isFinite(countValue) && countValue > 0 ? countValue : null,
    firstChapter: Math.max(1, Math.floor(Number(first?.[1] ?? 1) || 1)),
  };
}

/**
 * Keep the machine-readable `chapter-plan.json` record of an answer in sync
 * with its visible list.
 *
 * The record lives ONLY on the answer node, so any path that re-streams that
 * answer used to DROP it: a regenerated chapter-description answer (e.g. the
 * first attempt came back empty and the user pressed Regenerate) then had a
 * perfect readable list but no plan, and the Elaborate dialog silently
 * ignored it — "the second outline in the chat is not recognized". A rewrite
 * in place is worse: it PRESERVES the old attachments, so the stale record of
 * the OLD list stayed on the NEW text.
 *
 * Anchors come from the question, so nothing has to be remembered between
 * runs. A no-op for every non-plan send. Never throws: the visible list is the
 * deliverable, a failed record must not fail it.
 */
async function syncChapterPlanRecord(
  env: FlowEnv,
  chatId: string,
  question: ChatNode | null | undefined,
  answerNodeId: string,
  text: string,
): Promise<void> {
  const anchors = chapterPlanAnchors(question);
  if (!anchors) return;
  try {
    // A story-concept answer carries the concept prose ABOVE the chapter list;
    // only the section behind the `CHAPTER LIST` marker belongs to the plan.
    // Pure chapter-description lists pass through unchanged.
    const listText = chapterListSection(text);
    const plan = parseStrictChapterPlan(listText, anchors) ?? parseChapterPlan(listText, anchors);
    const answer = env.chatService.nodes().find(n => n.id === answerNodeId);
    // A rewrite keeps the old attachments: drop the previous (now stale)
    // record, keep everything else, then store the freshly parsed plan.
    const kept = (answer?.attachments ?? []).filter(a => !isChapterPlanRecordAttachment(a));
    const hadRecord = kept.length !== (answer?.attachments ?? []).length;
    const attachments = plan.entries.length > 0
      ? [...kept, chapterPlanRecord(plan)]
      : kept;
    // Nothing to add and nothing stale to remove → leave the node alone.
    if (plan.entries.length === 0 && !hadRecord) return;
    await env.chatService.patchNode(chatId, answerNodeId, { attachments });
  } catch (err) {
    console.warn('[chapter-plan] could not store the parsed plan', err);
  }
}

// ---------------------------------------------------------------------------
// send-branch — new sibling question + streamed answer
// ---------------------------------------------------------------------------
const sendBranch: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const content = env.cx.vars.content ?? node.content ?? '';
  const carried = carryAttachments(node.attachments ?? [], env.cx.vars.attachments);

  // Legacy rule: branching a QUESTION creates a sibling under its parent;
  // branching an ANSWER creates a child question under the answer. Lore nodes
  // branch like questions (a sibling direction beside the lore milestone).
  const newQuestion = (node.role === 'user' || node.role === 'lore')
    ? await env.chatService.branchQuestion(
        chatId, node.id, content, env.write.model.modelId, env.write.model.providerId, carried
      )
    : await env.chatService.addNode(chatId, {
        parentId: node.id,
        role: 'user',
        content,
        modelId: env.write.model.modelId,
        providerId: env.write.model.providerId,
        attachments: carried as ChatNode['attachments']
      });
  env.chatService.setActiveChild(newQuestion.parentId, newQuestion.id);

  // Current chat-lore: materialize a lore node in front of the new direction.
  await env.chatService.ensureLoreNodeBefore(chatId, newQuestion.id);

  const prep = await prepareTextSend(env, chatId, newQuestion, { content, attachments: carried });
  await persistInterpretation(env, chatId, newQuestion, prep);
  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, newQuestion.id, prep.messages);
  return flowResult(slots, {
    questionNodeId: newQuestion.id,
    answerNodeId,
    activateId: newQuestion.id,
    branchNodeId: newQuestion.id
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-insert — new sibling question + answer that adopts the old siblings
// ---------------------------------------------------------------------------
const sendInsert: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const parentId = node.parentId ?? null;
  const content = env.cx.vars.content ?? node.content ?? '';
  const carried = carryAttachments(node.attachments ?? [], env.cx.vars.attachments);

  const newQuestion = await env.chatService.branchQuestion(
    chatId, node.id, content, env.write.model.modelId, env.write.model.providerId, carried
  );
  // Switch the active path to the new question IMMEDIATELY (mirroring
  // send-branch) so the streamed answer paints LIVE while it fills in. With
  // the switch deferred to the end, the new nodes stay off the active path
  // (the tree only renders the active path): the user sees neither the
  // streaming answer nor — from their side — the editor closing.
  env.chatService.setActiveChild(parentId, newQuestion.id);

  const adoptNodeIds = env.chatService.nodes()
    .filter(n => n.chatId === chatId && (n.parentId ?? null) === parentId && n.id !== newQuestion.id)
    .map(n => n.id);

  // Current chat-lore: materialize a lore node in front of the new direction.
  await env.chatService.ensureLoreNodeBefore(chatId, newQuestion.id);

  const prep = await prepareTextSend(env, chatId, newQuestion, { content, attachments: carried });
  await persistInterpretation(env, chatId, newQuestion, prep);
  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, newQuestion.id, prep.messages, { adoptNodeIds });

  // Show the adopted (old) sibling chain under the fresh answer.
  const firstAdopt = adoptNodeIds.includes(node.id) ? node.id : adoptNodeIds[0];
  if (firstAdopt) env.chatService.setActiveChild(answerNodeId, firstAdopt);

  return flowResult(slots, {
    questionNodeId: newQuestion.id,
    answerNodeId,
    activateId: newQuestion.id,
    branchNodeId: newQuestion.id
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-regenerate — delete the answer (+ subtree), re-stream under the question
// ---------------------------------------------------------------------------
const sendRegenerate: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const question = parentQuestion(env, node);
  if (!question) {
    return { error: makeSlot('error', 'http', 'No question node to regenerate.', {}) };
  }

  // Chapter-plan / story-concept requests are DESIGN tasks sent without the
  // chat-lore (see `sendChapterDescriptions` / `sendStoryConcept`), so their
  // regeneration must not suddenly re-ship the canon either.
  const skipLore = chapterPlanAnchors(question) !== null;
  if (!skipLore) {
    // Current chat-lore: the direction being regenerated sits behind a lore
    // node that was deactivated after its first send — (re-)arm it (clear its
    // excludeFromContext flag) BEFORE anything is deleted, so the re-sent
    // request carries the lore again.
    await env.chatService.ensureLoreNodeBefore(chatId, question.id);
  }

  await env.chatService.deleteNode(chatId, node.id);

  const prep = await prepareTextSend(env, chatId, question, {
    content: question.content,
    attachments: question.attachments,
    skipLore
  });
  await persistInterpretation(env, chatId, question, prep);
  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, question.id, prep.messages);
  // A regenerated chapter-description answer re-creates its plan record (the
  // old answer — and with it the record — was deleted above).
  await syncChapterPlanRecord(env, chatId, question, answerNodeId, slots.text?.value ?? '');
  return flowResult(slots, {
    questionNodeId: question.id,
    answerNodeId,
    activateId: question.id
  }, flowEmpty(slots));
};

/**
 * Compose the final user message of a REWRITE-IN-PLACE / POST-PROCESSING
 * request:
 *   – the configured `structure.rewriteInPlace` (or, for the `send-postprocess`
 *     use case, `structure.postprocess`) instruction,
 *   – the additional specification / post-processing instruction from the
 *     dialog,
 *   – the current answer text (the content to rewrite / post-process; omitted
 *     when the user unchecked it),
 *   – the following text (when any and not unchecked), so the revised text
 *     keeps the later events consistent just like the original did.
 * The story history itself travels as normal messages (see `sendRewrite`).
 */
function rewriteInPlaceRequest(env: FlowEnv, answer: ChatNode): string {
  const postprocess = env.cx.usecase === 'send-postprocess';
  const specification = (env.cx.vars.specification ?? '').trim();
  const includeContent = env.cx.vars.includeContent !== false;
  const following = env.cx.vars.includeFollowing === false
    ? ''
    : (env.cx.vars.followingText ?? '').trim();
  const parts: string[] = [
    postprocess ? env.factory.postprocessInstruction() : env.factory.rewriteInPlaceInstruction()
  ];
  parts.push(`${postprocess ? 'Post-processing instruction' : 'Additional specification'}:\n${
    specification || '(none — apply only the general rules above)'
  }`);
  if (includeContent) {
    parts.push(`${postprocess ? 'Content to post-process' : 'Content to rewrite'}:\n${
      (answer.content ?? '').trim()
    }`);
  }
  if (following) {
    parts.push(postprocess
      ? `Following text the post-processed text must stay consistent with:\n${following}`
      : `Following text the rewrite must stay consistent with:\n${following}`);
  }
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------------
// send-rewrite — replace ONLY the answer (keep following text) by a NEW
// VERSION of it, re-stream
//
// Two modes:
//  1. LEGACY / regenerate-in-place: re-answer the ORIGINAL question. An edited
//     `vars.content` becomes a new version of the question first.
//  2. REWRITE-IN-PLACE (new dialog): `vars.specification` is present. The
//     CURRENT answer text is attached to the configured
//     `structure.rewriteInPlace` prompt together with the additional
//     specification and the following text, so the model rewrites the existing
//     content instead of answering the question again. The history is sent as
//     such (messages up to the original question).
//     For the `send-postprocess` use case the same mode runs with the
//     `structure.postprocess` prompt and the post-processing instruction.
// ---------------------------------------------------------------------------
const sendRewrite: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  // The ORIGINAL PROMPT: the first user message in the answer's visible
  // history. The direct parent is not always the direction that produced the
  // answer — a chapter can sit under a structural heading or materialized
  // lore — so the whole ancestor chain is searched.
  let question = env.chatService.firstUserPromptAbove(node.id) ?? null;
  if (!question) {
    return { error: makeSlot('error', 'http', 'No question node to rewrite.', {}) };
  }

  // `specification` is set (possibly empty) by the rewrite-in-place dialog. Its
  // PRESENCE switches to text-rewrite mode; a bare regenerate keeps re-sending
  // the original question.
  const rewriteText = typeof env.cx.vars.specification === 'string';

  // OPTIONAL prompt override (regenerate-in-place mode): the user adapts the
  // original direction before the answer is re-generated. The edited text is
  // persisted as a NEW VERSION of the question (the answer's subtree is
  // adopted onto it) and the fresh answer hangs under that version.
  const edited = !rewriteText && typeof env.cx.vars.content === 'string'
    ? env.cx.vars.content.trim()
    : '';
  if (edited && edited !== (question.content ?? '').trim()) {
    question = await env.chatService.editUser(
      chatId, question.id, edited, question.attachments ?? []
    );
  }

  // The fresh answer replaces THIS node in place: under a structural heading
  // it hangs there again, not under the (grand)parent prompt. Read the parent
  // AFTER the edit — editing the prompt adopts its subtree onto the new
  // version, so the answer's parent may just have changed.
  const placementParentId = env.chatService.nodes()
    .find(n => n.id === node.id)?.parentId ?? null;

  // Chapter-plan / story-concept requests are DESIGN tasks sent without the
  // chat-lore — their rewrite must stay lore-free as well.
  const skipLore = chapterPlanAnchors(question) !== null;
  if (!skipLore) {
    // Current chat-lore: the direction being rewritten in place sits behind a
    // lore node deactivated after its first send — (re-)arm it (clear its
    // excludeFromContext flag) BEFORE anything is re-sent, so the request
    // carries the lore again.
    await env.chatService.ensureLoreNodeBefore(chatId, question.id);
  }

  // The answer being rewritten is NOT deleted: the streamed text becomes a NEW
  // VERSION of it (`versionFromAnswerId`), so the ORIGINAL answer is kept as a
  // retired prior version — it stays comparable / restorable in Prior versions
  // while the following text is adopted onto the new version.
  const adoptNodeIds = env.chatService.getChildren(node.id).map(c => c.id);
  // Rewrite in place preserves the OLD answer's attachments (e.g. previously
  // generated images) — they are merged onto the fresh answer so earlier
  // pictures stay available.
  const preservedAttachments = (node.attachments ?? []).slice();

  let messages: ChatMessage[];
  if (rewriteText) {
    // The history is "as such": normal text-only messages up to (and
    // including) the original question, with the topic system prompt. The
    // FINAL user message carries the configured rewrite instruction, the
    // additional specification, the content to rewrite and the following text.
    // The dialog can switch the history / content / following parts off.
    const includeHistory = env.cx.vars.includeHistory !== false;
    messages = includeHistory
      ? env.factory.buildSendMessagesEx({ chatId, nodeId: question.id, skipLore })
      : [];
    if (messages.length === 0) {
      // No history at all — keep at least the topic voice.
      const sys = env.factory.topicSystemPrompt(env.cx.chat);
      if (sys) messages.push({ role: 'system', content: sys });
    }
    messages.push({ role: 'user', content: rewriteInPlaceRequest(env, node) });
  } else {
    const prepared = await prepareTextSend(env, chatId, question, {
      content: question.content,
      attachments: question.attachments,
      skipLore
    });
    await persistInterpretation(env, chatId, question, prepared);
    messages = prepared.messages;
  }

  const { answerNodeId, slots } = await streamAnswerNode(
    env, chatId, question.id, messages,
    {
      preserveAttachments: preservedAttachments,
      parentNodeId: placementParentId,
      versionFromAnswerId: node.id
    }
  );
  // The preserved attachments include the plan record of the OLD list — the
  // rewritten text needs its own (or none), never the stale one.
  await syncChapterPlanRecord(env, chatId, question, answerNodeId, slots.text?.value ?? '');
  if (adoptNodeIds.length) env.chatService.setActiveChild(answerNodeId, adoptNodeIds[0]);
  return flowResult(slots, {
    questionNodeId: question.id,
    answerNodeId,
    activateId: question.id
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-prepend — director node + streamed result, adopting the current node
// ---------------------------------------------------------------------------
const sendPrepend: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const parentId = node.parentId ?? null;
  const directorText = (env.cx.vars.directorText ?? '').trim();
  const following = (env.cx.vars.followingText ?? '').trim();
  const prompt = [directorText, following].filter(Boolean).join('\n\n');
  if (!prompt.trim()) {
    return { error: makeSlot('error', 'http', 'No director text to prepend.', {}) };
  }

  const directorNode = await env.chatService.addNode(chatId, {
    parentId,
    role: 'user',
    content: directorText,
    modelId: env.write.model.modelId,
    providerId: env.write.model.providerId
  });
  env.chatService.setActiveChild(parentId, directorNode.id);

  // Current chat-lore: materialize a lore node in front of the director
  // direction.
  await env.chatService.ensureLoreNodeBefore(chatId, directorNode.id);

  // The final user message is the director + following chapters; history is
  // the text-only path up to the current node (images never re-sent).
  const messages = env.factory.buildSendMessagesEx({
    chatId,
    nodeId: directorNode.id,
    contentOverride: prompt
  });

  const { answerNodeId, slots } = await streamAnswerNode(
    env, chatId, directorNode.id, messages, { adoptNodeIds: [node.id] }
  );
  env.chatService.setActiveChild(parentId, directorNode.id);
  return flowResult(slots, {
    questionNodeId: directorNode.id,
    answerNodeId,
    directorNodeId: directorNode.id,
    activateId: answerNodeId
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-elaborate — one chapter elaboration appended under the anchor
// ---------------------------------------------------------------------------
const sendElaborate: FlowController = async env => {
  const anchor = env.cx.node;
  const chatId = env.cx.chat.id;
  const content = (env.cx.vars.content ?? '').trim();
  if (!content) {
    return { error: makeSlot('error', 'http', 'No elaborate prompt.', {}) };
  }
  const parentId = anchor?.id ?? null;

  // Reuse an empty user leaf draft under the anchor if one exists, else
  // create a fresh question (mirrors the legacy elaborate dialog).
  const { node: question } =
    await getOrCreateElaborateQuestion(env, chatId, parentId, content);

  // Current chat-lore: materialize a lore node in front of the elaborate
  // direction. `loreExtra` is the TEMPORARY chapter-plan slice for THIS
  // chapter (matching description + n following ones).
  await env.chatService.ensureLoreNodeBefore(chatId, question.id, env.cx.vars.loreExtra);

  // History = text-only path up to the question + topic system prompt; the
  // final user message is the rendered elaborate prompt.
  const messages = env.factory.buildSendMessagesEx({
    chatId,
    nodeId: question.id,
    contentOverride: content
  });

  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, question.id, messages);
  return flowResult(slots, {
    questionNodeId: question.id,
    answerNodeId,
    activateId: answerNodeId
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-elaborate (HELD) — the sequential elaborate pipeline. The question +
// lore + messages are prepared exactly like `sendElaborate`, but the answer
// stream is returned as a HeldRun: the caller finalizes each chapter the
// moment its LLM stops (so the NEXT chapter's context is complete) and drains
// its tail at pace while the next chapter streams in the background.
// ---------------------------------------------------------------------------
export async function startSendElaborateHeld(env: FlowEnv): Promise<HeldRun> {
  const anchor = env.cx.node;
  const chatId = env.cx.chat.id;
  const content = (env.cx.vars.content ?? '').trim();
  if (!content) {
    throw new Error('No elaborate prompt.');
  }

  // INSERT mode: the chapter is inserted BEFORE `insertBeforeNodeId` (the node
  // the dialog was opened on). Only the messages PRECEDING that node are sent,
  // and the node's whole following text is re-hung under the new answer — the
  // same placement the editor's Insert uses.
  const insertBeforeId = env.cx.vars.insertBeforeNodeId ?? null;
  const insertTarget = insertBeforeId
    ? env.chatService.nodes().find(n => n.id === insertBeforeId) ?? null
    : null;
  const insertMode = !!insertTarget;
  // In insert mode the new direction becomes a SIBLING of the target (under
  // the target's parent); in append mode it hangs under the anchor.
  const parentId = insertMode ? (insertTarget!.parentId ?? null) : (anchor?.id ?? null);

  // Reuse an empty user leaf draft under the anchor if one exists, else
  // create a fresh question (mirrors the legacy elaborate dialog).
  const { node: question, created: questionCreated } =
    await getOrCreateElaborateQuestion(env, chatId, parentId, content);

  // Current chat-lore: materialize a lore node in front of the elaborate
  // direction. `loreExtra` is the TEMPORARY chapter-plan slice for THIS
  // chapter (matching description + n following ones).
  await env.chatService.ensureLoreNodeBefore(chatId, question.id, env.cx.vars.loreExtra);

  // History = text-only path up to the question + topic system prompt; the
  // final user message is the rendered elaborate prompt. `historyOverrides`
  // carries the FULL text of the previous (still-revealing) chapter so the
  // next chapter's context is never truncated by the reveal clamp.
  //
  // In INSERT mode the question is a SIBLING of the target, so the path up to
  // it already stops BEFORE the target — only the preceding messages are sent.
  const messages = env.factory.buildSendMessagesEx({
    chatId,
    nodeId: question.id,
    contentOverride: content,
    overrides: env.cx.vars.historyOverrides
  });

  // The nodes that must be re-hung under the fresh answer: in insert mode the
  // target and every sibling that follows it (the whole following text). The
  // chat-lore node materialized in front of the new direction is NOT part of
  // the following text — it must stay where it is.
  const adoptNodeIds = insertMode
    ? env.chatService.getChildren(parentId)
        .filter(n => n.id !== question.id && !isChatLoreNode(n))
        .map(n => n.id)
    : undefined;

  const deps: HeldAnswerStreamDeps = {
    prefs: env.chatService.streamRevealPrefs(),
    createPlaceholderNode: async () => {
      const node = await env.chatService.addNode(chatId, {
        parentId: question.id,
        role: 'assistant',
        content: '',
        thinking: '',
        modelId: env.write.model.modelId,
        providerId: env.write.model.providerId
      });
      env.chatService.setActiveChild(question.id, node.id);
      return node.id;
    },
    setActiveChild: (p: string | null, c: string) => env.chatService.setActiveChild(p, c),
    startGeneration: (id: string) => env.chatService.startGeneration(id),
    paint: (nodeId: string, c: string, t: string) => env.chatService.updateNodes(list =>
      list.map(n => (n.id === nodeId ? { ...n, content: c, thinking: t } : n))),
    runCompletion: async ({ nodeId, signal, onChunk }: {
      nodeId: string;
      signal: AbortSignal;
      onChunk: (chunk: import('../../llm-sse').LlmChunk) => void;
    }) => env.orch.completion(env.cx, {
      model: env.write.model,
      provider: env.write.provider,
      messages,
      extras: env.textExtras,
      // Respect the model's / chat's configured streaming preference.
      stream: env.textExtras['stream'] !== false,
      // An image-GENERATION write model must be told to generate (modalities)
      // and gets the images-endpoint fallback tree.
      imageCapable: canGenerateImages(env.write.model)
    }, { expect: 'text', nodeId, onChunk, signal }),
    finalizeAnswer: async (opts: {
      placeholderId: string;
      finalContent: string;
      finalThinking: string;
      finalImages: LlmImagePart[];
      usage?: ParsedUsage;
      logEntry?: LlmLogEntry;
      adoptNodeIds?: string[];
      preserveAttachments?: NodeAttachment[];
    }) => {
      const questionNode = env.chatService.nodes().find(n => n.id === question.id);
      const chapterContent = imageOnlyAnswerContent(opts.finalContent, questionNode?.content, opts.finalImages);
      const attachments = mergeAnswerAttachments(opts.preserveAttachments, opts.finalImages);
      const versioned = await env.chatService.editAssistant(
        chatId, opts.placeholderId, chapterContent, attachments, opts.finalThinking, opts.usage
      );
      env.chatService.setActiveChild(question.id, versioned.id);
      if (opts.adoptNodeIds?.length) {
        await env.chatService.reparentNodes(chatId, opts.adoptNodeIds, versioned.id);
        // INSERT mode: continue the visible path into the re-hung following
        // text (the target first), so the story reads on after the insert.
        const firstAdopt = insertTarget && opts.adoptNodeIds.includes(insertTarget.id)
          ? insertTarget.id
          : opts.adoptNodeIds[0];
        if (firstAdopt) env.chatService.setActiveChild(versioned.id, firstAdopt);
      }
      return { id: versioned.id, content: chapterContent };
    },
    markSentOnceExcluded: () => env.chatService.markSentOnceExcluded(chatId, question.id),
    retargetLog: (entry: LlmLogEntry, nodeId: string) => env.llmLog.retargetNode(entry, nodeId),
    discardAnswer: async ({ placeholderId }) => {
      env.chatService.clearGeneration(placeholderId);
      await env.chatService.deleteNode(chatId, placeholderId);
    }
  };

  const stream = await startHeldAnswerStream(deps, {
    queue: env.queue,
    // A hard Stop aborts the OPERATION signal — forward it so a chapter whose
    // preparation (question/lore creation) was still running when Stop was
    // pressed never issues its LLM call.
    signal: env.signal,
    // INSERT mode: re-hang the target + its following text under the answer.
    adoptNodeIds
  });
  return {
    questionNodeId: question.id,
    placeholderNodeId: stream.placeholderNodeId,
    streamDone: stream.streamDone,
    get answerNodeId() {
      return stream.answerNodeId;
    },
    finalContent: () => stream.finalContent(),
    async finalize(signal?: AbortSignal): Promise<EvalSlots> {
      const answerNodeId = await stream.finalize(signal);
      const slots = await stream.streamDone;
      return flowResult(slots, {
        questionNodeId: question.id,
        answerNodeId,
        activateId: answerNodeId
      }, flowEmpty(slots));
    },
    drain: (signal?: AbortSignal) => stream.drain(signal),
    abort: () => stream.abort(),
    discard: async () => {
      // Roll the chapter back: its answer placeholder, the question it created
      // (or the composer leaf it filled) and the pending chat-lore node
      // materialized in front of it were never sent.
      await stream.discard();
      await rollbackElaborateStep(env, chatId, question, questionCreated);
    }
  };
}

/**
 * Undo a chapter step that never became the CURRENT one (it was prefetched in
 * the background and a Stop / "Finish & stop" ended the chain before it was
 * presented): delete the question it created and the pending chat-lore node
 * materialized in front of it, or empty a REUSED composer leaf again.
 */
async function rollbackElaborateStep(
  env: FlowEnv,
  chatId: string,
  question: ChatNode,
  created: boolean
): Promise<void> {
  const chatService = env.chatService;
  const node = chatService.nodes().find(n => n.id === question.id);
  if (!node) return;
  const parent = node.parentId
    ? chatService.nodes().find(n => n.id === node.parentId) ?? null
    : null;
  // The lore node was materialized for THIS send and never reached the model.
  const pendingLore = parent && isChatLoreNode(parent) && parent.excludeAfterSend
    ? parent
    : null;

  if (!created) {
    // A reused empty composer leaf: clear the direction again and move it back
    // in front of the (now discarded) lore node.
    await chatService.patchNode(chatId, question.id, {
      content: '',
      excludeFromContext: false,
      ...(pendingLore ? { parentId: pendingLore.parentId ?? null } : {})
    });
  } else {
    await chatService.deleteNode(chatId, question.id);
    await chatService.purgeBranch(chatId, question.id);
  }
  if (pendingLore) {
    await chatService.deleteNode(chatId, pendingLore.id);
    await chatService.purgeBranch(chatId, pendingLore.id);
  }
}

/** Reuse an empty user leaf under `parentId` if one exists, else create one. */
async function getOrCreateElaborateQuestion(
  env: FlowEnv,
  chatId: string,
  parentId: string | null,
  content: string
): Promise<{ node: ChatNode; created: boolean }> {
  const chatService = env.chatService;
  const children = chatService.getChildren(parentId);
  const draft = children.find(n =>
    n.role === 'user' &&
    !(n.content ?? '').trim() &&
    !(n.attachments?.length)
  );
  if (draft) {
    const saved = await chatService.persistQuestion(
      chatId, draft.id, content, undefined,
      env.write.model.modelId, env.write.model.providerId
    );
    chatService.setActiveChild(parentId, saved.id);
    // The elaborate prompt is an auto-generated meta-direction: it must have
    // been sent (it is/was the current question), but is excluded as history.
    await chatService.patchNode(chatId, saved.id, { excludeFromContext: true });
    return { node: saved, created: false };
  }
  const created = await chatService.addNode(chatId, {
    parentId,
    role: 'user',
    content,
    modelId: env.write.model.modelId,
    providerId: env.write.model.providerId,
    excludeFromContext: true
  });
  chatService.setActiveChild(parentId, created.id);
  return { node: created, created: true };
}

// ---------------------------------------------------------------------------
// send-chapter-descriptions — plan a chapter description list as ANOTHER
// branch (sibling question + streamed answer). The empty leaf question (where
// Continue lives) stays untouched; the branch request carries the parameters
// (chapter count, sentences per description, first chapter number, goal) and
// the FULL previous chat content arrives as history via buildSendMessagesEx.
// ---------------------------------------------------------------------------
const sendChapterDescriptions: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const count = Math.max(1, Math.floor(Number(env.cx.vars.chapterCount) || 1));
  const sentences = Math.max(1, Math.floor(Number(env.cx.vars.sentencesPerChapter) || 1));
  const first = Math.max(1, Math.floor(Number(env.cx.vars.firstChapter) || 1));
  const goal = (env.cx.vars.goal ?? '').trim();
  const instruction = env.factory.chapterDescriptionsInstruction();

  const lines: string[] = [instruction];
  lines.push(`Number of chapters to plan: ${count}`);
  lines.push(`Sentences per chapter description: ${sentences}`);
  lines.push(`First chapter number: ${first}`);
  if (goal) {
    lines.push('What the chapters are meant to achieve:');
    lines.push(goal);
  }
  // The FORMAT contract lives in the flow (not in the user-editable prompt) so
  // the text that produces the list and the parser that reads it cannot drift
  // apart. It still yields plain, readable prose.
  lines.push(CHAPTER_PLAN_FORMAT_CONTRACT);
  const request = lines.filter(Boolean).join('\n');

  // "Another branch to the first one": branch a NEW sibling question off the
  // current node (the empty leaf) — the previous chat content is the history,
  // the final user message is the chapter-description request. The request is
  // an auto-generated meta-direction: sent once (it is the current question),
  // excluded from history afterwards.
  const newQuestion = await env.chatService.branchQuestion(
    chatId, node.id, request, env.write.model.modelId, env.write.model.providerId, undefined
  );
  env.chatService.setActiveChild(newQuestion.parentId, newQuestion.id);
  await env.chatService.patchNode(chatId, newQuestion.id, { excludeFromContext: true });

  // NO chat-lore here: planning a chapter list is a design task and is done
  // from the story content alone — the lore must not shape the new outline.
  // (`skipLore` keeps even a pending lore node in the path out of the request.)
  const prep = await prepareTextSend(env, chatId, newQuestion, { content: request, skipLore: true });
  await persistInterpretation(env, chatId, newQuestion, prep);
  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, newQuestion.id, prep.messages);

  // Keep a MACHINE-READABLE copy of the plan next to the readable list, so a
  // later elaboration can inject "this chapter + n following" into the lore
  // without ever parsing the prose again. The record attachment is excluded
  // from the LLM context (see nodeToMessageContent).
  await syncChapterPlanRecord(env, chatId, newQuestion, answerNodeId, slots.text?.value ?? '');

  return flowResult(slots, {
    questionNodeId: newQuestion.id,
    answerNodeId,
    activateId: answerNodeId,
    branchNodeId: newQuestion.id
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// send-story-concept — design a story concept that ENDS in a chapter list.
// Like send-chapter-descriptions this is ANOTHER branch off the current node
// (the full previous chat content is the history), but the request starts from
// a free-form concept prompt, optionally includes personas as characters and a
// target story length, and lets the model decide the number of chapters when
// the dialog leaves it empty. The chapter list is what a later Elaborate run
// consumes (stored as the same `chapter-plan.json` record).
// ---------------------------------------------------------------------------
const sendStoryConcept: FlowController = async env => {
  const node = env.cx.node;
  const chatId = env.cx.chat.id;
  const conceptPrompt = (env.cx.vars.conceptPrompt ?? '').trim();
  const personas = env.cx.vars.conceptPersonas ?? [];
  const chapterCount = Math.max(0, Math.floor(Number(env.cx.vars.chapterCount) || 0));
  const first = Math.max(1, Math.floor(Number(env.cx.vars.firstChapter) || 1));
  const targetWords = Math.max(0, Math.floor(Number(env.cx.vars.targetWords) || 0));
  const instruction = env.factory.storyConceptInstruction();

  const lines: string[] = [instruction];
  if (conceptPrompt) {
    lines.push('The story idea the user wants to develop:');
    lines.push(conceptPrompt);
  }
  if (personas.length > 0) {
    lines.push('Characters that must appear in the concept and the chapter plan:');
    for (const persona of personas) {
      const detail = (persona.description ?? '').trim();
      lines.push(detail ? `- ${persona.name}: ${detail}` : `- ${persona.name}`);
    }
  }
  // Keep the same flow-owned parameter lines as the chapter-description flow
  // so the machine-readable plan record can be re-derived from the QUESTION on
  // regenerate / rewrite. `0` means "the model decides".
  lines.push(`Number of chapters to plan: ${chapterCount}`);
  if (chapterCount === 0) {
    lines.push('(0 means: let the story decide — plan as many chapters as the concept needs.)');
  }
  lines.push(`First chapter number: ${first}`);
  if (targetWords > 0) {
    lines.push(`Target length of the finished story: about ${targetWords} words.`);
  }
  lines.push(chapterCount > 0 ? STORY_CONCEPT_FORMAT_CONTRACT : STORY_CONCEPT_FORMAT_CONTRACT_OPEN);
  const request = lines.filter(Boolean).join('\n');

  const newQuestion = await env.chatService.branchQuestion(
    chatId, node.id, request, env.write.model.modelId, env.write.model.providerId, undefined
  );
  env.chatService.setActiveChild(newQuestion.parentId, newQuestion.id);
  await env.chatService.patchNode(chatId, newQuestion.id, { excludeFromContext: true });

  // NO chat-lore here: a story concept is designed fresh from the idea (and
  // the previous story content), never from the fixed canon.
  const prep = await prepareTextSend(env, chatId, newQuestion, { content: request, skipLore: true });
  await persistInterpretation(env, chatId, newQuestion, prep);
  const { answerNodeId, slots } = await streamAnswerNode(env, chatId, newQuestion.id, prep.messages);

  await syncChapterPlanRecord(env, chatId, newQuestion, answerNodeId, slots.text?.value ?? '');

  return flowResult(slots, {
    questionNodeId: newQuestion.id,
    answerNodeId,
    activateId: answerNodeId,
    branchNodeId: newQuestion.id
  }, flowEmpty(slots));
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function flowResult(slots: EvalSlots, r: Omit<FlowResult, 'empty'>, empty: boolean): EvalSlots {
  return { ...slots, flow: okSlot({ ...r, empty }, {}) };
}

/** Merge original attachments (with records) + draft images, deduped by dataUrl. */
function carryAttachments(
  original: NodeAttachmentLike[],
  draft?: NodeAttachmentLike[] | null
): NodeAttachmentLike[] {
  const seen = new Set<string>();
  const out: NodeAttachmentLike[] = [];
  for (const a of [...(original ?? []), ...(draft ?? [])]) {
    const key = a?.dataUrl || a?.id || a?.name || '';
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/** The user node a regenerate/rewrite re-answers (the parent of the answer). */
function parentQuestion(env: FlowEnv, node: ChatNode): ChatNode | null {
  return node.parentId
    ? env.chatService.nodes().find(n => n.id === node.parentId) ?? null
    : null;
}

export {
  sendBranch,
  sendInsert,
  sendRegenerate,
  sendRewrite,
  sendPrepend,
  sendElaborate,
  sendChapterDescriptions,
  sendStoryConcept
};