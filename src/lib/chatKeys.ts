import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import { useAuth } from '../auth/AuthProvider'
import { callFunction } from './functions'
import { BACKUP_ITERATIONS, b64, backupIdentity, backupWithRecoveryKey, conversationKey, e2eeSupported, generateIdentity, keyFingerprint, linkCode, linkKeyPair, lock, newRecoveryKey, openFromDevice, openOnDevice, publicFromPkcs8, restoreIdentity, restoreWithRecoveryKey, sealForDevice, sealOnDevice, unb64, type Backup, type DeviceSealed, type RecoveryBackup } from './e2ee'

/* ---------------------------------------------------------------- this device's key store (IndexedDB, non-extractable keys) */
/** `sealed`: this device's own sealed copy of the key, so it can hand the key to the member's next device (see linking below). */
interface Stored { privateKey: CryptoKey; publicKey: string; sealed?: DeviceSealed }
const DB = 'vybe-e2ee', STORE = 'keys'
const open = () => new Promise<IDBDatabase>((res, rej) => {
  const r = indexedDB.open(DB, 1)
  r.onupgradeneeded = () => r.result.createObjectStore(STORE)
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error)
})
async function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise<T>((res, rej) => { const r = f(db.transaction(STORE, mode).objectStore(STORE)); r.onsuccess = () => { res(r.result); db.close() }; r.onerror = () => { rej(r.error); db.close() } })
}
export const loadLocal = (uid: string) => idb<Stored | undefined>('readonly', s => s.get(uid))
const saveLocal = (uid: string, v: Stored) => idb('readwrite', s => s.put(v, uid))
const stored = async (privateKey: CryptoKey, publicKey: string, pkcs8?: Uint8Array): Promise<Stored> => ({ privateKey, publicKey, ...(pkcs8 ? { sealed: await sealOnDevice(pkcs8) } : {}) })
export const clearLocal = (uid: string) => idb('readwrite', s => s.delete(uid))

/* ---------------------------------------------------------------- server side: public key + passphrase-encrypted backup */
async function myServerKey(uid: string): Promise<string | null> {
  const { data, error } = await supabase.from('chat_keys').select('public_key').eq('user_id', uid).maybeSingle()
  if (error) throw error
  return (data as { public_key: string } | null)?.public_key ?? null
}
/**
 * The same read for every useChatKeys() on screen at once (Home mounts several, and a key change refreshes all of them):
 * calls made while one is on its way share it. Nothing is kept once it answers, so every later check reads the server again.
 */
const serverKeyInflight = new Map<string, Promise<string | null>>()
function sharedServerKey(uid: string): Promise<string | null> {
  let p = serverKeyInflight.get(uid)
  if (!p) { p = myServerKey(uid).finally(() => serverKeyInflight.delete(uid)); serverKeyInflight.set(uid, p) }
  return p
}
export async function peerPublicKey(userId: string): Promise<string | null> {
  const { data, error } = await supabase.from('chat_keys').select('public_key').eq('user_id', userId).maybeSingle()
  if (error) { if (/chat_keys|relation|schema cache/i.test(error.message)) return null; throw error }   // before the migration there are no keys
  return (data as { public_key: string } | null)?.public_key ?? null
}
export async function peerPublicKeys(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length) return out
  const { data, error } = await supabase.from('chat_keys').select('user_id,public_key').in('user_id', ids)
  if (error) return out
  for (const r of (data ?? []) as { user_id: string; public_key: string }[]) out.set(r.user_id, r.public_key)
  return out
}
/**
 * All key changes go through audited, rate-limited database functions (and alert the owner); the tables accept no direct
 * writes. A database that does not have those functions yet (migration 14) gets the direct, grant-safe write below instead.
 */
