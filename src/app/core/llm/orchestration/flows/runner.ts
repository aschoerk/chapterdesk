import { Injectable, inject } from '@angular/core';
import { ChatService } from '../../../chat/chat.service';
import type { ChatNode } from '../../../../models/chat';
import { ModelRecencyService } from '../../../settings/model-recency.service';
import { LlmLogService } from '../../llm-log.service';
import type { RevealQueue } from '../../reveal-queue';
import { UsecaseContextFactory, type BuildContext } from '../context';
import { LlmOrchestratorService, type PrimitiveOptions } from '../orchestrator';
import type { EvalSlots, UsecaseContext, UsecaseKind } from '../types';
import { makeSlot } from '../slots';
import type { FlowEnv, FlowController, HeldRun } from './env';
import {
  sendBranch,
  sendInsert,
  sendRegenerate,
  sendRewrite,
  sendPrepend,
  sendElaborate,
  sendChapterDescriptions,
  sendStoryConcept,
  startSendElaborateHeld
} from './sends';
import {
  structureTitle,
  structureOverview,
  structureHeading,
  structureHeadings,
  languageCheck,
  rewriteSelection,
  nameIdentify
} from './structure';

const FLOW_CONTROLLERS: Partial<Record<UsecaseKind, FlowController>> = {
  'send-branch': sendBranch,
  'send-insert': sendInsert,
  'send-regenerate': sendRegenerate,
  'send-rewrite': sendRewrite,
  // Post-processing reuses the rewrite controller: it versions the answer's
  // text in place, keeping the following text attached. The controller picks
  // the `structure.postprocess` prompt for this use case.
  'send-postprocess': sendRewrite,
  'send-prepend': sendPrepend,
  'send-elaborate': sendElaborate,
  'send-chapter-descriptions': sendChapterDescriptions,
  'send-story-concept': sendStoryConcept,
  'structure-title': structureTitle,
  'structure-overview': structureOverview,
  'structure-heading': structureHeading,
  'structure-headings': structureHeadings,
  'language-check': languageCheck,
  'rewrite-selection': rewriteSelection,
  'name-identify': nameIdentify
};

export function isFlowUsecase(usecase: UsecaseKind): boolean {
  return !!FLOW_CONTROLLERS[usecase];
}

export function flowControllerFor(usecase: UsecaseKind): FlowController {
  const c = FLOW_CONTROLLERS[usecase];
  if (!c) throw new Error(`No flow controller for ${usecase}`);
  return c;
}

/** Top-level entry for structural text-send flows. */
@Injectable({ providedIn: 'root' })
export class LlmFlowRunner {
  private readonly factory = inject(UsecaseContextFactory);
  private readonly orch = inject(LlmOrchestratorService);
  private readonly chatService = inject(ChatService);
  private readonly llmLog = inject(LlmLogService);
  private readonly modelRecency = inject(ModelRecencyService);

  /**
   * The node whose recorded model steers the request.
   *
   * Regenerate re-answers the ORIGINAL prompt, so the PROMPT node owns the
   * model: `modelId` on the answer only says which model produced it and may
   * have been changed meanwhile (a rewrite in place with another model, an
   * earlier regenerate, an adopted sibling answer) — the prompt keeps the
   * model the user sent it with. Everything else resolves from the context
   * node as before.
   */
  private writeModelNode(cx: UsecaseContext): ChatNode {
    if (cx.usecase !== 'send-regenerate' || !cx.node.parentId) return cx.node;
    const question = this.chatService.nodes().find(n => n.id === cx.node.parentId);
    return question?.role === 'user' ? question : cx.node;
  }

  async run(build: BuildContext, opts: { signal?: AbortSignal; onChunk?: PrimitiveOptions['onChunk'] } = {}): Promise<EvalSlots> {
    const cx = this.factory.buildContext(build);
    // Topic-scoped prompt versions apply to the request's chat.
    this.factory.setPromptTopic(this.factory.topicIdForChat(cx.chat));
    // An explicit model override (e.g. a model chosen in a dialog) wins over
    // the node's own model — see `send-elaborate`.
    const write = this.factory.resolveWriteModel(
      this.writeModelNode(cx), build.vars.modelId, build.vars.providerId
    );
    if (!write || !this.factory.providerFor(write.model)) {
      return { error: makeSlot('error', 'http', 'No writing model is enabled.', {}) };
    }
    this.modelRecency.remember(write.model.modelId);
    const textExtras = await this.factory.resolveTextExtras(write.model, cx.chat);
    const env: FlowEnv = {
      cx,
      factory: this.factory,
      orch: this.orch,
      write,
      textExtras,
      signal: opts.signal,
      onChunk: opts.onChunk,
      chatService: this.chatService,
      llmLog: this.llmLog
    };
    return flowControllerFor(cx.usecase)(env);
  }

  /**
   * HELD variant for sequential flows (elaborate): the answer stream starts
   * immediately and the caller drives finalize/drain via the returned
   * {@link HeldRun}. Pass a SHARED {@link RevealQueue} (in `opts.queue`) to
   * pipeline a batch: the first answer becomes the live head, every later one
   * is background-buffered and revealed in order — while the caller's `drain`
   * on the current item keeps pacing its tail, the next prepared content's LLM
   * call runs in the background and the queue reveals it seamlessly.
   */
  async runHeld(build: BuildContext, opts: { signal?: AbortSignal; queue?: RevealQueue } = {}): Promise<HeldRun> {
    const cx = this.factory.buildContext(build);
    this.factory.setPromptTopic(this.factory.topicIdForChat(cx.chat));
    const write = this.factory.resolveWriteModel(cx.node, build.vars.modelId, build.vars.providerId);
    if (!write || !this.factory.providerFor(write.model)) {
      throw new Error('No writing model is enabled.');
    }
    this.modelRecency.remember(write.model.modelId);
    const textExtras = await this.factory.resolveTextExtras(write.model, cx.chat);
    const env: FlowEnv = {
      cx,
      factory: this.factory,
      orch: this.orch,
      write,
      textExtras,
      signal: opts.signal,
      chatService: this.chatService,
      llmLog: this.llmLog,
      queue: opts.queue
    };
    if (cx.usecase === 'send-elaborate') {
      return startSendElaborateHeld(env);
    }
    throw new Error(`No held flow for ${cx.usecase}`);
  }
}