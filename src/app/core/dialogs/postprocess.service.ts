import { Injectable, computed, inject, signal } from '@angular/core';
import { Chat, ChatNode } from '../../models/chat';
import type { GenerationTaskKind } from '../../models/generation-task';
import { ChatService } from '../chat/chat.service';
import { I18nService } from '../i18n/i18n.service';
import { LlmFlowRunner } from '../llm/orchestration';
import { estimateContentTokens, PREPEND_MAX_TOKENS } from '../llm/llm-message';
import { GenerationSettingsService } from '../settings/generation-settings.service';
import { SettingsService } from '../settings/settings.service';
import { ToastService } from '../toast/toast.service';
import { PostprocessDialogService, type PostprocessResult } from './postprocess-dialog.service';

/**
 * Per-chat post-processing configuration (instruction + model), stored per
 * browser keyed by chat id — the same approach the Elaborate dialog uses for
 * its per-story state. A chat WITHOUT a stored override inherits the GLOBAL
 * configuration from Settings → Generation tasks (task `postprocess`).
 */
export const POSTPROCESS_CHAT_KEY = 'chat-client.postprocess.byChatId';

/** The generation-task kind that carries the GLOBAL post-processing config. */
export const POSTPROCESS_TASK: GenerationTaskKind = 'postprocess';

/**
 * localStorage key of the STEP post-processing switch. It is shown beside the
 * Elaborate button (toolbar), in the Elaborate dialog and at the composer's
 * batch controls; it is remembered, so it is set ONCE and then applies to
 * every finished elaborate / continue / multiple-characters STEP.
 */
export const POSTPROCESS_STEP_KEY = 'chat.postprocess.step.v1';

/** Instruction + model of ONE post-processing scope. */
export interface PostprocessConfig {
  instruction: string;
  modelId: string;
  providerId: string;
}

const EMPTY_CONFIG: PostprocessConfig = { instruction: '', modelId: '', providerId: '' };

/**
 * Owns STEP POST-PROCESSING: every finished batch step (elaborate chapter,
 * continue / multiple-characters repetition) is revised IMMEDIATELY after it
 * was written, while the switch is on. The instruction + model are set once in
 * the dialog; afterwards the switch is all that is needed.
 *
 * The switch is NOT a batch pass: nothing runs at the end of the batch, and no
 * "last batch" target is remembered. Each step is revised on its own, right
 * before the next step is started — so the chain continues from the revised
 * text.
 *
 * The dialog can also revise ONE chapter on demand (assistant context menu).
 *
 * The flow is the `send-rewrite` text mode with the `structure.postprocess`
 * prompt: the chapter is versioned IN PLACE (the old text stays available as a
 * prior version) and its following text is re-adopted, so nothing is lost.
 */
@Injectable({ providedIn: 'root' })
export class PostprocessService {
  private readonly dialog = inject(PostprocessDialogService);
  private readonly chatService = inject(ChatService);
  private readonly flowRunner = inject(LlmFlowRunner);
  private readonly settings = inject(SettingsService);
  private readonly generation = inject(GenerationSettingsService);
  private readonly toast = inject(ToastService);
  private readonly i18n = inject(I18nService);

  /** Per-chat overrides (chat id → instruction + model). */
  private readonly chatConfigs = signal<Record<string, PostprocessConfig>>(this.readChatConfigs());

  /**
   * The STEP switch: on = every finished batch step is revised immediately
   * (elaborate chapter, continue / multiple-characters repetition). Shown
   * beside Elaborate, in the Elaborate dialog and at the composer's batch
   * controls; remembered, so it is set ONCE. OFF by default.
   */
  readonly stepActive = signal<boolean>(this.readStep());

  /** The effective instruction of the CURRENT chat (per chat → Settings). */
  readonly instruction = computed(() => this.resolvedConfig().instruction);

  /** The config saved FOR one chat, or null when that chat has no override. */
  chatConfig(chatId: string | null | undefined): PostprocessConfig | null {
    return chatId ? this.chatConfigs()[chatId] ?? null : null;
  }

  /** The GLOBAL config from Settings → Generation tasks (may be empty). */
  globalConfig(): PostprocessConfig {
    const task = this.generation.get(POSTPROCESS_TASK);
    return {
      instruction: (task.prompt ?? '').trim(),
      modelId: task.modelId ?? '',
      providerId: task.providerId ?? '',
    };
  }

