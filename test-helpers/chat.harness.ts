import { seedApi } from './factories';
import { ChatService } from '../src/app/core/chat/chat.service';
import { InMemoryChatApi } from './in-memory-chat-api'
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { ChatComponent } from '../src/app/pages/chat/chat.component';
import { CHAT_API } from '../src/app/api/chat-api.token';
import {
  ChatNode
} from '../src/app/models/chat';
import { MarkNoteDialogService } from '../src/app/core/dialogs/mark-note-dialog.service';
import { NameReplaceDialogService } from '../src/app/core/dialogs/name-replace-dialog.service';
import { chapterPlanRecord, parseStrictChapterPlan } from '../src/app/core/llm/chapter-plan';
import { isChatLoreNode } from '../src/app/core/chat/chat-lore.service';
import { SettingsService } from '../src/app/core/settings/settings.service';
import { GenerationSettingsService } from '../src/app/core/settings/generation-settings.service';
import { LlmOrchestratorService } from '../src/app/core/llm/orchestration';
import { ChatElaborateService } from '../src/app/core/dialogs/chat-elaborate.service';
import { PostprocessService } from '../src/app/core/dialogs/postprocess.service';
import { I18nService } from '../src/app/core/i18n/i18n.service';
import { NodeClipboardService } from '../src/app/core/clipboard/node-clipboard.service';
import { NodeEditSession } from '../src/app/core/chat/node-edit-session';
import { ConfirmService } from '../src/app/core/dialogs/confirm.service';
import { PromptDefaultsService } from '../src/app/core/prompts/prompt-defaults.service';
import { ZoomService } from '../src/app/core/settings/zoom.service';
import { MAX_COMPLETION_DIRECTIONS } from '../src/app/core/util/helpers';




export interface ChatTestContext {
    chatService: ChatService;
    api: InMemoryChatApi;    
    component: ChatComponent;
    fixture: ComponentFixture<ChatComponent>;
    llm: {
        askLlm: ReturnType<typeof vi.fn>;
        resolveForCurrentChat: ReturnType<typeof vi.fn>;
        toLlmExtras: ReturnType<typeof vi.fn>;
        streamAnswer: ReturnType<typeof vi.fn>;
    };
    orch: {
        completion: ReturnType<typeof vi.fn>;
        completeImage: ReturnType<typeof vi.fn>;
        images: ReturnType<typeof vi.fn>;
    };
    openChapteredStory: () => Promise<void>;
    openElaborateStory: () => Promise<void>;
    openStory(): Promise<void>;
}


