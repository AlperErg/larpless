/** The one Supabase client. Created lazily so tests and an unconfigured build never touch the network. */
import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { KeychainApi } from '../contracts/native';
import { native } from '../native';

type AuthStorage = Pick<KeychainApi, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Supabase's session storage: the Keychain, so the access and refresh tokens aren't plain JSON on disk.
 * A session saved in AsyncStorage by an older build moves over on first read, so signed-in users stay
 * signed in, and the plain copy is deleted. A Keychain error reads as signed out instead of throwing.
 */
export function keychainAuthStorage(keychain: AuthStorage, legacy: AuthStorage): AuthStorage {
  return {
    async getItem(key) {
      let value: string | null;
      try {
        value = await keychain.getItem(key);
      } catch {
        return null;
      }
      if (value != null) return value;
      const old = await legacy.getItem(key).catch(() => null);
      if (old == null) return null;
      try {
        await keychain.setItem(key, old);
        await legacy.removeItem(key);
      } catch {
        // Kept in AsyncStorage until a later launch can move it.
      }
      return old;
    },
    async setItem(key, value) {
      await keychain.setItem(key, value);
      await legacy.removeItem(key).catch(() => {});
    },
    async removeItem(key) {
      await Promise.all([keychain.removeItem(key).catch(() => {}), legacy.removeItem(key).catch(() => {})]);
    },
  };
}

/** Set by appStore from Settings → Friends (off, own server or the hosted one). A half-filled pair is ignored until both are set. */
let runtimeUrl = '';
let runtimeKey = '';

let client: SupabaseClient | null = null;
let clientId = '';

/** Project root only — not `/rest/v1/` or `/auth/v1/` from the API docs. */
export function normalizeSupabaseProjectUrl(raw: string): string {
  let url = raw.trim();
  if (!url) return '';
  url = url.replace(/\/+$/, '');
  url = url.replace(/\/rest\/v1$/i, '').replace(/\/auth\/v1$/i, '');
  return url.replace(/\/+$/, '');
}

function pair(): { url: string; key: string } | null {
  if (!runtimeUrl || !runtimeKey) return null;
  return { url: runtimeUrl, key: runtimeKey };
}

function fingerprint(): string {
  const current = pair();
  return current ? `${current.url}\n${current.key}` : '';
}

export function isSupabaseConfigured(): boolean {
  return pair() !== null;
}

/** True when the live client must be dropped because the project identity changed. */
export function setSupabaseCredentials(url: string, key: string): boolean {
  const nextUrl = normalizeSupabaseProjectUrl(url);
  const nextKey = key.trim();
  const complete = !!nextUrl && !!nextKey;
  const cleared = !nextUrl && !nextKey;
  if (!complete && !cleared) return false;

  const before = fingerprint();
  runtimeUrl = nextUrl;
  runtimeKey = nextKey;
  if (fingerprint() === before) return false;
  // In React Native the auth client's token-refresh timer runs for as long as the client exists, so a dropped
  // client would keep calling Supabase after Friends is turned off. Stop it before letting go.
  client?.auth.stopAutoRefresh().catch(() => {});
  client = null;
  clientId = '';
  return true;
}

/**
 * The feed and friend lists are plain GETs to the same URLs every time. The native HTTP stacks
 * (NSURLSession on macOS, the WinRT HttpClient on Windows) may answer a repeated GET from their
 * cache, so an accepted request or a new post wouldn't show until a restart (#97, #102).
 */
export const NO_CACHE_HEADERS = { 'Cache-Control': 'no-cache', Pragma: 'no-cache' };

export function getSupabase(): SupabaseClient {
  const current = pair();
  if (!current) throw new Error('Supabase is not configured');
  const id = `${current.url}\n${current.key}`;
  if (!client || clientId !== id) {
    client = createClient(current.url, current.key, {
      auth: { storage: keychainAuthStorage(native.keychain, AsyncStorage), persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      global: { headers: NO_CACHE_HEADERS },
    });
    clientId = id;
  }
  return client;
}

/**
 * A client of its own for one password reset (api.resetPassword): it signs in with the reset's one-time
 * password and sets the new one, in memory only, so the app's own client never sees that session and
 * doesn't flash signed in when Auth turns the new password down.
 */
export function newResetSupabase(): SupabaseClient {
  const current = pair();
  if (!current) throw new Error('Supabase is not configured');
  return createClient(current.url, current.key, {
    auth: { storageKey: 'larpless-password-reset', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