  /** Resolved per FIELD: a per-chat value wins, otherwise the global one. */
  resolvedConfig(
    chatId: string | null | undefined = this.chatService.currentChatId(),
  ): PostprocessConfig {
    const chat = this.chatConfig(chatId) ?? EMPTY_CONFIG;
    const global = this.globalConfig();
    return {
      instruction: chat.instruction.trim() || global.instruction,
      modelId: chat.modelId || global.modelId,
      providerId: chat.providerId || global.providerId,
    };
  }

  /** The instruction that will actually be sent for this chat ('' = none). */
  instructionFor(chatId?: string | null): string {
    return this.resolvedConfig(chatId).instruction.trim();
  }

  /** True when an instruction is available (per chat or from Settings). */
  stepAvailable(chatId?: string | null): boolean {
    return this.instructionFor(chatId).length > 0;
  }

  /** True while finished steps must be revised. */
  autoEnabled(chatId?: string | null): boolean {
    return this.stepActive() && this.stepAvailable(chatId);
  }

  /** Set the step switch (persisted). */
  setStepActive(enabled: boolean): void {
    this.stepActive.set(enabled);
    try {
      localStorage.setItem(POSTPROCESS_STEP_KEY, enabled ? '1' : '0');
    } catch {
      /* best-effort — memory is non-fatal */
    }
  }

  /**
   * Flip the step switch. Switching ON ALWAYS shows the dialog first — with a
   * remembered instruction it is seeded so it can be reviewed/changed, without
   * one it has to be entered. Nothing is revised by the dialog itself; a
   * cancelled dialog leaves the switch off.
   */
  async toggleStep(): Promise<void> {
    if (this.stepActive()) {
      this.setStepActive(false);
      return;
    }
    await this.enableWithDialog();
  }

  /**
   * Switch the step pass ON — ALWAYS through the dialog (settings only, no
   * revision runs). Resolves true when the switch is now on.
   */
  async enableWithDialog(): Promise<boolean> {
    const saved = await this.openInstruction();
    if (!saved) return false;
    this.setStepActive(true);
    return true;
  }

  /**
   * Edit the post-processing settings (instruction + model) WITHOUT running
   * anything and WITHOUT touching the switch — also when a configuration was
   * already saved. Resolves true when the user confirmed.
   */
  async editSettings(): Promise<boolean> {
    return this.openInstruction();
  }

  /**
   * Open the dialog ONLY to set the instruction + model (nothing is revised).
   * Resolves true when the user confirmed. Used by the step switch when no
   * instruction exists yet.
   */
  async openInstruction(): Promise<boolean> {
    const chatId = this.chatService.currentChatId();
    if (!chatId) return false;
    const result = await this.openDialog(0, false, chatId);
    return result != null;
  }

  /** Open the dialog for ONE assistant chapter (context-menu entry) and revise
   *  that chapter with the collected instruction. */
  async openForNode(node: ChatNode): Promise<void> {
    if (node.role !== 'assistant' || !(node.content ?? '').trim()) return;
    if (this.chatService.isGenerating(node.id)) return;
    const live = this.chatService.nodes().find(n => n.id === node.id) ?? node;
    if (!(live.content ?? '').trim()) return;
    const chatId = this.chatService.currentChatId();
    if (!chatId) return;
    if (this.chatService.isChatBusy(chatId)) {
      this.toast.error(this.i18n.t('node.busy'));
      return;
    }
    const result = await this.openDialog(1, false, chatId);
    if (result == null) return; // cancelled
    await this.runSingle(chatId, live, result);
  }

  // ------------------------------------------------------------------
  // Dialog
  // ------------------------------------------------------------------

