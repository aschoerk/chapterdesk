import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { PostprocessDialogService } from './postprocess-dialog.service';
import { makeModel } from '../../../../test-helpers/factories';

describe('PostprocessDialogService', () => {
  let service: PostprocessDialogService;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    service = TestBed.inject(PostprocessDialogService);
  });

  it('is closed and exposes the open entry', () => {
    expect(service.current()).toBeNull();
  });

  it('open() carries models, seed instruction + target info and resolves on close', async () => {
    const models = [makeModel(), makeModel({ id: 'm-2', modelId: 'beta/model' })];
    const promise = service.open({
      models,
      modelId: 'beta/model',
      providerId: 'prov-1',
      instruction: 'Tighten the prose.',
      scope: 'global',
      targetCount: 3,
      batch: true,
    });
    const entry = service.current();
    expect(entry?.models).toEqual(models);
    expect(entry?.modelId).toBe('beta/model');
    expect(entry?.providerId).toBe('prov-1');
    expect(entry?.instruction).toBe('Tighten the prose.');
    expect(entry?.scope).toBe('global');
    expect(entry?.targetCount).toBe(3);
    expect(entry?.batch).toBe(true);

    service.close({
      instruction: 'Tighten.',
      scope: 'global',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'm-1',
      providerId: 'prov-1',
    });
    await expect(promise).resolves.toEqual({
      instruction: 'Tighten.',
      scope: 'global',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'm-1',
      providerId: 'prov-1',
    });
    expect(service.current()).toBeNull();
  });

  it('defaults the scope to this story and allows an instruction-only entry', () => {
    service.open({ models: [], targetCount: 0 });
    expect(service.current()?.scope).toBe('chat');
    expect(service.current()?.targetCount).toBe(0);
    service.cancel();
  });

  it('cancel() resolves null', async () => {
    const promise = service.open({ models: [] });
    expect(service.current()?.targetCount).toBe(1);
    service.cancel();
    await expect(promise).resolves.toBeNull();
  });
});