async function publish(uid: string, publicKey: string, backup: Backup, recovery: RecoveryBackup | null) {
  const { error } = await supabase.rpc('publish_chat_key', { p_public: publicKey, p_backup: backup, p_recovery: recovery })
  if (!error) return
  if (!/publish_chat_key|PGRST202|42883|schema cache/i.test(`${error.code ?? ''} ${error.message}`)) throw error
  await publishKeys(supabase, uid, publicKey, backup)
}
type Db = Pick<typeof supabase, 'from'>
/**
 * Publishes my public key and its passphrase-encrypted backup.
 * chat_keys grants UPDATE only on (public_key, updated_at), and PostgREST's upsert also SETs user_id, which Postgres refuses
 * ("permission denied for table chat_keys") — that made "Turn on secure chat" fail for everyone. So: update my row, insert only
 * when there is none, and update again if another tab inserted first. The backup goes first: if publishing the key then fails,
 * the old key (if any) stays in place and this device simply asks again.
 */
export async function publishKeys(db: Db, uid: string, publicKey: string, backup: Backup) {
  const now = new Date().toISOString()
  const b = await db.from('chat_key_backups').upsert({ user_id: uid, backup, updated_at: now }, { onConflict: 'user_id' })
  if (b.error) throw b.error
  const update = () => db.from('chat_keys').update({ public_key: publicKey, updated_at: now }).eq('user_id', uid).select('user_id')
  const u = await update()
  if (u.error) throw u.error
  if (u.data?.length) return
  const i = await db.from('chat_keys').insert({ user_id: uid, public_key: publicKey, updated_at: now })
  if (!i.error) return
  if (i.error.code !== '23505') throw i.error
  const again = await update()
  if (again.error) throw again.error
}

export const MIN_PASSPHRASE = 10
export type KeyState = 'loading' | 'setup' | 'restore' | 'ready' | 'unsupported'
export interface ChatKeys {
  state: KeyState
  /** My published public key (when ready). */
  publicKey: string | null
  privateKey: CryptoKey | null
  /** Creates a new identity protected by this passphrase (also used to start over). Returns the recovery key, shown to the member once. */
  setup: (passphrase: string) => Promise<string>
  /** Restores the identity from the passphrase-encrypted backup. */
  restore: (passphrase: string) => Promise<void>
  /** Restores the identity with the recovery key instead, then protects it with a new passphrase. */
  restoreWithRecovery: (recoveryKey: string, newPassphrase: string) => Promise<string>
  /** Finishes a VYBE-assisted recovery (after the waiting period): imports the released key and sets a new passphrase. Returns a fresh recovery key. */
  finishVybeRecovery: (requestId: string, password: string, newPassphrase: string) => Promise<string>
  version: number
}

// Shared across components so every screen sees the same unlocked identity.
let current: { uid: string; key: Stored } | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(f => f())