  /**
   * Open the dialog seeded from the RESOLVED config of `chatId` (per chat →
   * Settings). `targetCount = 0` means "instruction only" — nothing is
   * revised. Returns the confirmed input, or null when cancelled (or when no
   * model exists).
   */
  private async openDialog(
    targetCount: number,
    batch: boolean,
    chatId: string,
  ): Promise<PostprocessResult | null> {
    const models = this.settings.enabledModels();
    if (models.length === 0) {
      this.toast.error(this.i18n.t('node.modelMissing'));
      return null;
    }
    const resolved = this.resolvedConfig(chatId);
    const chatOverride = this.chatConfig(chatId);
    const globalCfg = this.globalConfig();
    const preselected = models.find(
      m => resolved.modelId !== '' && (m.modelId === resolved.modelId || m.id === resolved.modelId),
    ) ?? models[0];

    const result = await this.dialog.open({
      models,
      modelId: preselected?.modelId ?? '',
      providerId: preselected?.providerId ?? '',
      instruction: resolved.instruction,
      // Where a change is SAVED: a story that already has its own config keeps
      // it; otherwise the global Settings value is the active one.
      scope: chatOverride || (!globalCfg.instruction && !globalCfg.modelId) ? 'chat' : 'global',
      targetCount,
      batch,
    });
    if (result == null) return null;
    this.saveConfig(chatId, result);
    return result;
  }

  /**
   * Persist a confirmed dialog result into the chosen scope: `global` writes
   * Settings → Generation tasks (and drops this chat's override so the story
   * follows the new default), `chat` writes this chat's override.
   */
  private saveConfig(chatId: string, result: PostprocessResult): void {
    const cfg: PostprocessConfig = {
      instruction: result.instruction.trim(),
      modelId: result.modelId,
      providerId: result.providerId,
    };
    if (result.scope === 'global') {
      this.generation.update(POSTPROCESS_TASK, {
        providerId: cfg.providerId,
        modelId: cfg.modelId,
        prompt: cfg.instruction,
      });
      this.chatConfigs.update(map => {
        const copy = { ...map };
        delete copy[chatId];
        return copy;
      });
      this.persistChatConfigs();
      return;
    }
    this.chatConfigs.update(map => ({ ...map, [chatId]: cfg }));
    this.persistChatConfigs();
  }

  /** Revise ONE chapter on demand with its own chat operation. */
  private async runSingle(
    chatId: string,
    node: ChatNode,
    result: PostprocessResult,
  ): Promise<void> {
    const opSignal = this.chatService.beginChatOperation(chatId, 'postprocess');
    if (!opSignal) {
      this.toast.error(this.i18n.t('node.busy'));
      return;
    }
    const chat = this.chatService.chats().find(c => c.id === chatId) ?? null;
    this.chatService.batchProgress.set({ current: 1, total: 1, unit: 'repetition' });
    try {
      const newId = await this.runOne(chat, node, {
        instruction: result.instruction.trim(),
        includeHistory: result.includeHistory,
        includeFollowing: result.includeFollowing,
        modelId: result.modelId,
        providerId: result.providerId,
      }, opSignal);
      if (newId) this.toast.info(this.i18n.t('node.postprocessDone', { count: 1 }));
    } catch (err: any) {
      if (!opSignal.aborted) {
        console.error(err);
        this.toast.error(this.i18n.t('node.failed', { error: err?.message || err }));
      }
    } finally {
      this.chatService.batchProgress.set(null);
      this.chatService.endChatOperation(chatId);
    }
  }

  /**
   * Revise ONE section through the `send-postprocess` flow and return the id of
   * the NEW version (null when nothing was produced).
   */
  private async runOne(
    chat: Chat | null,
    target: ChatNode,
    opts: {
      instruction: string;
      includeHistory: boolean;
      includeFollowing: boolean;
      modelId: string;
      providerId: string;
    },
    signal: AbortSignal,
  ): Promise<string | null> {
    // The following text is only computed (and sent) when "include following"
    // is on — both send-along boxes start OFF.
    const following = opts.includeFollowing
      ? this.followingAssistantContent(target.id)
      : '';
    const slots = await this.flowRunner.run(
      {
        chat: chat as Chat,
        node: target,
        usecase: 'send-postprocess',
        vars: {
          // `specification` selects the text-rewrite mode; the use case makes
          // the flow use the `structure.postprocess` prompt.
          specification: opts.instruction,
          includeHistory: opts.includeHistory,
          includeContent: true,
          includeFollowing: following !== '',
          followingText: following,
          ...(opts.modelId ? { modelId: opts.modelId } : {}),
          ...(opts.providerId ? { providerId: opts.providerId } : {}),
        },
      } as never,
      { signal },
    );
    return slots.flow?.value?.answerNodeId ?? null;
  }

  // ------------------------------------------------------------------
  // Automatic STEP post-processing
  // ------------------------------------------------------------------

