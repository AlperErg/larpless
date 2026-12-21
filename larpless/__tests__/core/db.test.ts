import { DEFAULT_SETTINGS } from '../../src/config';
import type { Chunk } from '../../src/contracts/domain';
import { cleanSettings, createDb, createMemoryKv, KEYS } from '../../src/core/db';
import { fixtureChunks, fixtureModules, fixtureSessions } from '../../src/fixtures/data';

describe('db', () => {
  it('round-trips modules, settings, sessions and chunks through a Map', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);

    expect(await db.loadModules()).toEqual([]);
    await db.saveModules(fixtureModules);
    expect(await db.loadModules()).toEqual(fixtureModules);

    expect(await db.loadSettings()).toEqual(DEFAULT_SETTINGS);
    await db.saveSettings({ ...DEFAULT_SETTINGS, strictness: 5, onboarded: true });
    expect(await db.loadSettings()).toMatchObject({ strictness: 5, onboarded: true, model: 'qwen3-vl:2b' });

    // Saved out of order → listed newest first; same id replaces.
    const [a, b, c] = fixtureSessions;
    await db.saveSession(c);
    await db.saveSession(a);
    await db.saveSession(b);
    await db.saveSession({ ...a, focusPct: 1 });
    const list = await db.listSessions();
    expect(list.map((s) => s.id)).toEqual([a.id, b.id, c.id]);
    expect(list[0].focusPct).toBe(1);

    const chunks = fixtureChunks.slice(0, 5);
    await Promise.all(chunks.map((ch) => db.appendChunk(ch))); // concurrent appends are serialised
    expect(await db.getChunks(chunks[0].sessionId)).toEqual(chunks);
    expect(await db.getChunks('nope')).toEqual([]);

    expect([...kv.map.keys()].sort()).toEqual(['fl:chunks:ses_fixture', 'fl:modules', 'fl:sessions', 'fl:settings']);
  });

  it('deleteSession removes the summary and its chunks, leaving the rest', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    const [a, b] = fixtureSessions;
    await db.saveSession(a);
    await db.saveSession(b);
    const chunks = fixtureChunks.slice(0, 3).map((ch) => ({ ...ch, sessionId: a.id }));
    await Promise.all(chunks.map((ch) => db.appendChunk(ch)));

    await db.deleteSession(a.id);
    expect((await db.listSessions()).map((s) => s.id)).toEqual([b.id]);
    expect(await db.getChunks(a.id)).toEqual([]);
    expect(kv.map.has(KEYS.chunks(a.id))).toBe(false);
  });

  it('updateChunk replaces by id; false when missing', async () => {
    const db = createDb(createMemoryKv());
    const ch = fixtureChunks[0];
    await db.appendChunk(ch);
    const relabelled: Chunk = { ...ch, kind: 'distracted', moduleId: null, reason: 'screen', source: 'user' };
    expect(await db.updateChunk(relabelled)).toBe(true);
    expect((await db.getChunks(ch.sessionId))[0]).toEqual(relabelled);
    expect(await db.updateChunk({ ...ch, id: 'other' })).toBe(false);
  });

  it('updateChunks replaces several by id with one write per session', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    for (const c of fixtureChunks.slice(0, 5)) await db.appendChunk(c);
    const writes = jest.spyOn(kv, 'setItem');
    const relabelled = fixtureChunks.slice(1, 4).map((c): Chunk => ({ ...c, kind: 'away', moduleId: null, reason: null, source: 'user' }));
    expect(await db.updateChunks([...relabelled, { ...fixtureChunks[0], id: 'other' }])).toBe(3);
    expect(writes).toHaveBeenCalledTimes(1);
    const stored = await db.getChunks(fixtureChunks[0].sessionId);
    expect(stored.map((c) => c.kind)).toEqual([fixtureChunks[0].kind, 'away', 'away', 'away', fixtureChunks[4].kind]);
  });

  it('resets an Ollama URL that is not on this machine', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    await kv.setItem(KEYS.settings, JSON.stringify({ ollamaUrl: 'https://example.com' }));
    expect((await db.loadSettings()).ollamaUrl).toBe(DEFAULT_SETTINGS.ollamaUrl);
    await kv.setItem(KEYS.settings, JSON.stringify({ ollamaUrl: 42 }));
    expect((await db.loadSettings()).ollamaUrl).toBe(DEFAULT_SETTINGS.ollamaUrl);
    await kv.setItem(KEYS.settings, JSON.stringify({ ollamaUrl: ' http://localhost:11500 ' }));
    expect((await db.loadSettings()).ollamaUrl).toBe('http://localhost:11500');
  });

  it('drops a track title stuffed into settings', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    await kv.setItem(KEYS.settings, JSON.stringify({ volume: 0.4, title: 'Secret Song', artist: 'Band' }));
    const loaded = await db.loadSettings();
    expect(loaded).toEqual({ ...DEFAULT_SETTINGS, volume: 0.4 });
    expect(JSON.stringify(loaded)).not.toContain('Secret Song');
    await db.saveSettings({ ...loaded, title: 'Nope' } as unknown as typeof DEFAULT_SETTINGS);
    const raw = kv.map.get(KEYS.settings)!;
    expect(raw).not.toContain('Nope');
    expect(raw).not.toContain('title');
    expect(raw).toContain('"volume":0.4');
  });

  it('settings saved before now playing still default the flag on', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    await kv.setItem(KEYS.settings, JSON.stringify({ volume: 0.2 }));
    const loaded = await db.loadSettings();
    expect(loaded.nowPlayingEnabled).toBe(true);
    expect(loaded).toEqual({ ...DEFAULT_SETTINGS, volume: 0.2 });
  });

  it('moves a saved qwen3-vl:4b default to the current model once', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    await kv.setItem(KEYS.settings, JSON.stringify({ model: 'qwen3-vl:4b', volume: 0.3 }));
    expect((await db.loadSettings()).model).toBe('qwen3-vl:2b');
    await db.saveSettings({ ...(await db.loadSettings()), model: 'qwen3-vl:4b' });
    expect((await db.loadSettings()).model).toBe('qwen3-vl:4b');
    await kv.setItem(KEYS.settings, JSON.stringify({ model: 'gemma3:4b' }));
    expect((await db.loadSettings()).model).toBe('gemma3:4b');
  });

  it('settings merge over DEFAULT_SETTINGS; corrupt values fall back', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    await kv.setItem(KEYS.settings, JSON.stringify({ volume: 0.9 }));
    expect(await db.loadSettings()).toEqual({ ...DEFAULT_SETTINGS, volume: 0.9 });
    await kv.setItem(KEYS.settings, '{not json');
    expect(await db.loadSettings()).toEqual(DEFAULT_SETTINGS);
    await kv.setItem(KEYS.settings, JSON.stringify({ powerProfile: 'turbo' }));
    expect((await db.loadSettings()).powerProfile).toBe('medium');
    await db.saveSettings({ ...DEFAULT_SETTINGS, powerProfile: 'turbo' } as unknown as typeof DEFAULT_SETTINGS);
    expect(kv.map.get(KEYS.settings)).not.toContain('turbo');
    expect((await db.loadSettings()).powerProfile).toBe('medium');
    for (const junk of [null, '', 'HIGH', 1]) {
      await db.saveSettings({ ...DEFAULT_SETTINGS, powerProfile: junk } as unknown as typeof DEFAULT_SETTINGS);
      expect((await db.loadSettings()).powerProfile).toBe('medium');
    }
    await kv.setItem(KEYS.settings, JSON.stringify({ classifierMode: 'classifier' }));
    expect((await db.loadSettings()).classifierMode).toBe('classifier');
    // Older saves: 'embed' (screen model alone) carries over; 'hybrid' is gone and falls back to the vision LLM.
    await kv.setItem(KEYS.settings, JSON.stringify({ classifierMode: 'embed' }));
    expect((await db.loadSettings()).classifierMode).toBe('classifier');
    for (const old of ['hybrid', 'vlm-only']) {
      await kv.setItem(KEYS.settings, JSON.stringify({ classifierMode: old }));
      expect((await db.loadSettings()).classifierMode).toBe('vlm');
    }
    await kv.setItem(KEYS.settings, JSON.stringify({ appearance: 'neon', supabaseUrl: 12, supabaseKey: { k: 1 } }));
    expect((await db.loadSettings()).appearance).toBe('system');
    expect((await db.loadSettings()).supabaseUrl).toBe('');
    expect((await db.loadSettings()).supabaseKey).toBe('');
    await kv.setItem(KEYS.modules, '"oops"');
    expect(await db.loadModules()).toEqual([]);
  });

  it('Friends is off by default; older saves with their own server keep it on', () => {
    expect(cleanSettings({}).friendsEnabled).toBe(false);
    expect(cleanSettings({ supabaseUrl: 'https://own.supabase.co', supabaseKey: 'k' }).friendsEnabled).toBe(true);
    expect(cleanSettings({ supabaseUrl: 'https://own.supabase.co' }).friendsEnabled).toBe(false);
    expect(cleanSettings({ supabaseUrl: 'https://own.supabase.co', supabaseKey: 'k', friendsEnabled: false }).friendsEnabled).toBe(false);
    expect(cleanSettings({ friendsEnabled: 'yes' }).friendsEnabled).toBe(false);
  });

  it('carries a key saved as supabaseAnonKey over, and never keeps a secret key', () => {
    expect(cleanSettings({ supabaseUrl: 'https://own.supabase.co', supabaseAnonKey: 'legacy-anon' })).toMatchObject({
      supabaseKey: 'legacy-anon',
      friendsEnabled: true,
    });
    expect(cleanSettings({ supabaseKey: 'sb_publishable_new', supabaseAnonKey: 'legacy-anon' }).supabaseKey).toBe('sb_publishable_new');
    expect('supabaseAnonKey' in cleanSettings({ supabaseAnonKey: 'legacy-anon' })).toBe(false);
    expect(cleanSettings({ supabaseUrl: 'https://own.supabase.co', supabaseKey: 'sb_secret_x' })).toMatchObject({
      supabaseKey: '',
      friendsEnabled: false,
    });
  });

  it('persists only Chunk fields (no window titles or image data sneak in)', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    const dirty = { ...fixtureChunks[0], windowTitle: 'secret.pdf', jpegBase64: 'IMG' } as unknown as Chunk;
    await db.appendChunk(dirty);
    const raw = kv.map.get(KEYS.chunks(dirty.sessionId))!;
    expect(raw).not.toContain('secret.pdf');
    expect(raw).not.toContain('IMG');
  });

  it('keeps disabledSubjects as unique strings, and drops anything else', () => {
    expect(cleanSettings({ disabledSubjects: ['lib_calculus', 3, 'lib_calculus', null, 'mod_x'] }).disabledSubjects).toEqual([
      'lib_calculus',
      'mod_x',
    ]);
    expect(cleanSettings({ disabledSubjects: 'lib_calculus' }).disabledSubjects).toEqual([]);
    expect(cleanSettings({}).disabledSubjects).toEqual([]);
  });

  it('turns core subjects back on in an older save (#35)', () => {
    // lib_coding is Programming: it kept the id it had as "Coding" and "Computer Science".
    expect(cleanSettings({ disabledSubjects: ['lib_biology', 'lib_coding', 'lib_maths', 'lib_algorithms'] }).disabledSubjects).toEqual([
      'lib_algorithms',
    ]);
  });
});
