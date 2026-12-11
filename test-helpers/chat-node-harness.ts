import { expect, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { ChatNodeComponent } from '../src/app/components/chat-node/chat-node.component';
import { CHAT_API } from '../src/app/api/chat-api.token';
import { ChatService } from '../src/app/core/chat/chat.service';
import { SettingsService } from '../src/app/core/settings/settings.service';
import { ConfirmService } from '../src/app/core/dialogs/confirm.service';
import { I18nService } from '../src/app/core/i18n/i18n.service';
import { ToastService } from '../src/app/core/toast/toast.service';
import { InMemoryChatApi } from './in-memory-chat-api';
import { makeAttachment, makeNode, seedApi } from './factories';
import { ChatNode } from '../src/app/models/chat';
import { IllustrateDialogService } from '../src/app/core/dialogs/illustrate-dialog.service';
import { PrependDialogService } from '../src/app/core/dialogs/prepend-dialog.service';
import { RewriteDialogService } from '../src/app/core/dialogs/rewrite-dialog.service';
import { RewriteInPlaceDialogService } from '../src/app/core/dialogs/rewrite-in-place-dialog.service';
import { CreateImageDialogService } from '../src/app/core/dialogs/create-image-dialog.service';
import { LlmUseCaseRunner, LlmOrchestratorService } from '../src/app/core/llm/orchestration';

/** Thin aliases over the shared test-helpers factories. */
export const node = makeNode;
export const attachment = makeAttachment;

function seedSettings(api: InMemoryChatApi): void {
  seedApi(api, {
    providers: [{ id: 'prov-1' }],
    models: [{ id: 'm-1' }, { id: 'm-2', displayName: 'Beta', modelId: 'beta/model' }],
  });
}

type DialogMock = { open: ReturnType<typeof vi.fn>; current: ReturnType<typeof vi.fn> };

/**
 * Everything a `ChatNodeComponent` spec needs: the TestBed wiring, the
 * in-memory API, the mocked dialogs/orchestration and the small DOM helpers.
 *
 * Call it from a `beforeEach` and use the returned context (`ctx.fixture`,
 * `ctx.component`, `ctx.createFixture(...)`, …).
 */
export interface ChatNodeTestContext {
  fixture: ComponentFixture<ChatNodeComponent>;
  component: ChatNodeComponent;
  api: InMemoryChatApi;
  chatService: ChatService;
  settings: SettingsService;
  confirm: ConfirmService;
  toast: ToastService;
  runner: { run: ReturnType<typeof vi.fn> };
  orch: {
    completion: ReturnType<typeof vi.fn>;
    completeImage: ReturnType<typeof vi.fn>;
    images: ReturnType<typeof vi.fn>;
  };
  illustrateDialog: DialogMock;
  prependDialog: DialogMock;
  rewriteDialog: DialogMock;
  rewriteInPlaceDialog: DialogMock;
  createImageDialog: DialogMock;
  emitted: string[];

  /** Render the component for a single node. */
  createFixture(cn: ChatNode, activeChildId?: string | null): void;
  /** Seed a chat + tree and make it the active chat (mirrors real navigation). */
  openChat(tree: ChatNode[], chatId?: string, title?: string): Promise<void>;
  startEditing(cn?: ChatNode): Promise<void>;
  buttons(): HTMLButtonElement[];
  findButton(text: string): HTMLButtonElement | null;
  titleButton(title: string): HTMLButtonElement | null;
  confirmResolves(value: boolean): void;
  /** Make the next rewrite-in-place dialog resolve with a specification/model (or cancel). */
  rewriteInPlaceResolves(
    specification: string | null,
    modelId?: string,
    providerId?: string,
    includes?: { history?: boolean; content?: boolean; following?: boolean },
    batchCount?: number,
  ): void;
  /** Make the next Prepend dialog resolve with the given director text (and model). */
  prependConfirm(text: string | null, modelId?: string, providerId?: string): void;
  expectButtonDisabled(btn: HTMLButtonElement | null): void;
}

export async function setupChatNodeTest(): Promise<ChatNodeTestContext> {
  TestBed.resetTestingModule();
  const api = new InMemoryChatApi();
  seedSettings(api);
  localStorage.clear();

  vi.spyOn(window, 'alert').mockImplementation(() => {});
  if (typeof window.requestAnimationFrame !== 'function') {
    (window as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    };
  }
  if (typeof window.cancelAnimationFrame !== 'function') {
    (window as any).cancelAnimationFrame = () => {};
  }

  await TestBed.configureTestingModule({
    imports: [ChatNodeComponent],
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      { provide: CHAT_API, useValue: api },
      {
        provide: IllustrateDialogService,
        useValue: {
          // Default: a simple single-scene, no-style run.
          open: vi.fn(async () => ({ count: 1, style: '', storyboardPrompt: '', purePictures: false, historyMode: 'single', historyNodes: 4, storyboardHistoryNodes: 4, planDescriptions: true })),
          current: vi.fn(() => null)
        }
      },
      {
        provide: PrependDialogService,
        useValue: {
          open: vi.fn(async () => null),
          current: vi.fn(() => null)
        }
      },
      {
        provide: RewriteDialogService,
        useValue: {
          open: vi.fn(async () => null),
          current: vi.fn(() => null)
        }
      },
      {
        provide: RewriteInPlaceDialogService,
        useValue: {
          open: vi.fn(async () => null),
          current: vi.fn(() => null)
        }
      },
      {
        provide: CreateImageDialogService,
        useValue: {
          open: vi.fn(async () => null),
          current: vi.fn(() => null)
        }
      },
      {
        provide: LlmUseCaseRunner,
        useValue: {
          // Default: a successful streamed answer "Generated". Mirrors the
          // legacy streamAnswer mock so send tests keep their expectations.
          // For append-with-images it also returns the merged direction so
          // the chat-node can persist it onto the user node. For IMAGE
          // usecases it returns a storyboard slot so the postprocessor
          // places illustration + prompt attachments on the chapter.
          run: vi.fn(async (
            build: {
              usecase?: string;
              vars?: { content?: string; promptText?: string; count?: number };
            },
            opts?: { onChunk?: (c: unknown) => void },
          ) => {
            opts?.onChunk?.({ content: 'Generated.' });
            const slots: Record<string, unknown> = { text: { status: 'ok', value: 'Generated.' } };
            const imgUse = (build?.usecase ?? '').startsWith('storyboard')
              || (build?.usecase ?? '').startsWith('planned')
              || (build?.usecase ?? '').startsWith('render')
              || (build?.usecase ?? '').startsWith('image');
            if (imgUse) {
              const count = build.vars?.count ?? 1;
              const sceneText = build.vars?.promptText ?? build.vars?.content ?? 'Scene';
              if (count > 1) {
                // Storyboard: one scene per picture (each 1 image).
                slots['storyboard'] = {
                  status: 'ok',
                  value: Array.from({ length: count }).map((_, i) => ({
                    scene: i + 1,
                    prompt: `scene ${i + 1}: ${sceneText}`,
                    images: [{ url: `data:image/png;base64,QQ${'A'.repeat(i)}` }],
                    refused: false
                  }))
                };
              } else {
                const one = { url: 'data:image/png;base64,QQ==' };
                slots['images'] = { status: 'ok', value: [one] };
                slots['storyboard'] = {
                  status: 'ok',
                  value: [{ scene: 1, prompt: sceneText, images: [one], refused: false }]
                };
              }
            } else if (build?.usecase === 'append-with-images' && build.vars?.content) {
              slots['direction'] = {
                status: 'ok',
                value: `${build.vars.content}\n\na red ball.`,
              };
            }
            return slots;
          })
        }
      },
      {
        // Mock the ORCHESTRATOR (transport), NOT the flow runner: the real
        // flows then create + stream against the real (in-memory) ChatService,
        // so node-shape assertions in the branch/insert/regenerate/prepend
        // tests keep working.
        provide: LlmOrchestratorService,
        useValue: {
          completion: vi.fn(async (
            _cx: unknown,
            _req: unknown,
            opts?: { onChunk?: (c: unknown) => void },
          ) => {
            opts?.onChunk?.({ content: 'Generated.' });
            return { text: { status: 'ok', value: 'Generated.' } };
          }),
          completeImage: vi.fn(async () => ({ images: { status: 'refused', value: null } })),
          images: vi.fn(async () => ({ images: { status: 'refused', value: null } }))
        }
      },
    ],
  }).compileComponents();

  const ctx = {} as ChatNodeTestContext;
  ctx.api = api;
  ctx.chatService = TestBed.inject(ChatService);
  ctx.settings = TestBed.inject(SettingsService);
  ctx.confirm = TestBed.inject(ConfirmService);
  ctx.toast = TestBed.inject(ToastService);
  ctx.toast.clear();
  ctx.runner = TestBed.inject(LlmUseCaseRunner) as unknown as {
    run: ReturnType<typeof vi.fn>;
  };
  ctx.orch = TestBed.inject(LlmOrchestratorService) as unknown as {
    completion: ReturnType<typeof vi.fn>;
    completeImage: ReturnType<typeof vi.fn>;
    images: ReturnType<typeof vi.fn>;
  };
  ctx.illustrateDialog = TestBed.inject(IllustrateDialogService) as unknown as DialogMock;
  ctx.prependDialog = TestBed.inject(PrependDialogService) as unknown as DialogMock;
  ctx.rewriteDialog = TestBed.inject(RewriteDialogService) as unknown as DialogMock;
  ctx.rewriteInPlaceDialog = TestBed.inject(RewriteInPlaceDialogService) as unknown as DialogMock;
  ctx.createImageDialog = TestBed.inject(CreateImageDialogService) as unknown as DialogMock;
  TestBed.inject(I18nService).setLocale('en');

  await ctx.settings.loadAll();

  ctx.emitted = [];

  ctx.createFixture = (cn: ChatNode, activeChildId: string | null = null): void => {
    ctx.fixture = TestBed.createComponent(ChatNodeComponent);
    ctx.component = ctx.fixture.componentInstance;
    ctx.emitted = [];
    ctx.component.activate.subscribe((id: string) => ctx.emitted.push(id));
    ctx.fixture.componentRef.setInput('node', cn);
    if (activeChildId !== null) ctx.fixture.componentRef.setInput('activeChildId', activeChildId);
    ctx.fixture.detectChanges();
  };

  ctx.openChat = async (tree: ChatNode[], chatId = 'chat-1', title = 'Story'): Promise<void> => {
    const now = new Date().toISOString();
    api.chats.push({
      id: chatId,
      title,
      projectId: null,
      node_number: tree.length,
      created_at: now,
      updated_at: now,
    });
    api.nodes = tree;
    await ctx.chatService.loadChats();
    await ctx.chatService.selectChat(chatId);
  };

  ctx.startEditing = async (_cn?: ChatNode): Promise<void> => {
    await ctx.component.startEdit();
    ctx.fixture.detectChanges();
  };

  ctx.buttons = (): HTMLButtonElement[] => Array.from(
    ctx.fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
  );

  ctx.findButton = (text: string): HTMLButtonElement | null =>
    ctx.buttons().find((b) => (b.textContent || '').includes(text)) ?? null;

  ctx.titleButton = (title: string): HTMLButtonElement | null =>
    ctx.buttons().find((b) => b.getAttribute('title') === title) ?? null;

  ctx.confirmResolves = (value: boolean): void => {
    vi.spyOn(ctx.confirm, 'ask').mockResolvedValue(value);
    // "Rewrite in place" asks through its DEDICATED dialog; by default it
    // confirms with an EMPTY additional specification, or cancels with null.
    ctx.rewriteInPlaceDialog.open.mockImplementation(
      async () => (value
        ? {
            specification: '', includeHistory: true, includeContent: true,
            includeFollowing: true, modelId: '', providerId: '',
          }
        : null),
    );
  };

  ctx.rewriteInPlaceResolves = (
    specification: string | null,
    modelId = '',
    providerId = '',
    includes: { history?: boolean; content?: boolean; following?: boolean } = {},
    batchCount = 1,
  ): void => {
    ctx.rewriteInPlaceDialog.open.mockImplementation(async () =>
      specification == null ? null : {
        specification,
        includeHistory: includes.history ?? true,
        includeContent: includes.content ?? true,
        includeFollowing: includes.following ?? true,
        modelId,
        providerId,
        batchCount,
      },
    );
  };

  ctx.prependConfirm = (text: string | null, modelId = '', providerId = ''): void => {
    (ctx.prependDialog.open as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      text == null ? null : { text, modelId, providerId },
    );
  };

  ctx.expectButtonDisabled = (btn: HTMLButtonElement | null): void => {
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(true);
  };

  return ctx;
}