  /**
   * Post-process ONE step that a batch just finished — called from inside the
   * batch loops (Elaborate chain, Continue / Multiple Characters batch)
   * IMMEDIATELY after that step was finalized, with the batch's OWN operation
   * signal, so no nested chat operation is begun.
   *
   * The automatic pass revises the section's own text only: no history and no
   * following text (the send-along boxes are a per-run dialog decision).
   * Returns the id of the NEW version, or null when nothing ran.
   *
   * Stop semantics are decided by the CALLER: a hard Stop (aborted signal) must
   * skip the call, a "Finish & stop" still post-processes the step that has
   * just been completed.
   */
  async postprocessStep(
    chatId: string,
    nodeId: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    const cfg = this.resolvedConfig(chatId);
    if (!cfg.instruction || signal.aborted) return null;
    const node = this.chatService.nodes().find(n => n.id === nodeId && n.isCurrent);
    if (!node || node.role !== 'assistant' || !(node.content ?? '').trim()) return null;
    const chat = this.chatService.chats().find(c => c.id === chatId) ?? null;
    const model = this.modelFor(cfg, node);
    try {
      // `await` is required here: a bare `return promise` would escape the
      // catch below and a failed revision would break the whole batch.
      return await this.runOne(chat, node, {
        instruction: cfg.instruction,
        includeHistory: false,
        includeFollowing: false,
        modelId: model?.modelId ?? '',
        providerId: model?.providerId ?? '',
      }, signal);
    } catch (err) {
      // A revision failure must never break the surrounding batch — the story
      // text itself is already saved. A Stop is handled by the batch loop.
      console.warn('[postprocess] per-step revision failed', err);
      return null;
    }
  }

  /** The model of a pass: the configured one when still enabled, else the
   *  section's own model, else the first enabled. */
  private modelFor(cfg: PostprocessConfig, node: ChatNode) {
    const models = this.settings.enabledModels();
    return models.find(m => cfg.modelId !== '' && (m.modelId === cfg.modelId || m.id === cfg.modelId))
      ?? models.find(m => !!node.modelId && (m.modelId === node.modelId || m.id === node.modelId))
      ?? models[0]
      ?? null;
  }

  /**
   * The concatenated text of the assistant sections that FOLLOW `nodeId` on
   * the active path — the revised text must stay consistent with them. Whole
   * sections are kept until the aggregate token estimate exceeds
   * `PREPEND_MAX_TOKENS`.
   */
  private followingAssistantContent(nodeId: string): string {
    const path = this.chatService.getActivePath();
    const start = path.findIndex(n => n.id === nodeId);
    if (start < 0) return '';
    const parts: string[] = [];
    let tokens = 0;
    for (let i = start + 1; i < path.length; i++) {
      const n = path[i];
      if (n.role !== 'assistant') continue;
      const text = (n.content ?? '').trim();
      if (!text) continue;
      const t = estimateContentTokens(text);
      if (parts.length > 0 && tokens + t > PREPEND_MAX_TOKENS) break;
      parts.push(text);
      tokens += t;
    }
    return parts.join('\n\n');
  }

  // ------------------------------------------------------------------
  // Remembered input (best-effort, never fatal)
  // ------------------------------------------------------------------

  private readChatConfigs(): Record<string, PostprocessConfig> {
    try {
      const raw = localStorage.getItem(POSTPROCESS_CHAT_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return {};
      const map: Record<string, PostprocessConfig> = {};
      for (const [chatId, value] of Object.entries(parsed)) {
        const entry = value as Partial<PostprocessConfig> | null;
        if (!entry || typeof entry !== 'object') continue;
        map[chatId] = {
          instruction: typeof entry.instruction === 'string' ? entry.instruction : '',
          modelId: typeof entry.modelId === 'string' ? entry.modelId : '',
          providerId: typeof entry.providerId === 'string' ? entry.providerId : '',
        };
      }
      return map;
    } catch {
      return {};
    }
  }

  private persistChatConfigs(): void {
    try {
      localStorage.setItem(POSTPROCESS_CHAT_KEY, JSON.stringify(this.chatConfigs()));
    } catch {
      /* best-effort — storage may be unavailable */
    }
  }

  private readStep(): boolean {
    try {
      return localStorage.getItem(POSTPROCESS_STEP_KEY) === '1';
    } catch {
      return false;
    }
  }

}