/** Works out whether this device can already read/send encrypted chats, or needs the member to set up / restore keys. */
export function useChatKeys(): ChatKeys {
  const { uid } = useAuth()
  const [state, setState] = useState<KeyState>('loading')
  const [version, setVersion] = useState(0)
  const refresh = useCallback(async () => {
    if (!uid) return
    if (!e2eeSupported()) return setState('unsupported')
    try {
      const [local, server] = await Promise.all([loadLocal(uid).catch(() => undefined), sharedServerKey(uid).catch(() => 'error' as const)])
      if (server === 'error') return setState('unsupported')                      // migration not applied yet or offline: standard chat
      if (local && server && local.publicKey === server) { current = { uid, key: local }; keepStorage(); return setState('ready') }
      current = null
      // No key on the account yet: create one now, silently, like WhatsApp does when you register. Nothing to type.
      if (!server) {
        // Just set up, yet the server still shows no key: stop here (standard chat) instead of making a new key, telling
        // every screen, reading again and making another, many times a second. It is tried again after a minute.
        const joining = settingUp.has(uid)                                         // another screen is setting up now: share it
        if (!joining && Date.now() - (lastAutoSetup.get(uid) ?? 0) < AUTO_SETUP_GAP_MS) return setState('unsupported')
        setState('setup'); if (!joining) lastAutoSetup.set(uid, Date.now()); await autoSetup(uid); return void notify()
      }
      // A key exists on the server that this device does not hold (new phone, another browser, cleared storage): this device
      // asks one of the member's other devices for it (see useDeviceLink), or the member unlocks with a passphrase.
      setState('restore')
    } catch { setState(cur => (cur === 'setup' ? 'setup' : 'unsupported')) }
  }, [uid])
  useEffect(() => { setState('loading'); void refresh(); listeners.add(refresh); return () => { listeners.delete(refresh) } }, [refresh])

  const adopt = useCallback(async (uidNow: string, privateKey: CryptoKey, publicKey: string, pkcs8?: Uint8Array) => { await saveLocal(uidNow, await stored(privateKey, publicKey, pkcs8)); setVersion(v => v + 1); notify() }, [])
  const setup = useCallback(async (passphrase: string) => {
    if (!uid) throw new Error('Sign in first.')
    if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`)
    const id = await generateIdentity(), recoveryKey = newRecoveryKey()
    // Keep the private key on this device before the public key goes live, so this device can always read what is sent to it.
    await saveLocal(uid, await stored(id.privateKey, id.publicKey, id.pkcs8))
    await publish(uid, id.publicKey, await backupIdentity(id.pkcs8, passphrase, BACKUP_ITERATIONS), await backupWithRecoveryKey(id.pkcs8, recoveryKey))
    await adopt(uid, id.privateKey, id.publicKey, id.pkcs8)
    return recoveryKey
  }, [uid, adopt])
  const restore = useCallback(async (passphrase: string) => {
    if (!uid) throw new Error('Sign in first.')
    const backup = await ownBackup(uid)
    if (!backup.backup) throw new Error('There is no backup to restore. Start over to create new keys.')
    const { privateKey, pkcs8 } = await restoreIdentity(backup.backup, passphrase)
    const publicKey = await publicFromPkcs8(pkcs8)
    if (publicKey !== (await myServerKey(uid))) throw new Error('This backup does not match your current chat key. Start over to create new keys.')
    await adopt(uid, privateKey, publicKey, pkcs8)
  }, [uid, adopt])
  const reprotect = useCallback(async (pkcs8: Uint8Array, newPassphrase: string) => {
    if (newPassphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`)
    const recoveryKey = newRecoveryKey()
    const { error } = await supabase.rpc('update_chat_backups', { p_backup: await backupIdentity(pkcs8, newPassphrase, BACKUP_ITERATIONS), p_recovery: await backupWithRecoveryKey(pkcs8, recoveryKey) })
    if (error) throw error
    return recoveryKey
  }, [])
  const restoreWithRecovery = useCallback(async (recoveryKey: string, newPassphrase: string) => {
    if (!uid) throw new Error('Sign in first.')
    const backup = await ownBackup(uid)
    if (!backup.recovery) throw new Error('This account has no recovery key on file.')
    const { privateKey, pkcs8 } = await restoreWithRecoveryKey(backup.recovery, recoveryKey)
    const publicKey = await publicFromPkcs8(pkcs8)
    if (publicKey !== (await myServerKey(uid))) throw new Error('This recovery key does not match your current chat key.')
    const next = await reprotect(pkcs8, newPassphrase)                       // a forgotten passphrase is replaced right away
    await adopt(uid, privateKey, publicKey, pkcs8)
    return next
  }, [uid, adopt, reprotect])
  const finishVybeRecovery = useCallback(async (requestId: string, password: string, newPassphrase: string) => {
    if (!uid) throw new Error('Sign in first.')
    if (newPassphrase.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`)
    const out = await callFunction<{ pkcs8: string }>('chat-recovery', { action: 'complete', id: requestId, password })
    const pkcs8 = unb64(out.pkcs8)
    const publicKey = await publicFromPkcs8(pkcs8)
    if (publicKey !== (await myServerKey(uid))) throw new Error('The recovered key does not match your published key, so it was not used.')
    const next = await reprotect(pkcs8, newPassphrase)
    await adopt(uid, await lock(pkcs8), publicKey, pkcs8)
    pkcs8.fill(0)
    return next
  }, [uid, adopt, reprotect])

  const key = state === 'ready' && current?.uid === uid ? current.key : null
  return { state, publicKey: key?.publicKey ?? null, privateKey: key?.privateKey ?? null, setup, restore, restoreWithRecovery, finishVybeRecovery, version }
}

/* ---------------------------------------------------------------- per-conversation keys and "has this contact's key changed?" */
const convKeys = new Map<string, Promise<CryptoKey>>()
export function getConversationKey(privateKey: CryptoKey, myPublic: string, theirPublic: string, conversationId: string, myId: string, theirId: string) {
  const id = `${conversationId}|${myPublic}|${theirPublic}`
  let p = convKeys.get(id)
  if (!p) { p = conversationKey(privateKey, theirPublic, conversationId, myId, theirId); convKeys.set(id, p) }
  return p
}

const seenKey = (uid: string, peer: string) => `vybe:peerkey:${uid}:${peer}`
/** Trust on first use: remember a contact's key; report when it later changes so the member can re-verify. */
export async function checkPeerKey(uid: string, peer: string, pub: string): Promise<'new' | 'same' | 'changed'> {
  const fp = await keyFingerprint(pub)
  try {
    const prev = localStorage.getItem(seenKey(uid, peer))
    if (!prev) { localStorage.setItem(seenKey(uid, peer), fp); return 'new' }
    return prev === fp ? 'same' : 'changed'
  } catch { return 'same' }
}
export async function acceptPeerKey(uid: string, peer: string, pub: string) { try { localStorage.setItem(seenKey(uid, peer), await keyFingerprint(pub)) } catch { /* private mode */ } }


/* ---------------------------------------------------------------- recovery and security settings */
interface BackupRow { backup: Backup | null; recovery: RecoveryBackup | null; escrow: boolean }
async function ownBackup(uid: string): Promise<BackupRow> {
  const { data, error } = await supabase.from('chat_key_backups').select('backup,recovery,escrow').eq('user_id', uid).maybeSingle()
  if (error) throw error
  const r = data as BackupRow | null
  return { backup: r?.backup ?? null, recovery: r?.recovery ?? null, escrow: Boolean(r?.escrow) }
}
export interface RecoveryRequest { id: string; status: 'waiting' | 'completed' | 'cancelled' | 'expired'; created_at: string; ready_at: string; expires_at: string }
export interface SecurityEvent { id: string; action: string; created_at: string; detail: Record<string, unknown> }
export interface SecurityInfo { escrow: boolean; hasRecoveryKey: boolean; /** false for keys created automatically until the member sets a backup passphrase */ hasPassphrase: boolean; request: RecoveryRequest | null; events: SecurityEvent[] }
export async function securityInfo(uid: string): Promise<SecurityInfo> {
  await supabase.rpc('expire_recovery_requests')
  const [b, req, ev] = await Promise.all([
    ownBackup(uid),
    supabase.from('chat_recovery_requests').select('id,status,created_at,ready_at,expires_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(1),
    supabase.from('chat_key_events').select('id,action,created_at,detail').eq('user_id', uid).order('created_at', { ascending: false }).limit(20),
  ])
  return { escrow: b.escrow, hasRecoveryKey: Boolean(b.recovery), hasPassphrase: Boolean(b.backup && !(b.backup as Backup & { auto?: boolean }).auto), request: ((req.data ?? [])[0] as RecoveryRequest | undefined) ?? null, events: (ev.data ?? []) as SecurityEvent[] }
}
export const refreshChatKeys = () => notify()

/** Opens the passphrase backup to get the raw key. Only used for actions that must re-wrap it; the bytes live in memory for a moment. */
async function unlockPkcs8(uid: string, passphrase: string): Promise<Uint8Array> {
  if (!passphrase) { const k = await devicePkcs8(uid); if (k) return k; throw new Error('Enter your chat passphrase.') }
  const { backup } = await ownBackup(uid)
  if (!backup) throw new Error('There is no backup on file.')
  return (await restoreIdentity(backup, passphrase)).pkcs8
}
/** Replace the passphrase (needs the current one) and issue a new recovery key. */
export async function changePassphrase(uid: string, current: string, next: string): Promise<string> {
  if (next.length < MIN_PASSPHRASE) throw new Error(`Use at least ${MIN_PASSPHRASE} characters.`)
  const pkcs8 = await unlockPkcs8(uid, current), recoveryKey = newRecoveryKey()
  const { error } = await supabase.rpc('update_chat_backups', { p_backup: await backupIdentity(pkcs8, next, BACKUP_ITERATIONS), p_recovery: await backupWithRecoveryKey(pkcs8, recoveryKey) })
  pkcs8.fill(0)
  if (error) throw error
  return recoveryKey
}
/** Issue a brand-new recovery key (the old one stops working). Needs the passphrase. */
export async function newRecoveryKeyFor(uid: string, passphrase: string): Promise<string> {
  const pkcs8 = await unlockPkcs8(uid, passphrase), recoveryKey = newRecoveryKey()
  const { error } = await supabase.rpc('update_chat_backups', { p_recovery: await backupWithRecoveryKey(pkcs8, recoveryKey) })
  pkcs8.fill(0)
  if (error) throw error
  return recoveryKey
}
export async function escrowAvailable(): Promise<boolean> {
  try { return Boolean((await callFunction<{ available: boolean }>('chat-recovery', { action: 'available' })).available) } catch { return false }
}
export async function enableEscrow(uid: string, passphrase: string) {
  const pkcs8 = await unlockPkcs8(uid, passphrase)
  try { await callFunction('chat-recovery', { action: 'enable', pkcs8: b64(pkcs8) }) } finally { pkcs8.fill(0) }
}
export const disableEscrow = () => callFunction('chat-recovery', { action: 'disable' })
export const requestVybeRecovery = (password: string) => callFunction<{ id: string; ready_at: string }>('chat-recovery', { action: 'request', password })
export async function cancelRecovery(id: string) {
  const { error } = await supabase.rpc('cancel_recovery_request', { p_id: id })
  if (error) throw error
}

/* ---------------------------------------------------------------- automatic keys (no passphrase), like WhatsApp */
let persisted = false
/** Asks the browser not to clear this site's storage under pressure, so the chat key stays on this device. */
function keepStorage() { if (persisted) return; persisted = true; void navigator.storage?.persist?.().catch(() => {}) }

/** When this page last created a chat key for the account without being asked (see refresh in useChatKeys). */
const lastAutoSetup = new Map<string, number>()
export const AUTO_SETUP_GAP_MS = 60_000
const settingUp = new Map<string, Promise<void>>()
/**
 * The first time an account uses chat, its key is created on this device and published, with nothing to type. Its server
 * backup is sealed with a random secret that is thrown away (marked `auto`), so nobody, VYBE included, can open it: like
 * WhatsApp, chat history lives on the member's devices. A backup passphrase can be added later in Chat security.
 */
function autoSetup(uid: string): Promise<void> {
  let p = settingUp.get(uid)
  if (p) return p
  const go = async () => {
    if (await myServerKey(uid)) return                       // another tab or device created it a moment ago
    const id = await generateIdentity()
    const secret = b64(crypto.getRandomValues(new Uint8Array(32)))
    const backup = { ...(await backupIdentity(id.pkcs8, secret, 100_000)), auto: true } as Backup
    await saveLocal(uid, await stored(id.privateKey, id.publicKey, id.pkcs8))
    await publish(uid, id.publicKey, backup, null)
    id.pkcs8.fill(0)
  }
  const locks = (navigator as Navigator & { locks?: { request: (name: string, f: () => Promise<void>) => Promise<void> } }).locks
  p = (locks?.request ? locks.request(`vybe-e2ee-setup:${uid}`, go) : go()).finally(() => settingUp.delete(uid))
  settingUp.set(uid, p)
  return p
}

/** The chat key held on this device, for re-sealing it (new device, backup passphrase). Null on devices set up before sealing existed. */
export async function devicePkcs8(uid: string): Promise<Uint8Array | null> {
  const local = await loadLocal(uid).catch(() => undefined)
  if (!local?.sealed) return null
  try { return await openOnDevice(local.sealed) } catch { return null }
}
/** Whether this device can approve a new device or set a backup passphrase without typing the old one. */
export async function deviceHoldsKey(uid: string): Promise<boolean> {
  const local = await loadLocal(uid).catch(() => undefined)
  return Boolean(local?.sealed)
}

/* ---------------------------------------------------------------- linking a new device */
interface SavedLink { id: string; privateKey: CryptoKey; publicKey: string; created: number }
const LINK = (uid: string) => `link:${uid}`
const loadLink = (uid: string) => idb<SavedLink | undefined>('readonly', s => s.get(LINK(uid))).catch(() => undefined)
const dropLink = (uid: string) => idb('readwrite', s => s.delete(LINK(uid))).catch(() => {})

/** e.g. "Chrome on Android", "VYBE app on Android", "Safari on iPhone". Shown on the member's other devices. */
export function deviceLabel(native = false): string {
  const ua = navigator.userAgent
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iPhone' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux|CrOS/.test(ua) ? 'Linux' : 'a device'
  const app = native ? 'VYBE app' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser'
  return `${app} on ${os}`
}

/** This (new) device asks the member's other devices for the chat key. Reuses its open request after a reload. */
export async function requestDeviceLink(uid: string, label: string): Promise<{ id: string; code: string }> {
  const saved = await loadLink(uid)
  if (saved && Date.now() - saved.created < 14 * 60_000) return { id: saved.id, code: await linkCode(saved.publicKey) }
  const pair = await linkKeyPair()
  const { data, error } = await supabase.rpc('chat_link_request', { p_device_key: pair.publicKey, p_label: label })
  if (error) throw error
  const id = data as string
  await idb('readwrite', s => s.put({ id, privateKey: pair.privateKey, publicKey: pair.publicKey, created: Date.now() } satisfies SavedLink, LINK(uid)))
  return { id, code: await linkCode(pair.publicKey) }
}
export type LinkStatus = 'pending' | 'approved' | 'denied' | 'expired'
/** Collects the answer. On approval the key is opened, checked against the account's published key and kept on this device. */
export async function checkDeviceLink(uid: string): Promise<LinkStatus> {
  const saved = await loadLink(uid)
  if (!saved) return 'expired'
  const { data, error } = await supabase.rpc('chat_link_take', { p_id: saved.id })
  if (error) throw error
  const row = ((data ?? []) as { status: string; payload: string | null }[])[0]
  if (!row || row.status === 'pending') return row ? 'pending' : 'expired'
  await dropLink(uid)
  if (row.status !== 'approved' || !row.payload) return row.status === 'denied' ? 'denied' : 'expired'
  const pkcs8 = await openFromDevice(row.payload, saved.privateKey, saved.id, uid)
  try {
    const publicKey = await publicFromPkcs8(pkcs8)
    if (publicKey !== (await myServerKey(uid))) throw new Error('The key from your other device does not match your account. Try again.')
    await saveLocal(uid, await stored(await lock(pkcs8), publicKey, pkcs8))
  } finally { pkcs8.fill(0) }
  notify()
  return 'approved'
}
/** Forget this device's open request (e.g. the member unlocked with a passphrase instead). */
export const cancelDeviceLink = (uid: string) => dropLink(uid)

export interface LinkRequest { id: string; label: string; device_key: string; created_at: string; expires_at: string; code: string }
/** Requests from the member's new devices that this device can answer (only devices that hold the key). */
export async function pendingDeviceLinks(uid: string): Promise<LinkRequest[]> {
  if (!(await deviceHoldsKey(uid))) return []
  const own = await loadLink(uid)
  const { data, error } = await supabase.from('chat_device_links').select('id,label,device_key,created_at,expires_at')
    .eq('user_id', uid).eq('status', 'pending').gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(5)
  if (error) return []
  const rows = ((data ?? []) as Omit<LinkRequest, 'code'>[]).filter(r => r.id !== own?.id)
  return Promise.all(rows.map(async r => ({ ...r, code: await linkCode(r.device_key) })))
}
/** Approve (seal the key for that device only) or refuse a new device. */
export async function answerDeviceLink(uid: string, req: LinkRequest, allow: boolean) {
  if (!allow) { const { error } = await supabase.rpc('chat_link_answer', { p_id: req.id, p_payload: null }); if (error) throw error; return }
  const [local, server] = await Promise.all([loadLocal(uid), myServerKey(uid)])
  if (!local || local.publicKey !== server) throw new Error('This device no longer has your current chat key.')
  const pkcs8 = await devicePkcs8(uid)
  if (!pkcs8) throw new Error('This device cannot share your chat key. Unlock with your passphrase on the new device instead.')
  try {
    const payload = await sealForDevice(pkcs8, req.device_key, req.id, uid)
    const { error } = await supabase.rpc('chat_link_answer', { p_id: req.id, p_payload: payload })
    if (error) throw error
  } finally { pkcs8.fill(0) }
}
