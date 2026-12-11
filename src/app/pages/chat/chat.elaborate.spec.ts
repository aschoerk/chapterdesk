import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChatComponent } from './chat.component';
import { ChatService } from '../../core/chat/chat.service';
import { chapterPlanRecord, parseStrictChapterPlan } from '../../core/llm/chapter-plan';
import { isChatLoreNode } from '../../core/chat/chat-lore.service';
import { SettingsService } from '../../core/settings/settings.service';
import { GenerationSettingsService } from '../../core/settings/generation-settings.service';
import { ChatElaborateService } from '../../core/dialogs/chat-elaborate.service';
import { PostprocessService } from '../../core/dialogs/postprocess.service';
import { PromptDefaultsService } from '../../core/prompts/prompt-defaults.service';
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

  it('elaborates chapters first..last sequentially with the most recent answer model', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');

    await component.confirmElaborate();

    const nodes = chatService.nodes();
    const questions = nodes.filter(n =>
      n.role === 'user' && n.content?.startsWith('elaborate on chapter'));
    // the generic prompt leads with the chapter line; the rest is the
    // user-editable "structure.elaborate" template's expansion
    expect(questions.map(n => (n.content ?? '').split('\n')[0])).toEqual([
      'elaborate on chapter 1',
      'elaborate on chapter 2'
    ]);
    expect(questions[0].content).toContain('Expand chapter 1 in detail');

    // one LLM answer per question, chained head-to-tail. Answers are read via
    // getChildren (editAssistant VERSIONS the placeholder → only the current
    // node carries the content).
    const [q1, q2] = questions;
    const a1 = chatService.getChildren(q1.id).find(n => n.role === 'assistant')!;
    const a2 = chatService.getChildren(q2.id).find(n => n.role === 'assistant')!;
    expect(a1.content).toBe('Generated answer.');
    expect(a2.content).toBe('Generated answer.');
    expect(q2.parentId).toBe(a1.id); // chapter 2 continues from the chapter-1 answer

    expect(orch.completion).toHaveBeenCalledTimes(2);

    // the model of the most recent assistant answer drives every question
    expect(q1.modelId).toBe('alpha/model');
    expect(q1.providerId).toBe('prov-1');
    expect(q2.modelId).toBe('alpha/model');
    expect(a2.modelId).toBe('alpha/model');
  });

  it('sends a separate "complete the preceding chapter" direction when a chapter ends mid-sentence', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // Chapter 1 stops mid-sentence; the completion and chapter 2 are complete.
    const values = ['cut off mid', 'The chapter is now complete.', 'Chapter two is done.'];
    let call = 0;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      const value = values[Math.min(call, values.length - 1)];
      call++;
      opts?.onChunk?.({ content: value });
      return { text: { status: 'ok', value } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // The completion is its OWN user direction between the two chapters — it
    // is not appended to the next chapter's elaboration prompt.
    const directions = chatService.getActivePath()
      .filter(n => n.role === 'user')
      .map(n => (n.content ?? '').split('\n')[0])
      .filter(c => c.startsWith('elaborate on chapter') || c === 'complete the preceding chapter');
    expect(directions).toEqual([
      'elaborate on chapter 1',
      'complete the preceding chapter',
      'elaborate on chapter 2'
    ]);

    // One LLM call per direction (chapter 1, completion, chapter 2).
    expect(orch.completion).toHaveBeenCalledTimes(3);

    // Chapter 2 is chained under the completion answer, not under chapter 1.
    const completion = chatService.nodes()
      .find(n => n.role === 'user' && n.content === 'complete the preceding chapter')!;
    expect(completion).toBeDefined();
    const completionAnswer = chatService.getChildren(completion.id)
      .find(n => n.role === 'assistant')!;
    expect(completionAnswer.content).toBe('The chapter is now complete.');
    const chapter2 = chatService.nodes()
      .find(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter 2'))!;
    expect(chapter2.parentId).toBe(completionAnswer.id);
  });

  it('does NOT insert a "complete the preceding chapter" direction when the chapter ends with an emoji', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // Chapter 1 closes on an emoji — that counts as a finished chapter.
    const values = ['They rode into the sunset \u{1F307}', 'Chapter two is done.'];
    let call = 0;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      const value = values[Math.min(call, values.length - 1)];
      call++;
      opts?.onChunk?.({ content: value });
      return { text: { status: 'ok', value } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // Only the two chapters ran — no completion direction in between.
    expect(orch.completion).toHaveBeenCalledTimes(2);
    expect(chatService.nodes().some(
      n => n.role === 'user' && n.content === 'complete the preceding chapter'
    )).toBe(false);
    // Chapter 2 is chained directly under chapter 1's answer.
    const chapter1 = chatService.nodes()
      .find(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter 1'))!;
    const chapter1Answer = chatService.getChildren(chapter1.id)
      .find(n => n.role === 'assistant')!;
    const chapter2 = chatService.nodes()
      .find(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter 2'))!;
    expect(chapter2.parentId).toBe(chapter1Answer.id);
  });

  it('takes the completion direction from the editable "structure.completeChapter" template', async () => {
    await openElaborateStory();

    const pd = TestBed.inject(PromptDefaultsService);
    const realEffective = pd.effective.bind(pd);
    vi.spyOn(pd, 'effective').mockImplementation((id: string, topicId?: string | null) =>
      id === 'structure.completeChapter' ? 'finish writing the previous chapter' : realEffective(id, topicId)
    );

    const values = ['cut off mid', 'The chapter is now complete.', 'Chapter two is done.'];
    let call = 0;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      const value = values[Math.min(call, values.length - 1)];
      call++;
      opts?.onChunk?.({ content: value });
      return { text: { status: 'ok', value } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // The CUSTOM template text is what gets persisted as the direction…
    expect(chatService.nodes()
      .some(n => n.role === 'user' && n.content === 'finish writing the previous chapter')).toBe(true);
    // …and the built-in wording is not used at all.
    expect(chatService.nodes()
      .some(n => n.content === 'complete the preceding chapter')).toBe(false);
  });

  it('repeats the chapter completion when the completion answer is itself truncated (bounded)', async () => {
    await openElaborateStory();

    // The single allowed completion stays truncated → the sequence continues
    // with chapter 2 instead of looping.
    const values = ['cut off one', 'cut off two', 'Chapter two is done.'];
    let call = 0;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      const value = values[Math.min(call, values.length - 1)];
      call++;
      opts?.onChunk?.({ content: value });
      return { text: { status: 'ok', value } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // chapter 1 + 1 completion + chapter 2 = 3 calls (never an endless loop).
    expect(orch.completion).toHaveBeenCalledTimes(3);
    expect(MAX_COMPLETION_DIRECTIONS).toBe(1);
    const completions = chatService.nodes().filter(
      n => n.role === 'user' && n.content === 'complete the preceding chapter'
    );
    expect(completions).toHaveLength(1);
    // Chapter 2 still ran, chained under the (single) completion answer.
    const chapter2 = chatService.nodes()
      .find(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter 2'))!;
    expect(chapter2).toBeDefined();
    const completionAnswer = chatService.getChildren(completions[0].id)
      .find(n => n.role === 'assistant')!;
    expect(chapter2.parentId).toBe(completionAnswer.id);
  });

  it('adds exactly "plan chapters" descriptions to the lore of each elaboration', async () => {
    await openElaborateStory();
    // A generated chapter-description list with its machine-readable record.
    const plan = parseStrictChapterPlan(
      '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.\n3. The Ledger — A creditor is named.\n4. The Reckoning — The debt is called in.',
      { firstChapter: 1, chapterCount: 4 },
    )!;
    seedApi(api, {
      nodes: [{
        // The plan hangs BELOW the visible answer — only plans on the active
        // path may be offered (a plan on an abandoned branch must not be).
        id: 'plan1', chatId: 'chat-1', parentId: 'a0', role: 'assistant',
        content: '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.\n3. The Ledger — A creditor is named.\n4. The Reckoning — The debt is called in.',
        attachments: [chapterPlanRecord(plan)],
        createdAt: '2025-01-03T00:00:00Z',
      }],
    });
    await chatService.loadNodes('chat-1');
    chatService.setActiveChild('a0', 'plan1');
    await chatService.patchChatMeta('chat-1', { lore: 'Ashley is married.' });

    // The plan is detected and the option defaults to ON as soon as the
    // dialog opens (the service signal itself is untouched before that).
    expect(component.elaboratePlanCandidates().map(c => c.node.id)).toEqual(['plan1']);
    expect(component.elaborateUsePlan()).toBe(false);
    component.openElaborateDialog();
    expect(component.elaborateUsePlan()).toBe(true);
    // "3" means THREE descriptions in total (the elaborated chapter + 2 following).
    component.setPlanChapters(3);

    orch.completion.mockClear();
    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // Each elaboration got its own one-shot lore node carrying the slice.
    const loreNodes = chatService.nodes().filter(n => isChatLoreNode(n));
    expect(loreNodes).toHaveLength(2);
    expect(loreNodes[0].content).toContain('Ashley is married.');
    // Chapter 1 → exactly chapters 1..3 (NOT 4).
    expect(loreNodes[0].content).toContain('1. The Gate — Mara finds the key.');
    expect(loreNodes[0].content).toContain('2. The Road — They leave before dawn.');
    expect(loreNodes[0].content).toContain('3. The Ledger — A creditor is named.');
    expect(loreNodes[0].content).not.toContain('The Reckoning');
    // Chapter 2 must NOT contain chapter 1 any more, but reaches 2..4.
    expect(loreNodes[1].content).toContain('2. The Road — They leave before dawn.');
    expect(loreNodes[1].content).toContain('3. The Ledger — A creditor is named.');
    expect(loreNodes[1].content).toContain('4. The Reckoning — The debt is called in.');
    expect(loreNodes[1].content).not.toContain('The Gate');
    // …and the story lore itself was never modified.
    expect(chatService.chats().find(c => c.id === 'chat-1')?.lore).toBe('Ashley is married.');
  });

  it('defaults the chapter-plan lore option ON and remembers an explicit uncheck', async () => {
    await openElaborateStory();
    const plan = parseStrictChapterPlan(
      '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.',
      { firstChapter: 1, chapterCount: 2 },
    )!;
    seedApi(api, {
      nodes: [{
        // On the visible thread — plans on abandoned branches are not offered.
        id: 'plan1', chatId: 'chat-1', parentId: 'a0', role: 'assistant',
        content: '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.',
        attachments: [chapterPlanRecord(plan)],
        createdAt: '2025-01-03T00:00:00Z',
      }],
    });
    await chatService.loadNodes('chat-1');
    chatService.setActiveChild('a0', 'plan1');

    // A usable plan exists → the dialog opens with the option ON.
    component.openElaborateDialog();
    expect(component.elaborateUsePlan()).toBe(true);

    // An explicit uncheck is persisted and survives the next opening…
    component.elaborateUsePlan.set(false);
    component.elaborateFirst.set(1);
    component.elaborateLast.set(1);
    component.elaborateNames.set('');
    await component.confirmElaborate();
    component.openElaborateDialog();
    expect(component.elaborateUsePlan()).toBe(false);

    // …while a legacy state without the opt-out flag defaults to ON again.
    localStorage.setItem('chat-client.elaborate.byChatId', JSON.stringify({
      'chat-1': { lastChapter: 1, characters: '', hints: '', prefix: '', usePlan: false }
    }));
    component.openElaborateDialog();
    expect(component.elaborateUsePlan()).toBe(true);
  });

  it('clamps "plan chapters" to 1..50', async () => {
    await openElaborateStory();
    component.setPlanChapters(99);
    expect(component.elaboratePlanChapters()).toBe(50);
    component.setPlanChapters(-3);
    expect(component.elaboratePlanChapters()).toBe(1);
    component.setPlanChapters('abc' as unknown as number);
    expect(component.elaboratePlanChapters()).toBe(1);
  });

  it('the toolbar post-processing entry is a STEP switch, not a batch pass', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);

    // OFF by default, and nothing was ever revised at the END of the batch.
    expect(component.postprocessStep()).toBe(false);
    expect(component.postprocessStepActive()).toBe(false);

    // Switching it on without an instruction first enters the instruction.
    const dialogOpen = vi.spyOn(postprocess['dialog'], 'open').mockResolvedValue({
      instruction: 'Tighten.',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    } as never);
    component.togglePostprocessStep();
    await fixture.whenStable();

    expect(dialogOpen).toHaveBeenCalledTimes(1);
    expect(component.postprocessStepActive()).toBe(true);

    // A second click switches it straight off again.
    component.togglePostprocessStep();
    await fixture.whenStable();
    expect(component.postprocessStepActive()).toBe(false);
    expect(dialogOpen).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('the toolbar settings entry edits the post-processing config without starting a run', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);

    const dialogOpen = vi.spyOn(postprocess['dialog'], 'open').mockResolvedValue({
      instruction: 'Tighten.',
      scope: 'chat',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    } as never);

    await component.editPostprocessSettings();
    await fixture.whenStable();

    // Settings only: nothing is revised and the switch stays off.
    expect(dialogOpen).toHaveBeenCalledTimes(1);
    expect((dialogOpen.mock.calls[0][0] as { targetCount: number }).targetCount).toBe(0);
    expect(component.postprocessStep()).toBe(false);
    expect(postprocess.instruction()).toBe('Tighten.');

    // Switching on now ALSO shows the dialog (seeded with the saved config).
    await component.togglePostprocessStep();
    await fixture.whenStable();
    expect(dialogOpen).toHaveBeenCalledTimes(2);
    expect((dialogOpen.mock.calls[1][0] as { instruction: string }).instruction).toBe('Tighten.');
    expect(component.postprocessStepActive()).toBe(true);
    vi.restoreAllMocks();
  });

  it('keeps the next elaborated chapter ON THE ACTIVE PATH after a real post-processing pass', async () => {
    // REGRESSION: the revised chapter used to vanish from the active path
    // (tree / nav bar) after post-processing, so the NEXT chapter was written
    // into a node that no view showed. This drives the REAL send-postprocess
    // flow between the two elaborations.
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);
    TestBed.inject(GenerationSettingsService).update('postprocess', {
      providerId: 'prov-1',
      modelId: 'alpha/model',
      prompt: 'Tighten the prose.',
    });
    postprocess.setStepActive(true);
    expect(postprocess.autoEnabled()).toBe(true);

    orch.completion.mockClear();
    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // 1 elaboration + 1 revision + 1 elaboration + 1 revision.
    expect(orch.completion).toHaveBeenCalledTimes(4);

    const nodes = chatService.nodes();
    const questions = nodes.filter(
      n => n.role === 'user' && (n.content ?? '').startsWith('elaborate on chapter'),
    );
    expect(questions).toHaveLength(2);
    const [q1, q2] = questions.sort((a, b) => (a.content ?? '').localeCompare(b.content ?? ''));

    // The CURRENT answer of each chapter (the post-processed version).
    const answerOf = (questionId: string) => chatService.getChildren(questionId)
      .find(n => n.role === 'assistant' && n.isCurrent)!;
    const a1 = answerOf(q1.id);
    const a2 = answerOf(q2.id);
    expect(a1).toBeDefined();
    expect(a2).toBeDefined();
    // The revised chapter really is a NEW version of the written one.
    expect(a1.previousVersionId).toBeDefined();

    // Chapter 2 is anchored at the REVISED chapter 1 — not at its retired
    // version (that was the bug: the chapter became an invisible orphan).
    expect(q2.parentId).toBe(a1.id);

    // … and the whole chain is on the active path (tree + nav bar).
    const path = chatService.getActivePath();
    const ids = path.map(n => n.id);
    expect(ids.slice(0, 2)).toEqual(['q0', 'a0']);
    expect(ids).toContain(q1.id);
    expect(ids).toContain(a1.id);
    expect(ids).toContain(q2.id);
    expect(ids).toContain(a2.id);
    expect(ids.indexOf(a1.id)).toBeLessThan(ids.indexOf(q2.id));
    expect(ids.indexOf(q2.id)).toBeLessThan(ids.indexOf(a2.id));
    // Nothing retired may appear in the reading path.
    expect(path.every(n => n.isCurrent !== false)).toBe(true);

    postprocess.setStepActive(false);
  });

  it('post-processes every elaborated chapter when the per-step switch is on', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);
    vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
    const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

    orch.completion.mockClear();
    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    // Two chapters → two revision passes, each on a DISTINCT chapter answer.
    expect(step).toHaveBeenCalledTimes(2);
    const ids = step.mock.calls.map(c => c[1]);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      const n = chatService.nodes().find(x => x.id === id);
      expect(n?.role).toBe('assistant');
      expect(n?.content).toBe('Generated answer.');
    }
  });

  it('does not post-process elaborated chapters when the switch is off', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);
    // Default state: nothing remembered → the switch is OFF.
    expect(postprocess.autoEnabled()).toBe(false);
    const step = vi.spyOn(postprocess, 'postprocessStep');

    orch.completion.mockClear();
    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    expect(step).not.toHaveBeenCalled();
  });

  it('a "Finish & stop" still post-processes the chapter that just finished', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);
    vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
    const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

    // Press the real "Finish & stop" while chapter 1 streams: the chapter is
    // finished, saved AND revised; chapter 2 never starts.
    let once = false;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      opts?.onChunk?.({ content: 'Generated answer.' });
      if (!once) { once = true; chatService.requestGracefulStop(); }
      return { text: { status: 'ok', value: 'Generated answer.' } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    expect(step).toHaveBeenCalledTimes(1);
    const chapters = chatService.nodes().filter(
      n => n.role === 'user' && n.content?.startsWith('elaborate on chapter'),
    );
    expect(chapters).toHaveLength(1);
  });

  it('a hard Stop skips the post-processing of the chapter', async () => {
    await openElaborateStory();
    const postprocess = TestBed.inject(PostprocessService);
    vi.spyOn(postprocess, 'autoEnabled').mockReturnValue(true);
    const step = vi.spyOn(postprocess, 'postprocessStep').mockResolvedValue(null);

    let once = false;
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      opts?.onChunk?.({ content: 'Generated answer.' });
      if (!once) { once = true; chatService.stopGeneration('chat-1'); }
      return { text: { status: 'ok', value: 'Generated answer.' } };
    });

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    expect(step).not.toHaveBeenCalled();
  });

  it('offers a SECOND outline of the chat even when its plan record was lost', async () => {
    await openElaborateStory();
    const firstPlan = parseStrictChapterPlan(
      '1. The Decision — Julia watches her numbers stall.\n2. The Piercing Chair — Rick marks her tongue.',
      { firstChapter: 1, chapterCount: 2 },
    )!;
    // The second outline was generated by the flow, but its answer was
    // regenerated before the record was re-derived, so it carries NO record.
    const secondText = '20. The Double Frame — Marcus pulls Sasha into the shot.\n'
      + '21. The Paper Trail — Derek shows her the books.';
    seedApi(api, {
      nodes: [
        {
          id: 'plan1', chatId: 'chat-1', parentId: 'a0', role: 'assistant',
          content: '1. The Decision — Julia watches her numbers stall.\n'
            + '2. The Piercing Chair — Rick marks her tongue.',
          attachments: [chapterPlanRecord(firstPlan)],
          createdAt: '2025-01-03T00:00:00Z',
        },
        {
          id: 'plan2', chatId: 'chat-1', parentId: 'plan1', role: 'assistant',
          content: secondText,
          attachments: [],
          createdAt: '2025-01-04T00:00:00Z',
        },
      ],
    });
    await chatService.loadNodes('chat-1');
    chatService.setActiveChild('a0', 'plan1');
    chatService.setActiveChild('plan1', 'plan2');

    // BOTH outlines are offered (the record of the first one must not hide the
    // second), and the newest one wins by default.
    expect(component.elaboratePlanCandidates().map(c => c.node.id)).toEqual(['plan2', 'plan1']);
    component.openElaborateDialog();
    expect(component.elaborateUsePlan()).toBe(true);
    expect(component.elaborateActivePlanLabel()).toBe('20–21, 2');

    // Picking the OLDER outline still works.
    component.elaboratePlanNodeId.set('plan1');
    expect(component.elaborateActivePlanLabel()).toBe('1–2, 2');
  });

  it('migrates the legacy "following chapters" value (N following → N+1 total)', async () => {
    await openElaborateStory();
    localStorage.setItem('chat-client.elaborate.byChatId', JSON.stringify({
      'chat-1': { lastChapter: 1, characters: '', hints: '', prefix: '', planFollowing: 3 }
    }));
    component.openElaborateDialog();
    expect(component.elaboratePlanChapters()).toBe(4);
  });

  it('renders the plan count as a TOTAL-per-send field (min 1, default 2)', async () => {
    await openElaborateStory();
    const plan = parseStrictChapterPlan(
      '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.\n3. The Ledger — A creditor is named.',
      { firstChapter: 1, chapterCount: 3 },
    )!;
    seedApi(api, {
      nodes: [{
        // On the visible thread — plans on abandoned branches are not offered.
        id: 'plan1', chatId: 'chat-1', parentId: 'a0', role: 'assistant',
        content: '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.\n3. The Ledger — A creditor is named.',
        attachments: [chapterPlanRecord(plan)],
        createdAt: '2025-01-03T00:00:00Z',
      }],
    });
    await chatService.loadNodes('chat-1');
    chatService.setActiveChild('a0', 'plan1');
    component.openElaborateDialog();
    fixture.detectChanges();

    const input = fixture.nativeElement.querySelector(
      '.elaborate-plan-fields input[type="number"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    // 1 is the minimum: the elaborated chapter alone is a valid choice.
    expect(input.min).toBe('1');
    // Default: the elaborated chapter + the next one.
    expect(component.elaboratePlanChapters()).toBe(2);

    // Typing 3 means THREE descriptions (chapter + 2 following), not four.
    input.value = '3';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.elaboratePlanChapters()).toBe(3);
  });

  it('reports elaborate progress as current chapter → destination chapter', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // Gate every LLM call so the toolbar progress can be sampled WHILE a
    // chapter is generating.
    const gates: Array<() => void> = [];
    orch.completion.mockImplementation(async (
      _cx: unknown,
      _req: unknown,
      opts?: { onChunk?: (c: { content: string }) => void },
    ) => {
      opts?.onChunk?.({ content: 'Generated answer.' });
      await new Promise<void>(resolve => gates.push(resolve));
      return { text: { status: 'ok', value: 'Generated answer.' } };
    });
    const flush = async () => {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      for (let i = 0; i < 40; i++) await Promise.resolve();
    };

    component.elaborateFirst.set(1);
    component.elaborateLast.set(3);
    component.elaborateNames.set('');

    const run = component.confirmElaborate();

    // Chapter 1 is generating: current chapter 1, destination chapter 3.
    await flush();
    expect(gates).toHaveLength(1);
    expect(chatService.batchProgress()).toEqual({ current: 1, total: 3, unit: 'chapter' });

    // Chapter 2 is only prefetched in the background — the counter advances
    // once chapter 1 has fully revealed and chapter 2 is the presented one.
    gates.shift()!();
    await flush();
    expect(gates).toHaveLength(1);
    expect(chatService.batchProgress()).toEqual({ current: 2, total: 3, unit: 'chapter' });

    gates.shift()!();
    await flush();
    expect(gates).toHaveLength(1);
    expect(chatService.batchProgress()).toEqual({ current: 3, total: 3, unit: 'chapter' });

    gates.shift()!();
    await run;
    expect(chatService.batchProgress()).toBeNull();
  });

  it('anchors elaborate on the currently visible tree, not the most recent branch', async () => {
    // Branch A (visible): q0 → a1 → q2 → a2. Branch B (hidden): q0 → aAlt —
    // aAlt is the NEWEST assistant answer of the chat, but the user is
    // viewing branch A, so elaborate must hang under a2.
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q0', chatId: 'chat-1', parentId: null, role: 'user', content: 'Chapters', createdAt: '2025-01-01T00:00:00Z' },
        { id: 'a1', chatId: 'chat-1', parentId: 'q0', role: 'assistant', content: 'Old chapter text', modelId: 'alpha/model', providerId: 'prov-1', createdAt: '2025-01-02T00:00:00Z' },
        { id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Continue', createdAt: '2025-01-03T00:00:00Z' },
        { id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Visible chapter', modelId: 'alpha/model', providerId: 'prov-1', createdAt: '2025-01-04T00:00:00Z' },
        // newest assistant answer, but in a branch the user navigated away from
        { id: 'aAlt', chatId: 'chat-1', parentId: 'q0', role: 'assistant', content: 'Most recent, hidden branch', modelId: 'alpha/model', providerId: 'prov-1', createdAt: '2025-01-05T00:00:00Z' }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    // visible tree = branch A
    chatService.setActiveChild(null, 'q0');
    chatService.setActiveChild('q0', 'a1');
    chatService.setActiveChild('a1', 'q2');
    chatService.setActiveChild('q2', 'a2');
    orch.completion.mockClear();

    component.elaborateFirst.set(1);
    component.elaborateLast.set(1);
    component.elaborateNames.set('');
    await component.confirmElaborate();

    const question = chatService.nodes().find(n =>
      n.role === 'user' && n.content?.startsWith('elaborate on chapter'))!;
    expect(question.parentId).toBe('a2');      // visible tree anchor
    expect(question.parentId).not.toBe('aAlt'); // never the hidden newest branch
  });

  it('elaborates each chapter from the point of view of each named character', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    component.elaborateFirst.set(1);
    component.elaborateLast.set(1);
    component.elaborateNames.set(' Anna,Ben ');

    await component.confirmElaborate();

    // The character view template starts with the "Expand chapter …" line;
    // the per-character instruction is the second line; the first/follow-up
    // distinction is encoded via {{#if isFirst}} on the third line.
    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('Expand chapter'))
      .map(n => n.content ?? '');
    expect(questions.map(q => q.split('\n')[1])).toEqual([
      'Elaborate the chapter this time out of the view of Anna in first person.',
      'Elaborate the chapter this time out of the view of Ben in first person.'
    ]);
    // Anna is the first view → she writes freely; Ben is a follow-up view → the
    // template itself tells the model to add only new plot material, without
    // relying on the model to infer it.
    expect(questions[0].split('\n')[2])
      .toBe('This is the first view of this chapter — write the chapter freely from scratch.');
    expect(questions[1].split('\n')[2]).toContain('This is a follow-up view');
    expect(questions[1].split('\n')[2]).toContain('Do not repeat anything they already established');
    expect(questions[1].split('\n')[2]).toContain('write only material that adds new aspects to the plot');

    // still sequential: the second character hangs under the first answer
    const q1 = chatService.nodes().find(n =>
      n.content.indexOf('view of Anna in first person') !== -1)!;
    const q2 = chatService.nodes().find(n =>
      n.content.indexOf('view of Ben in first person') !== -1) !;
    const a1 = chatService.getChildren(q1.id).find(n => n.role === 'assistant')!;
    expect(q2.parentId).toBe(a1.id);
    expect(orch.completion).toHaveBeenCalledTimes(2);
  });

  it('renders stick-to-last character views as follow-ups, never as first views', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // First use: elaborate chapter 2 → stored last chapter = 2.
    component.elaborateFirst.set(2);
    component.elaborateLast.set(2);
    component.elaborateNames.set('Anna, Ben');
    await component.confirmElaborate();

    // Reopen, tick "stick to last chapter" (which clears the names field),
    // then type the characters back in — the names field stays editable while
    // sticking, so the re-elaboration runs with named views.
    orch.completion.mockClear();
    component.openElaborateDialog();
    component.onStickLastToggle(true);
    component.elaborateNames.set(' Anna,Ben ');
    await component.confirmElaborate();

    // Phase 1 already produced two chapter-2 questions, so only the two most
    // recent ones are the stick-to-last run.
    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('Expand chapter 2'))
      .slice(-2)
      .map(n => n.content ?? '');
    // Sticking re-elaborates the existing chapter text, so even the first of
    // the two named views is a follow-up ({{#if isFirst}} → false).
    expect(questions.map(q => q.split('\n')[1])).toEqual([
      'Elaborate the chapter this time out of the view of Anna in first person.',
      'Elaborate the chapter this time out of the view of Ben in first person.'
    ]);
    for (const question of questions) {
      expect(question.split('\n')[2]).toContain('This is a follow-up view');
      expect(question.split('\n')[2])
        .not.toContain('write the chapter freely from scratch');
    }
    expect(orch.completion).toHaveBeenCalledTimes(2);
  });

  it('elaborates each chapter following the dialog hints', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set('');
    component.elaborateHints.set(' dark, melancholic tone ');

    await component.confirmElaborate();

    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter'))
      .map(n => n.content ?? '');
    expect(questions.map(q => q.split('\n')[0])).toEqual([
      'elaborate on chapter 1',
      'elaborate on chapter 2'
    ]);
    for (const q of questions) {
      expect(q).toContain('Follow these hints from the user: dark, melancholic tone');
    }
    expect(orch.completion).toHaveBeenCalledTimes(2);
  });

  it('prefixes generated chapter identifiers and remembers the prefix per chat', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    component.elaborateFirst.set(4);
    component.elaborateLast.set(5);
    component.elaboratePrefix.set('ARC-');
    await component.confirmElaborate();

    const questions = chatService.nodes()
      .filter(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter'))
      .map(n => n.content ?? '');
    expect(questions.map(q => q.split('\n')[0])).toEqual([
      'elaborate on chapter ARC-4',
      'elaborate on chapter ARC-5'
    ]);

    component.openElaborateDialog();
    expect(component.elaborateFirst()).toBe(6);
    expect(component.elaboratePrefix()).toBe('ARC-');
  });

  it('pre-selects the most recent answer model when opening the elaborate dialog', async () => {
    await openElaborateStory();

    component.openElaborateDialog();

    expect(component.showElaborateDialog()).toBe(true);
    expect(component.elaborateModelId()).toBe('alpha/model');
  });

  it('Escape closes the elaborate dialog (same as its Cancel button)', async () => {
    await openElaborateStory();

    component.openElaborateDialog();
    expect(component.showElaborateDialog()).toBe(true);

    component.onKey({
      key: 'Escape',
      preventDefault: vi.fn()
    } as unknown as KeyboardEvent);

    expect(component.showElaborateDialog()).toBe(false);
  });

  it('initializes first/last chapter to 1 with empty characters the first time', async () => {
    await openElaborateStory();

    component.openElaborateDialog();

    expect(component.elaborateFirst()).toBe(1);
    expect(component.elaborateLast()).toBe(1);
    expect(component.elaborateNames()).toBe('');
  });

  it('shows a live generic-prompt preview that tracks the dialog inputs', async () => {
    await openElaborateStory();
    component.openElaborateDialog();

    component.elaborateFirst.set(2);
    component.elaborateLast.set(4);
    component.elaborateNames.set('');
    component.elaborateHints.set(' dark tone ');

    const preview = component.elaboratePreview();
    expect(preview).not.toBeNull();
    expect(preview!.templateLabel).toBe('Elaborate chapter (no characters)');
    // The FIRST prompt of the range, with the prefix + formatted hints applied.
    expect(preview!.text.startsWith('elaborate on chapter 2')).toBe(true);
    expect(preview!.text).toContain('Follow these hints from the user: dark tone');
    // 3 chapters → 3 elaborations.
    expect(preview!.count).toBe(3);
  });

  it('shows a per-character preview with the first name and isFirst true', async () => {
    await openElaborateStory();
    component.openElaborateDialog();

    component.elaborateFirst.set(1);
    component.elaborateLast.set(2);
    component.elaborateNames.set(' Anna,Ben ');
    component.elaboratePrefix.set('ARC-');

    const preview = component.elaboratePreview();
    expect(preview).not.toBeNull();
    expect(preview!.templateLabel).toBe('Elaborate chapter (from a character)');
    expect(preview!.text.startsWith('Expand chapter ARC-1 in detail.')).toBe(true);
    expect(preview!.text).toContain('out of the view of Anna in first person.');
    expect(preview!.text).toContain('first view of this chapter'); // {{#if isFirst}} true
    // 2 chapters × 2 names → 4 elaborations.
    expect(preview!.count).toBe(4);
  });

  it('stick-to-last preview resolves to the stored last chapter (generic template, names cleared)', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // First use: elaborate chapter 3 → stored last chapter = 3.
    component.elaborateFirst.set(3);
    component.elaborateLast.set(3);
    component.elaborateNames.set('Anna');
    await component.confirmElaborate();

    component.openElaborateDialog();
    // Reopening restores the last characters -> the per-character template
    // for the default continuation (last elaborated + 1 = 4).
    expect(component.elaborateNames()).toBe('Anna');
    const sticky = component.elaboratePreview();
    expect(sticky?.text.startsWith('Expand chapter 4 in detail.')).toBe(true);
    expect(sticky?.count).toBe(1);

    component.onStickLastToggle(true);

    const preview = component.elaboratePreview();
    expect(preview).not.toBeNull();
    // Stick-to-last CLEARS names/hints (fresh-chapter-only), so the generic
    // template is previewed against the stuck chapter (3).
    expect(preview!.templateLabel).toBe('Elaborate chapter (no characters)');
    expect(preview!.text.startsWith('elaborate on chapter 3')).toBe(true);
    expect(preview!.count).toBe(1);
  });

  it('reopens elaborate on the same chat at previous last chapter + 1 with the last characters', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // First use: elaborate chapters 1–3 with two characters + hints
    component.elaborateFirst.set(1);
    component.elaborateLast.set(3);
    component.elaborateNames.set('Anna, Ben');
    component.elaborateHints.set('keep it atmospheric');
    await component.confirmElaborate();

    // Reopen the dialog for the SAME chat.
    orch.completion.mockClear();
    component.openElaborateDialog();

    expect(component.elaborateFirst()).toBe(4); // last chapter (3) + 1
    expect(component.elaborateLast()).toBe(4);  // defaults to First
    expect(component.elaborateNames()).toBe('Anna, Ben'); // last used characters
    expect(component.elaborateHints()).toBe('keep it atmospheric'); // last used hints
  });

  it('anchors the elaborate dialog at a right-clicked assistant chapter (context-menu open)', async () => {
    // A two-chapter story, so chapter numbers are distinct.
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q0', parentId: null, role: 'user', content: 'Chapters' },
        { id: 'a1', parentId: 'q0', role: 'assistant', content: 'Chapter 1 text', createdAt: '2025-01-01T00:00:00Z' },
        { id: 'q1', parentId: 'a1', role: 'user', content: 'continue' },
        { id: 'a2', parentId: 'q1', role: 'assistant', content: 'Chapter 2 text', createdAt: '2025-01-02T00:00:00Z' },
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-1');
    chatService.setActiveChild(null, 'q0');
    chatService.setActiveChild('q0', 'a1');
    chatService.setActiveChild('a1', 'q1');
    chatService.setActiveChild('q1', 'a2');

    const elaborate = TestBed.inject(ChatElaborateService);
    const anchor = chatService.nodes().find(n => n.id === 'a1')!;
    elaborate.openElaborateDialog(anchor);

    // Anchored at chapter 1 of 2 → First/Last default to 1, not the normal
    // "continue after the last + 1" default.
    expect(component.elaborateFirst()).toBe(1);
    expect(component.elaborateLast()).toBe(1);
    expect(component.elaborateNames()).toBe('');

    // Opening it again WITHOUT an anchor (toolbar) returns to the default
    // continuation (nothing elaborated yet → chapter 1).
    elaborate.openElaborateDialog();
    expect(component.elaborateFirst()).toBe(1);
    expect(component.elaborateLast()).toBe(1);
  });

  it('toggling stick-to-last points First/Last at the stored last chapter and restores the continuation when unchecked', async () => {
    await openElaborateStory();
    orch.completion.mockClear();

    // First use: elaborate chapters 1–3 → stored last chapter = 3.
    component.elaborateFirst.set(1);
    component.elaborateLast.set(3);
    await component.confirmElaborate();

    // Reopen: continuation defaults to 4.
    component.openElaborateDialog();
    expect(component.elaborateFirst()).toBe(4);
    expect(component.elaborateLast()).toBe(4);

    // The user tweaks the fields, then ticks "stick to last chapter".
    component.elaborateFirst.set(7);
    component.elaborateLast.set(9);
    component.onStickLastToggle(true);

    // First/Last now show the actual single stick chapter, not 7..9.
    expect(component.elaborateStickLast()).toBe(true);
    expect(component.elaborateFirst()).toBe(3);
    expect(component.elaborateLast()).toBe(3);

    // Unchecking restores the default continuation (last elaborated + 1).
    component.onStickLastToggle(false);
    expect(component.elaborateStickLast()).toBe(false);
    expect(component.elaborateFirst()).toBe(4);
    expect(component.elaborateLast()).toBe(4);
  });

  it('keeps elaborate continuation state separate per chat', async () => {
    await openElaborateStory();
    orch.completion.mockClear();
    component.elaborateFirst.set(1);
    component.elaborateLast.set(5);
    component.elaborateNames.set('Cassidy');
    await component.confirmElaborate();

    // Switch to a different chat: its dialog must start back at chapter 1.
    seedApi(api, {
      chats: [{ id: 'chat-2', title: 'Other', projectId: null }],
      nodes: [
        { id: 'q0b', chatId: 'chat-2', parentId: null, role: 'user', content: 'Chapters', createdAt: '2025-01-01T00:00:00Z' },
        {
          id: 'a0b', chatId: 'chat-2', parentId: 'q0b', role: 'assistant',
          content: 'Chapter 1: …', modelId: 'alpha/model', providerId: 'prov-1',
          createdAt: '2025-01-02T00:00:00Z'
        }
      ]
    });
    await chatService.loadChats();
    await chatService.selectChat('chat-2');
    chatService.setActiveChild(null, 'q0b');
    chatService.setActiveChild('q0b', 'a0b');
    orch.completion.mockClear();

    component.openElaborateDialog();

    // The other chat has never been elaborated → back to defaults.
    expect(component.elaborateFirst()).toBe(1);
    expect(component.elaborateLast()).toBe(1);
    expect(component.elaborateNames()).toBe('');
  });

  it('uses the model chosen in the elaborate dialog for every elaboration', async () => {
    // a second enabled model that is NOT the anchor's model
    seedApi(api, {
      providers: [{ id: 'prov-2' }],
      models: [{ id: 'm-2', displayName: 'Beta', modelId: 'beta/model', providerId: 'prov-2' }]
    });
    await TestBed.inject(SettingsService).loadAll();

    await openElaborateStory();
    orch.completion.mockClear();

    component.openElaborateDialog();
    expect(component.elaborateModelId()).toBe('alpha/model'); // pre-selected

    component.elaborateModelId.set('beta/model'); // user overrides
    component.elaborateFirst.set(1);
    component.elaborateLast.set(1);
    component.elaborateNames.set('');

    await component.confirmElaborate();

    const nodes = chatService.nodes();
    const q1 = nodes.find(n => n.role === 'user' && n.content?.startsWith('elaborate on chapter 1'))!;
    expect(q1.modelId).toBe('beta/model');
    expect(q1.providerId).toBe('prov-2');
    const a1 = chatService.getChildren(q1.id).find(n => n.role === 'assistant')!;
    expect(a1.modelId).toBe('beta/model');
    expect(a1.providerId).toBe('prov-2');
  });

});