export async function setupChatTestContext(): Promise<ChatTestContext> {
    const api = new InMemoryChatApi();
    localStorage.removeItem('chat.currentChatId');
    localStorage.removeItem('chat.scrollByChatId');
    localStorage.removeItem('chat.generationTasks');
    localStorage.removeItem('chat-client.elaborate.byChatId');
    // Post-processing switch + per-story config must never leak between tests
    // (the service reads them when it is constructed).
    localStorage.removeItem('chat.postprocess.step.v1');
    localStorage.removeItem('chat-client.postprocess.byChatId');
    // The component constructor/effects read persisted nav-bar height — clear
    // the legacy key and every per-chat key BEFORE createComponent so each
    // test starts with the default (null) handling.
    localStorage.removeItem('chat-client.navbar.height');
    for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('chat-client.navbar.height.')) localStorage.removeItem(k);
    }

    await TestBed.configureTestingModule({
        imports: [ChatComponent],
        providers: [
        provideHttpClient(),
        { provide: CHAT_API, useValue: api },      
        {
            // Mock the ORCHESTRATOR (transport), NOT the use-case/flow runner:
            // the real send-elaborate flow then creates + streams against the
            // real (in-memory) ChatService, so node-shape + chaining assertions
            // in the elaborate tests keep working.
            provide: LlmOrchestratorService,
            useValue: {
            completion: vi.fn(async (
                _cx: unknown,
                _req: unknown,
                opts?: { onChunk?: (c: { content: string }) => void },
            ) => {
                opts?.onChunk?.({ content: 'Generated answer.' });
                return { text: { status: 'ok', value: 'Generated answer.' } };
            }),
            completeImage: vi.fn(async () => ({ images: { status: 'refused', value: null } })),
            images: vi.fn(async () => ({ images: { status: 'refused', value: null } }))
            }
        }
        ]
    }).compileComponents();

    const ctx = {} as ChatTestContext;

    ctx.api = api;
    ctx.fixture = TestBed.createComponent(ChatComponent);
    ctx.component = ctx.fixture.componentInstance;
    ctx.chatService = TestBed.inject(ChatService);
    ctx.orch = TestBed.inject(LlmOrchestratorService) as unknown as {
        completion: ReturnType<typeof vi.fn>;
        completeImage: ReturnType<typeof vi.fn>;
        images: ReturnType<typeof vi.fn>;
    };
    TestBed.inject(I18nService).setLocale('en');

    const settings = TestBed.inject(SettingsService);
    seedApi(api, {
        providers: [{ id: 'prov-1' }],
        models: [{ id: 'm-1' }]
    });
    await settings.loadAll();
    await ctx.fixture.whenStable();

    /** Seed a linear chain q1 → a1 → q2 → a2 and walk it. */
    ctx.openChapteredStory = async (): Promise<void> => {
        seedApi(api, {
        chats: [{ id: 'chat-1', title: 'Story' }],
        nodes: [
            { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Q1' },
            { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one' },
            { id: 'q2', chatId: 'chat-1', parentId: 'a1', role: 'user', content: 'Q2' },
            { id: 'a2', chatId: 'chat-1', parentId: 'q2', role: 'assistant', content: 'Answer two' }
        ]
        });
        await ctx.chatService.loadChats();
        await ctx.chatService.selectChat('chat-1');
        ctx.chatService.setActiveChild(null, 'q1');
        ctx.chatService.setActiveChild('q1', 'a1');
        ctx.chatService.setActiveChild('a1', 'q2');
        ctx.chatService.setActiveChild('q2', 'a2');
    };

    /** Seed a story with two assistant answers and make it the active chat.
     *  Explicit EQUAL timestamps keep `newestChild` deterministic (a1): with
     *  `now()`-derived stamps the millisecond can tick between the a1/a2 seeds,
     *  `restoreMostRecentPath` then picks a2 and the auto-created draft leaf
     *  lands under a2 — a1's leaf is not a draft question and this suite's
     *  draft assertions flake. */
    ctx.openStory = async() : Promise<void> => {
        seedApi(api, {
        chats: [{ id: 'chat-1', title: 'Story' }],
        nodes: [
            { id: 'q1', chatId: 'chat-1', parentId: null, role: 'user', content: 'Question', createdAt: '2026-01-01T00:00:00.000Z' },
            { id: 'a1', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer one', createdAt: '2026-01-01T00:00:00.000Z' },
            { id: 'a2', chatId: 'chat-1', parentId: 'q1', role: 'assistant', content: 'Answer two', createdAt: '2026-01-01T00:00:00.000Z' }
        ]
        });
        await ctx.chatService.loadChats();
        await ctx.chatService.selectChat('chat-1');
        ctx.chatService.setActiveChild(null, 'q1');
        ctx.chatService.setActiveChild('q1', 'a1');
    }

    /** Seed one chapter-desc answer (with a model binding) and open it. */
  ctx.openElaborateStory = async(): Promise<void> => {
    seedApi(api, {
      chats: [{ id: 'chat-1', title: 'Story' }],
      nodes: [
        { id: 'q0', chatId: 'chat-1', parentId: null, role: 'user', content: 'Chapters', createdAt: '2025-01-01T00:00:00Z' },
        {
          id: 'a0', chatId: 'chat-1', parentId: 'q0', role: 'assistant',
          content: 'Chapter 1: …\nChapter 2: …\nChapter 3: …',
          modelId: 'alpha/model', providerId: 'prov-1',
          createdAt: '2025-01-02T00:00:00Z'
        }
      ]
    });
    await ctx.chatService.loadChats();
    await ctx.chatService.selectChat('chat-1');
    ctx.chatService.setActiveChild(null, 'q0');
    ctx.chatService.setActiveChild('q0', 'a0');
  }

    return ctx;
}