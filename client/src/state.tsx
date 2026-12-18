import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { api, ApiError, setToken, getToken, uploadWithProgress, downloadWithProgress } from './lib/api';
import * as C from './lib/crypto';
import type {
  Me, PublicUser, Conversation, Message, Payload, MediaMeta, AppConfig, CallRecord, ActiveCall,
  Translation, UserSettings, Privacy,
} from './lib/types';
import { formatDuration, urlBase64ToUint8Array } from './lib/util';

/* module-level caches (session only, in memory) */
const decryptCache = new Map<string, Payload | null>();
const mediaUrlCache = new Map<string, string>();
export function clearDecryptCache(id?: string) {
  if (!id) return decryptCache.clear();
  for (const k of [...decryptCache.keys()]) if (k.startsWith(id + ':')) decryptCache.delete(k);
}

export type BootState = 'loading' | 'anon' | 'locked' | 'authed';
export interface Toast { id: string; text: string; kind: 'info' | 'error' | 'ok'; }
export interface IncomingCall { callId: string; conversationId: string; from: PublicUser; kind: 'voice' | 'video'; sdp: string; }
export interface UploadFile { file: Blob; name: string; mime: string; kind: 'image' | 'video' | 'audio' | 'file'; duration?: number; waveform?: number[]; }
export interface SendOpts { replyTo?: string; forwardedFrom?: string; files?: UploadFile[]; onProgress?: (pct: number) => void; }

interface AppValue {
  boot: BootState;
  me: Me | null;
  config: AppConfig | null;
  connected: boolean;
  conversations: Conversation[];
  messages: Record<string, Message[]>;
  hasMore: Record<string, boolean>;
  presence: Record<string, { online?: boolean; lastSeen?: number | null; at: number }>;
  typing: Record<string, Record<string, number>>;
  toasts: Toast[];
  calls: CallRecord[];
  incomingCall: IncomingCall | null;
  activeCall: ActiveCall | null;
  translations: Record<string, Translation>;
  statusTick: number;
  activeConvId: string | null;
  setActiveConvId: (id: string | null) => void;
  toast: (text: string, kind?: Toast['kind']) => void;
  dismissToast: (id: string) => void;
  // auth
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, displayName: string, password: string) => Promise<{ recoveryCode: string }>;
  unlock: (password: string) => Promise<void>;
  recover: (username: string, code: string, newPassword: string) => Promise<{ recoveryCode: string }>;
  logout: () => Promise<void>;
  // profile
  updateProfile: (patch: { displayName?: string; bio?: string; avatar?: string | null }) => Promise<void>;
  uploadAvatar: (file: File) => Promise<void>;
  updatePrivacy: (patch: Partial<Privacy>) => Promise<void>;
  updateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  refreshMe: () => Promise<void>;
  // chats
  refreshConversations: () => Promise<void>;
  openConversation: (id: string) => Promise<void>;
  loadOlder: (id: string) => Promise<void>;
  sendMessage: (convId: string, payload: Payload, opts?: SendOpts) => Promise<Message>;
  editMessage: (convId: string, msg: Message, newText: string) => Promise<void>;
  deleteMessage: (convId: string, msg: Message) => Promise<void>;
  react: (convId: string, msg: Message, emoji: string) => Promise<void>;
  forwardMessage: (msg: Message, conv: Conversation, targetIds: string[]) => Promise<void>;
  markRead: (convId: string, upToSeq: number) => void;
  notifyTyping: (convId: string) => void;
  decryptMessage: (msg: Message, conv: Conversation) => Payload | null;
  loadEncryptedMedia: (attId: string, meta: MediaMeta, onProgress?: (p: number) => void) => Promise<string>;
  loadStatusMedia: (url: string, onProgress?: (p: number) => void) => Promise<string>;
  startDirect: (userId: string) => Promise<Conversation>;
  createGroup: (name: string, description: string, memberIds: string[]) => Promise<Conversation>;
  updateGroup: (convId: string, patch: { name?: string; description?: string; avatar?: null }) => Promise<void>;
  setGroupAvatar: (convId: string, file: File) => Promise<void>;
  addMembers: (convId: string, userIds: string[]) => Promise<void>;
  removeMember: (convId: string, userId: string) => Promise<void>;
  setRole: (convId: string, userId: string, role: 'admin' | 'member') => Promise<void>;
  setInvite: (convId: string, enabled: boolean) => Promise<{ inviteToken: string | null }>;
  joinInvite: (token: string) => Promise<Conversation>;
  setChatSettings: (convId: string, patch: { pinned?: boolean; archived?: boolean; mutedUntil?: number }) => Promise<void>;
  deleteConversation: (convId: string) => Promise<void>;
  // translation
  translateMessage: (msg: Message) => Promise<void>;
  toggleOriginal: (msgId: string) => void;
  // status / calls
  bumpStatuses: () => void;
  refreshCalls: () => Promise<void>;
  startCall: (convId: string, kind: 'voice' | 'video') => Promise<void>;
  acceptCall: () => Promise<void>;
  rejectCall: () => void;
  endCall: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  switchCamera: () => Promise<void>;
  // push
  enablePush: () => Promise<void>;
  disablePush: () => Promise<void>;
  pushState: 'unknown' | 'enabled' | 'disabled' | 'unsupported';
  checkPush: () => Promise<void>;
}

const AppCtx = createContext<AppValue | null>(null);
export function useApp(): AppValue {
  const v = useContext(AppCtx);
  if (!v) throw new Error('useApp outside provider');
  return v;
}

function mergeMessages(existing: Message[] | undefined, incoming: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const m of existing || []) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}
function parsePayload(text: string | null): Payload | null {
  if (text == null) return null;
  try {
    const p = JSON.parse(text);
    if (p && typeof p === 'object' && ('x' in p || 'a' in p)) return p as Payload;
  } catch { /* plain text legacy */ }
  return { x: text };
}
function mediaError(e: any): string {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Permission was denied. Allow camera and microphone access in your browser settings.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera or microphone was found on this device.';
  if (n === 'NotReadableError') return 'Your camera or microphone is being used by another app.';
  return 'Camera or microphone could not be started.';
}
const uid = () => Math.random().toString(36).slice(2, 10);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [boot, setBoot] = useState<BootState>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [connected, setConnected] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [hasMore, setHasMore] = useState<Record<string, boolean>>({});
  const [presence, setPresence] = useState<Record<string, { online?: boolean; lastSeen?: number | null; at: number }>>({});
  const [typing, setTyping] = useState<Record<string, Record<string, number>>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [translations, setTranslations] = useState<Record<string, Translation>>({});
  const [statusTick, setStatusTick] = useState(0);
  const [activeConvId, setActiveConvIdState] = useState<string | null>(null);
  const [pushState, setPushState] = useState<AppValue['pushState']>('unknown');

  const keysRef = useRef<C.KeyPair | null>(null);
  const meRef = useRef<Me | null>(null);
  const cfgRef = useRef<AppConfig | null>(null);
  const convsRef = useRef<Conversation[]>([]);
  const msgsRef = useRef<Record<string, Message[]>>({});
  const socketRef = useRef<Socket | null>(null);
  const activeConvRef = useRef<string | null>(null);
  const incomingRef = useRef<IncomingCall | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const callCtx = useRef<{ pc: RTCPeerConnection | null; callId: string; localStream: MediaStream | null; pendingIce: RTCIceCandidateInit[]; pendingRemoteIce: RTCIceCandidateInit[] }>({
    pc: null, callId: '', localStream: null, pendingIce: [], pendingRemoteIce: [],
  });
  const typingSentAt = useRef<Record<string, number>>({});
  const h = useRef<any>({});

  convsRef.current = conversations;
  msgsRef.current = messages;
  meRef.current = me;
  cfgRef.current = config;
  incomingRef.current = incomingCall;
  activeCallRef.current = activeCall;

  /* ---------------- toasts ---------------- */
  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = uid();
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const applyMe = useCallback((u: Me) => {
    meRef.current = u;
    setMe(u);
  }, []);

  const persistKey = useCallback((privateKey: Uint8Array, user: Me) => {
    sessionStorage.setItem('vyro_sk', C.b64(privateKey));
    keysRef.current = { publicKey: C.unb64(user.publicKey), privateKey };
    decryptCache.clear();
  }, []);

  const refreshMe = useCallback(async () => {
    const { user } = await api<{ user: Me }>('GET', '/api/me');
    applyMe(user);
  }, [applyMe]);

  /* ---------------- theme ---------------- */
  useEffect(() => {
    const pref = me?.settings.theme || 'system';
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [me?.settings.theme]);

  /* ---------------- socket handlers (registered through refs to avoid stale closures) ---------------- */
  const refreshPresence = useCallback(() => {
    const s = socketRef.current;
    if (!s?.connected) return;
    const ids = new Set<string>();
    for (const c of convsRef.current) for (const m of c.members) if (m.id !== meRef.current?.id) ids.add(m.id);
    if (!ids.size) return;
    s.emit('presence:query', { userIds: [...ids].slice(0, 200) }, (list: any[]) => {
      if (!Array.isArray(list)) return;
      const now = Date.now();
      setPresence((prev) => {
        const next = { ...prev };
        for (const p of list) next[p.userId] = { online: p.online, lastSeen: p.lastSeen ?? null, at: now };
        return next;
      });
    });
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await api<{ conversations: Conversation[] }>('GET', '/api/conversations');
      setConversations(res.conversations);
      convsRef.current = res.conversations;
      setTimeout(refreshPresence, 50);
    } catch { /* the global handlers show auth errors */ }
  }, [refreshPresence]);

  const refreshCalls = useCallback(async () => {
    try {
      const res = await api<{ calls: CallRecord[] }>('GET', '/api/calls');
      setCalls(res.calls);
    } catch { /* ignore */ }
  }, []);

  const upsertConversation = useCallback((conv: Conversation) => {
    setConversations((prev) => {
      const exists = prev.some((c) => c.id === conv.id);
      const next = exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
      convsRef.current = next;
      return next;
    });
  }, []);

  const addMessageLocal = useCallback((convId: string, msg: Message, own: boolean) => {
    setMessages((prev) => {
      const list = prev[convId];
      if (!list) return prev;
      if (list.some((m) => m.id === msg.id)) return prev;
      return { ...prev, [convId]: [...list, msg] };
    });
    setConversations((prev) => {
      const next = prev.map((c) => (c.id === convId ? { ...c, lastMessage: msg, updatedAt: Date.now() } : c));
      convsRef.current = next;
      return next;
    });
    if (!own) {
      const conv = convsRef.current.find((c) => c.id === convId);
      if (!conv) refreshConversations();
    }
  }, [refreshConversations]);

  const markRead = useCallback((convId: string, upToSeq: number) => {
    if (!upToSeq) return;
    const current = convsRef.current.find((c) => c.id === convId);
    if (!current) return;
    const newRead = Math.max(current.lastReadSeq, upToSeq);
    // Nothing to do: no state change and no socket traffic (prevents render loops).
    if (newRead === current.lastReadSeq && current.unread === 0 && upToSeq <= current.lastReadSeq) return;
    const advanced = upToSeq > current.lastReadSeq;
    const s = socketRef.current;
    if (s?.connected && advanced) s.emit('read', { conversationId: convId, upToSeq });
    if (newRead === current.lastReadSeq && current.unread === 0) return;
    setConversations((prev) => {
      let changed = false;
      const next = prev.map((c) => {
        if (c.id !== convId) return c;
        const lastReadSeq = Math.max(c.lastReadSeq, upToSeq);
        if (lastReadSeq === c.lastReadSeq && c.unread === 0) return c;
        changed = true;
        return { ...c, unread: 0, lastReadSeq };
      });
      if (!changed) return prev;
      convsRef.current = next;
      return next;
    });
  }, []);

  const decryptMessage = useCallback((msg: Message, conv: Conversation): Payload | null => {
    if (msg.deletedAt) return null;
    if (msg.kind === 'system') return { x: msg.cipher || '' };
    const keys = keysRef.current;
    const myId = meRef.current?.id;
    if (!keys || !myId) return null;
    const ck = `${msg.id}:${msg.editedAt || 0}`;
    if (decryptCache.has(ck)) return decryptCache.get(ck) ?? null;
    let plain: string | null = null;
    if (conv.type === 'direct') {
      if (msg.senderId === myId) {
        const self = msg.envelopes?.[0] as any;
        plain = C.decryptBox(self?.key ?? null, self?.nonce ?? null, keys, '', true);
      } else {
        const other = conv.members.find((m) => m.id === msg.senderId) || conv.members.find((m) => m.id !== myId);
        plain = other?.publicKey ? C.decryptBox(msg.cipher, msg.nonce, keys, other.publicKey, false) : null;
      }
    } else {
      plain = C.decryptGroup(msg.cipher, msg.nonce, msg.envelopes, keys, myId);
    }
    const payload = parsePayload(plain);
    decryptCache.set(ck, payload);
    return payload;
  }, []);

  const translateMessage = useCallback(async (msg: Message) => {
    const conv = convsRef.current.find((c) => c.id === msg.conversationId);
    if (!conv) return;
    const payload = decryptMessage(msg, conv);
    const text = payload?.x;
    if (!text) return;
    const target = meRef.current?.settings.language || 'en';
    setTranslations((t) => ({ ...t, [msg.id]: { text: '', detected: null, target, showOriginal: false, loading: true } }));
    try {
      const r = await api('POST', '/api/translate', { text, target });
      setTranslations((t) => ({ ...t, [msg.id]: { text: r.translated, detected: r.detected, target, showOriginal: false, loading: false, same: !!r.sameLanguage } }));
    } catch (e: any) {
      setTranslations((t) => ({ ...t, [msg.id]: { text: '', detected: null, target, showOriginal: false, loading: false, error: e?.message || 'Translation failed.' } }));
    }
  }, [decryptMessage]);

  const toggleOriginal = useCallback((msgId: string) => {
    setTranslations((t) => (t[msgId] ? { ...t, [msgId]: { ...t[msgId], showOriginal: !t[msgId].showOriginal } } : t));
  }, []);

  /* ---------------- media ---------------- */
  const loadEncryptedMedia = useCallback(async (attId: string, meta: MediaMeta, onProgress?: (p: number) => void): Promise<string> => {
    const hit = mediaUrlCache.get(attId);
    if (hit) return hit;
    const blob = await downloadWithProgress('/api/attachments/' + attId, onProgress);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const plain = C.decryptBytes(bytes, meta.key, meta.nonce);
    const url = URL.createObjectURL(new Blob([plain as unknown as BlobPart], { type: meta.mime || 'application/octet-stream' }));
    mediaUrlCache.set(attId, url);
    return url;
  }, []);
  const loadStatusMedia = useCallback(async (url: string, onProgress?: (p: number) => void): Promise<string> => {
    const hit = mediaUrlCache.get(url);
    if (hit) return hit;
    const blob = await downloadWithProgress(url, onProgress);
    const obj = URL.createObjectURL(blob);
    mediaUrlCache.set(url, obj);
    return obj;
  }, []);

  /* ---------------- chat actions ---------------- */
  const openConversation = useCallback(async (convId: string) => {
    activeConvRef.current = convId;
    setActiveConvIdState(convId);
    try {
      const res = await api<{ messages: Message[]; hasMore: boolean }>('GET', `/api/conversations/${convId}/messages?limit=40`);
      setMessages((prev) => ({ ...prev, [convId]: mergeMessages(prev[convId], res.messages) }));
      setHasMore((prev) => ({ ...prev, [convId]: res.hasMore }));
      const last = res.messages[res.messages.length - 1];
      if (last) markRead(convId, last.seq);
      else markRead(convId, 0);
    } catch (e: any) {
      toast(e?.message || 'Could not load messages.', 'error');
    }
  }, [markRead, toast]);

  const loadOlder = useCallback(async (convId: string) => {
    const list = msgsRef.current[convId];
    if (!list || !list.length) return;
    const first = list[0];
    try {
      const res = await api<{ messages: Message[]; hasMore: boolean }>('GET', `/api/conversations/${convId}/messages?before=${first.seq}&limit=40`);
      setMessages((prev) => ({ ...prev, [convId]: mergeMessages(prev[convId], res.messages) }));
      setHasMore((prev) => ({ ...prev, [convId]: res.hasMore }));
    } catch (e: any) {
      toast(e?.message || 'Could not load older messages.', 'error');
    }
  }, [toast]);

  const buildCipher = useCallback((conv: Conversation, plaintext: string) => {
    const keys = keysRef.current;
    const myId = meRef.current?.id;
    if (!keys || !myId) throw new Error('Encryption keys are locked.');
    if (conv.type === 'direct') {
      const other = conv.members.find((m) => m.id !== myId);
      if (!other?.publicKey) throw new Error('This contact has no encryption key yet.');
      const d = C.encryptDirect(plaintext, keys, other.publicKey);
      return { cipher: d.cipher, nonce: d.nonce, envelopes: [{ userId: myId, key: d.selfCipher, nonce: d.selfNonce }] };
    }
    const memberKeys = conv.members.filter((m) => m.publicKey).map((m) => ({ userId: m.id, publicKey: m.publicKey! }));
    if (!memberKeys.some((m) => m.userId === myId)) {
      const myPub = C.b64(keys.publicKey);
      memberKeys.push({ userId: myId, publicKey: myPub });
    }
    return C.encryptGroup(plaintext, memberKeys);
  }, []);

  const sendMessage = useCallback(async (convId: string, payload: Payload, opts?: SendOpts): Promise<Message> => {
    const conv = convsRef.current.find((c) => c.id === convId);
    if (!conv) throw new Error('Conversation not found.');
    const mediaMeta: MediaMeta[] = [];
    const attachmentIds: string[] = [];
    const files = opts?.files || [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const bytes = new Uint8Array(await f.file.arrayBuffer());
      const enc = C.encryptBytes(bytes);
      const form = new FormData();
      form.append('file', new Blob([enc.data as unknown as BlobPart], { type: 'application/octet-stream' }), 'enc.bin');
      form.append('purpose', 'chat');
      form.append('conversationId', convId);
      form.append('kind', f.kind);
      form.append('name', f.name);
      form.append('mime', f.mime);
      form.append('encrypted', '1');
      const up = await uploadWithProgress<any>('/api/attachments', form, (p) => opts?.onProgress?.(p));
      attachmentIds.push(up.id);
      mediaMeta.push({ key: enc.key, nonce: enc.nonce, name: f.name, mime: f.mime, size: f.file.size, kind: f.kind, duration: f.duration, waveform: f.waveform });
    }
    const clean: Payload = {};
    if (payload.x !== undefined && payload.x !== '') clean.x = payload.x;
    if (mediaMeta.length) clean.a = mediaMeta;
    const cipher = buildCipher(conv, JSON.stringify(clean));
    const body: any = { kind: mediaMeta.length ? 'media' : 'text', ...cipher, attachmentIds };
    if (opts?.replyTo) body.replyTo = opts.replyTo;
    if (opts?.forwardedFrom) body.forwardedFrom = opts.forwardedFrom;
    const res = await api<{ message: Message }>('POST', `/api/conversations/${convId}/messages`, body);
    if (!mediaMeta.length) {
      // cache the plaintext so the sender sees it instantly
      decryptCache.set(`${res.message.id}:0`, clean);
    }
    addMessageLocal(convId, res.message, true);
    return res.message;
  }, [buildCipher, addMessageLocal]);

  const editMessage = useCallback(async (convId: string, msg: Message, newText: string) => {
    const conv = convsRef.current.find((c) => c.id === convId);
    if (!conv) return;
    const old = decryptMessage(msg, conv);
    const clean: Payload = { x: newText };
    if (old?.a?.length) clean.a = old.a;
    const cipher = buildCipher(conv, JSON.stringify(clean));
    const res = await api<{ message: Message }>('PATCH', `/api/messages/${msg.id}`, cipher);
    clearDecryptCache(msg.id);
    if (res.message.kind === 'media') decryptCache.set(`${res.message.id}:${res.message.editedAt || 0}`, clean);
    setMessages((prev) => prev[convId] ? { ...prev, [convId]: prev[convId].map((m) => (m.id === msg.id ? res.message : m)) } : prev);
    setConversations((prev) => prev.map((c) => (c.id === convId && c.lastMessage?.id === msg.id ? { ...c, lastMessage: res.message } : c)));
    setTranslations((t) => { if (!t[msg.id]) return t; const next = { ...t }; delete next[msg.id]; return next; });
  }, [buildCipher, decryptMessage]);

  const deleteMessage = useCallback(async (convId: string, msg: Message) => {
    const res = await api<{ message: Message }>('DELETE', `/api/messages/${msg.id}`);
    clearDecryptCache(msg.id);
    setMessages((prev) => prev[convId] ? { ...prev, [convId]: prev[convId].map((m) => (m.id === msg.id ? { ...res.message, reactions: [], deliveredBy: [], readBy: [] } : m)) } : prev);
    setConversations((prev) => prev.map((c) => (c.id === convId && c.lastMessage?.id === msg.id ? { ...c, lastMessage: res.message } : c)));
    setTranslations((t) => { if (!t[msg.id]) return t; const next = { ...t }; delete next[msg.id]; return next; });
  }, []);

  const react = useCallback(async (convId: string, msg: Message, emoji: string) => {
    const res = await api<{ reactions: Message['reactions'] }>('POST', `/api/messages/${msg.id}/reactions`, { emoji });
    setMessages((prev) => prev[convId] ? { ...prev, [convId]: prev[convId].map((m) => (m.id === msg.id ? { ...m, reactions: res.reactions } : m)) } : prev);
  }, []);

  const forwardMessage = useCallback(async (msg: Message, conv: Conversation, targetIds: string[]) => {
    const payload = decryptMessage(msg, conv);
    if (!payload) throw new Error('This message cannot be decrypted here, so it cannot be forwarded.');
    const senderName = conv.members.find((m) => m.id === msg.senderId)?.displayName || 'VYRO user';
    for (const targetId of targetIds) {
      let files: UploadFile[] | undefined;
      if (msg.kind === 'media' && payload.a?.length) {
        files = [];
        for (let i = 0; i < payload.a.length; i++) {
          const meta = payload.a[i];
          const att = msg.attachments?.find((a) => a.id === msg.attachmentIds[i]);
          if (!att) continue;
          const url = await loadEncryptedMedia(att.id, meta);
          const blob = await (await fetch(url)).blob();
          files.push({ file: blob, name: meta.name, mime: meta.mime, kind: meta.kind, duration: meta.duration, waveform: meta.waveform });
        }
      }
      await sendMessage(targetId, { x: payload.x || '' }, { forwardedFrom: senderName, files });
    }
  }, [decryptMessage, loadEncryptedMedia, sendMessage]);

  const notifyTyping = useCallback((convId: string) => {
    const now = Date.now();
    if (now - (typingSentAt.current[convId] || 0) < 2200) return;
    typingSentAt.current[convId] = now;
    socketRef.current?.emit('typing', { conversationId: convId });
  }, []);

  /* ---------------- conversation actions ---------------- */
  const startDirect = useCallback(async (userId: string): Promise<Conversation> => {
    const res = await api<{ conversation: Conversation }>('POST', '/api/conversations/direct', { userId });
    upsertConversation(res.conversation);
    return res.conversation;
  }, [upsertConversation]);
  const createGroup = useCallback(async (name: string, description: string, memberIds: string[]): Promise<Conversation> => {
    const res = await api<{ conversation: Conversation }>('POST', '/api/conversations/group', { name, description, memberIds });
    upsertConversation(res.conversation);
    return res.conversation;
  }, [upsertConversation]);
  const updateGroup = useCallback(async (convId: string, patch: { name?: string; description?: string; avatar?: null }) => {
    const res = await api<{ conversation: Conversation }>('PATCH', `/api/conversations/${convId}`, patch);
    upsertConversation(res.conversation);
  }, [upsertConversation]);
  const setGroupAvatar = useCallback(async (convId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await api<{ conversation: Conversation }>('POST', `/api/conversations/${convId}/avatar`, form);
    upsertConversation(res.conversation);
  }, [upsertConversation]);
  const addMembers = useCallback(async (convId: string, userIds: string[]) => {
    const res = await api<{ conversation: Conversation }>('POST', `/api/conversations/${convId}/members`, { userIds });
    upsertConversation(res.conversation);
  }, [upsertConversation]);
  const removeMember = useCallback(async (convId: string, userId: string) => {
    await api('DELETE', `/api/conversations/${convId}/members/${userId}`);
    if (userId === meRef.current?.id) {
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConvRef.current === convId) { activeConvRef.current = null; setActiveConvIdState(null); }
    } else {
      const conv = convsRef.current.find((c) => c.id === convId);
      if (conv) upsertConversation({ ...conv, members: conv.members.filter((m) => m.id !== userId), memberCount: conv.memberCount - 1 });
    }
  }, [upsertConversation]);
  const setRole = useCallback(async (convId: string, userId: string, role: 'admin' | 'member') => {
    const res = await api<{ conversation: Conversation }>('PATCH', `/api/conversations/${convId}/members/${userId}`, { role });
    upsertConversation(res.conversation);
  }, [upsertConversation]);
  const setInvite = useCallback(async (convId: string, enabled: boolean) => {
    const res = await api<{ enabled: boolean; inviteToken: string | null }>('POST', `/api/conversations/${convId}/invite`, { enabled });
    setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, inviteToken: res.inviteToken || undefined } : c)));
    return res;
  }, []);
  const joinInvite = useCallback(async (token: string): Promise<Conversation> => {
    const res = await api<{ conversation: Conversation }>('POST', `/api/invites/${encodeURIComponent(token)}/join`);
    upsertConversation(res.conversation);
    return res.conversation;
  }, [upsertConversation]);
  const setChatSettings = useCallback(async (convId: string, patch: { pinned?: boolean; archived?: boolean; mutedUntil?: number }) => {
    const res = await api<{ conversation: Conversation }>('PATCH', `/api/conversations/${convId}/me`, patch);
    upsertConversation(res.conversation);
  }, [upsertConversation]);
  const deleteConversation = useCallback(async (convId: string) => {
    await api('DELETE', `/api/conversations/${convId}`);
    setConversations((prev) => prev.filter((c) => c.id !== convId));
    setMessages((prev) => { const n = { ...prev }; delete n[convId]; return n; });
    if (activeConvRef.current === convId) { activeConvRef.current = null; setActiveConvIdState(null); }
  }, []);

  /* ---------------- profile actions ---------------- */
  const updateProfile = useCallback(async (patch: { displayName?: string; bio?: string; avatar?: string | null }) => {
    const res = await api<{ user: Me }>('PATCH', '/api/me', patch);
    applyMe(res.user);
  }, [applyMe]);
  const uploadAvatar = useCallback(async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await api<{ user: Me }>('POST', '/api/me/avatar', form);
    applyMe(res.user);
  }, [applyMe]);
  const updatePrivacy = useCallback(async (patch: Partial<Privacy>) => {
    const res = await api<{ user: Me }>('PATCH', '/api/me/privacy', patch);
    applyMe(res.user);
  }, [applyMe]);
  const updateSettings = useCallback(async (patch: Partial<UserSettings>) => {
    const res = await api<{ user: Me }>('PATCH', '/api/me/settings', patch);
    applyMe(res.user);
  }, [applyMe]);
  const changePassword = useCallback(async (current: string, next: string) => {
    const keys = keysRef.current;
    if (!keys) throw new Error('Encryption keys are locked.');
    const wrapped = C.wrapPrivateKey(keys.privateKey, next);
    await api('POST', '/api/me/password', { currentPassword: current, newPassword: next, keys: wrapped });
  }, []);
  const deleteAccount = useCallback(async (password: string) => {
    await api('DELETE', '/api/me', { password });
    sessionStorage.removeItem('vyro_sk');
    setToken(null);
    keysRef.current = null;
    socketRef.current?.disconnect();
    setMe(null);
    setConversations([]);
    setMessages({});
    setBoot('anon');
  }, []);

  /* ---------------- calls ---------------- */
  const closePeer = useCallback(() => {
    const ctx = callCtx.current;
    if (ctx.pc) {
      try { ctx.pc.onicecandidate = null; ctx.pc.ontrack = null; ctx.pc.onconnectionstatechange = null; ctx.pc.close(); } catch { /* ignore */ }
    }
    if (ctx.localStream) ctx.localStream.getTracks().forEach((t) => t.stop());
    callCtx.current = { pc: null, callId: '', localStream: null, pendingIce: [], pendingRemoteIce: [] };
  }, []);

  const endCall = useCallback(() => {
    const cur = activeCallRef.current;
    const ctx = callCtx.current;
    if (cur && ctx.callId) {
      const s = socketRef.current;
      if (cur.status === 'ringing' && cur.direction === 'out') s?.emit('call:cancel', { callId: ctx.callId });
      else s?.emit('call:end', { callId: ctx.callId });
    }
    closePeer();
    setActiveCall(null);
    setTimeout(refreshCalls, 400);
  }, [closePeer, refreshCalls]);

  const rejectCall = useCallback(() => {
    const inc = incomingRef.current;
    if (inc) socketRef.current?.emit('call:reject', { callId: inc.callId });
    setIncomingCall(null);
    incomingRef.current = null;
  }, []);

  const wirePeer = useCallback((pc: RTCPeerConnection, callIdRef: { id: string }) => {
    const remote = new MediaStream();
    pc.ontrack = (ev) => {
      if (ev.streams[0]) ev.streams[0].getTracks().forEach((t) => { if (!remote.getTracks().some((x) => x.id === t.id)) remote.addTrack(t); });
      else if (ev.track) remote.addTrack(ev.track);
      setActiveCall((c) => (c ? { ...c, remoteStream: remote } : c));
    };
    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      const s = socketRef.current;
      if (!s) return;
      if (callIdRef.id) s.emit('call:ice', { callId: callIdRef.id, candidate: ev.candidate.toJSON() });
      else callCtx.current.pendingIce.push(ev.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') {
        setActiveCall((c) => (c ? { ...c, status: 'active', connectedAt: c.connectedAt || Date.now(), error: undefined } : c));
      } else if (st === 'failed') {
        toast('Call connection failed. Check your network and try again.', 'error');
        const s = socketRef.current;
        if (callIdRef.id) s?.emit('call:end', { callId: callIdRef.id });
        closePeer();
        setActiveCall(null);
      }
    };
  }, [toast, closePeer]);

  const startCall = useCallback(async (convId: string, kind: 'voice' | 'video') => {
    const conv = convsRef.current.find((c) => c.id === convId);
    const myId = meRef.current?.id;
    if (!conv || !myId) return;
    if (conv.type !== 'direct') { toast('Calls are available in one-to-one chats.', 'info'); return; }
    const peer = conv.members.find((m) => m.id !== myId);
    if (!peer) return;
    if (activeCallRef.current || incomingRef.current) { toast('You are already in a call.', 'error'); return; }
    const s = socketRef.current;
    if (!s?.connected) { toast('You are offline. Reconnect to start a call.', 'error'); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      toast('Calls are not supported in this browser.', 'error');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch (e) { toast(mediaError(e), 'error'); return; }
    const pc = new RTCPeerConnection({ iceServers: cfgRef.current?.iceServers || [] });
    const callIdRef = { id: '' };
    callCtx.current = { pc, callId: '', localStream: stream, pendingIce: [], pendingRemoteIce: [] };
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    wirePeer(pc, callIdRef);
    try {
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
      await pc.setLocalDescription(offer);
      setActiveCall({ callId: '', conversationId: convId, peer, kind, direction: 'out', status: 'ringing', localStream: stream, remoteStream: null, muted: false, camOff: false, facing: 'user', connectedAt: null });
      s.emit('call:invite', { to: peer.id, conversationId: convId, kind, sdp: offer.sdp }, (res: any) => {
        if (!res?.ok) {
          const map: Record<string, string> = {
            BUSY: `${peer.displayName} is on another call.`, OFFLINE: `${peer.displayName} is offline.`,
            BLOCKED: 'You cannot call this user.', UNAVAILABLE: 'This user is not available.',
            BAD_CONVERSATION: 'This call cannot be started.', SUSPENDED: 'This account is suspended.',
          };
          toast(map[res?.code] || 'Call could not be started.', 'error');
          closePeer();
          setActiveCall(null);
          setTimeout(refreshCalls, 400);
          return;
        }
        callIdRef.id = res.callId;
        callCtx.current.callId = res.callId;
        for (const c of callCtx.current.pendingIce.splice(0)) s.emit('call:ice', { callId: res.callId, candidate: c });
        setActiveCall((c) => (c ? { ...c, callId: res.callId } : c));
      });
    } catch (e: any) {
      toast('Call could not be started: ' + (e?.message || 'unknown error'), 'error');
      closePeer();
      setActiveCall(null);
    }
  }, [toast, wirePeer, closePeer, refreshCalls]);

  const acceptCall = useCallback(async () => {
    const inc = incomingRef.current;
    if (!inc) return;
    if (!navigator.mediaDevices?.getUserMedia) { toast('Calls are not supported in this browser.', 'error'); rejectCall(); return; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: inc.kind === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch (e) { toast(mediaError(e), 'error'); socketRef.current?.emit('call:reject', { callId: inc.callId }); setIncomingCall(null); return; }
    const pc = new RTCPeerConnection({ iceServers: cfgRef.current?.iceServers || [] });
    const callIdRef = { id: inc.callId };
    callCtx.current = { pc, callId: inc.callId, localStream: stream, pendingIce: [], pendingRemoteIce: [] };
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    wirePeer(pc, callIdRef);
    setIncomingCall(null);
    incomingRef.current = null;
    setActiveCall({ callId: inc.callId, conversationId: inc.conversationId, peer: inc.from, kind: inc.kind, direction: 'in', status: 'connecting', localStream: stream, remoteStream: null, muted: false, camOff: false, facing: 'user', connectedAt: null });
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: inc.sdp });
      for (const c of callCtx.current.pendingRemoteIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socketRef.current?.emit('call:answer', { callId: inc.callId, sdp: answer.sdp }, (res: any) => {
        if (!res?.ok) { toast('Call could not be answered.', 'error'); closePeer(); setActiveCall(null); }
      });
    } catch (e: any) {
      toast('Call could not be answered.', 'error');
      socketRef.current?.emit('call:end', { callId: inc.callId });
      closePeer();
      setActiveCall(null);
    }
  }, [toast, wirePeer, closePeer, rejectCall, closePeer]);

  const toggleMute = useCallback(() => {
    const st = callCtx.current.localStream;
    const cur = activeCallRef.current;
    if (!st || !cur) return;
    const next = !cur.muted;
    st.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setActiveCall((c) => (c ? { ...c, muted: next } : c));
  }, []);
  const toggleCamera = useCallback(() => {
    const st = callCtx.current.localStream;
    const cur = activeCallRef.current;
    if (!st || !cur) return;
    const next = !cur.camOff;
    st.getVideoTracks().forEach((t) => { t.enabled = !next; });
    setActiveCall((c) => (c ? { ...c, camOff: next } : c));
  }, []);
  const switchCamera = useCallback(async () => {
    const st = callCtx.current.localStream;
    const cur = activeCallRef.current;
    if (!st || !cur) return;
    const track = st.getVideoTracks()[0];
    if (!track) return;
    const next = cur.facing === 'user' ? 'environment' : 'user';
    try {
      await track.applyConstraints({ facingMode: { exact: next } } as any);
    } catch {
      try { await track.applyConstraints({ facingMode: next } as any); }
      catch { toast('Camera switching is not supported on this device.', 'info'); return; }
    }
    setActiveCall((c) => (c ? { ...c, facing: next } : c));
  }, [toast]);

  /* ---------------- combined socket event handlers ---------------- */
  h.current.onMessageNew = (msg: Message) => {
    const conv = convsRef.current.find((c) => c.id === msg.conversationId);
    if (!conv) { refreshConversations(); return; }
    const myId = meRef.current?.id;
    const list = msgsRef.current[msg.conversationId];
    if (list?.some((m) => m.id === msg.id)) return;
    if (list) setMessages((prev) => prev[msg.conversationId] ? { ...prev, [msg.conversationId]: [...prev[msg.conversationId], msg].sort((a, b) => a.seq - b.seq) } : prev);
    const isActive = activeConvRef.current === msg.conversationId && document.visibilityState === 'visible';
    setConversations((prev) => {
      const next = prev.map((c) => {
        if (c.id !== msg.conversationId) return c;
        const inc = msg.senderId !== myId && !isActive && msg.seq > Math.max(c.lastReadSeq, c.lastMessage?.seq || 0) ? 1 : 0;
        return { ...c, lastMessage: msg, updatedAt: Math.max(c.updatedAt, msg.createdAt), unread: c.unread + inc };
      });
      convsRef.current = next;
      return next;
    });
    if (isActive && msg.senderId !== myId) markRead(msg.conversationId, msg.seq);
    if (document.hidden && msg.senderId !== myId && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const title = conv.type === 'group' ? conv.name : (conv.members.find((m) => m.id === msg.senderId)?.displayName || 'VYRO');
        const n = new Notification(title, { body: 'New message', tag: 'conv-' + conv.id, icon: '/icons/icon-192.png' });
        n.onclick = () => { window.focus(); openConversation(conv.id); n.close(); };
      } catch { /* notifications may be blocked */ }
    }
  };
  h.current.onMessageUpdated = (message: Message) => {
    clearDecryptCache(message.id);
    setMessages((prev) => prev[message.conversationId] ? { ...prev, [message.conversationId]: prev[message.conversationId].map((m) => (m.id === message.id ? message : m)) } : prev);
    setConversations((prev) => prev.map((c) => (c.id === message.conversationId && c.lastMessage?.id === message.id ? { ...c, lastMessage: { ...c.lastMessage, ...message } } : c)));
    if (message.deletedAt) setTranslations((t) => { if (!t[message.id]) return t; const n = { ...t }; delete n[message.id]; return n; });
  };
  h.current.onMessageReaction = (d: { messageId: string; conversationId: string; reactions: Message['reactions'] }) => {
    setMessages((prev) => prev[d.conversationId] ? { ...prev, [d.conversationId]: prev[d.conversationId].map((m) => (m.id === d.messageId ? { ...m, reactions: d.reactions } : m)) } : prev);
  };
  h.current.onReceipt = (d: { conversationId: string; userId: string; upToSeq: number; kind: 'delivered' | 'read'; at: number }) => {
    const myId = meRef.current?.id;
    setMessages((prev) => {
      const list = prev[d.conversationId];
      if (!list) return prev;
      const next = list.map((m) => {
        if (m.seq > d.upToSeq || m.senderId !== myId) return m;
        if (d.kind === 'read') {
          const readBy = m.readBy?.includes(d.userId) ? m.readBy : [...(m.readBy || []), d.userId];
          const deliveredBy = m.deliveredBy?.includes(d.userId) ? m.deliveredBy : [...(m.deliveredBy || []), d.userId];
          return { ...m, readBy, deliveredBy };
        }
        const deliveredBy = m.deliveredBy?.includes(d.userId) ? m.deliveredBy : [...(m.deliveredBy || []), d.userId];
        return { ...m, deliveredBy };
      });
      return { ...prev, [d.conversationId]: next };
    });
    if (d.userId === myId) {
      setConversations((prev) => prev.map((c) => (c.id === d.conversationId ? { ...c, lastReadSeq: Math.max(c.lastReadSeq, d.upToSeq), unread: 0 } : c)));
    }
  };
  h.current.onTyping = (d: { conversationId: string; userId: string; at: number }) => {
    if (d.userId === meRef.current?.id) return;
    setTyping((prev) => ({ ...prev, [d.conversationId]: { ...(prev[d.conversationId] || {}), [d.userId]: d.at } }));
  };
  h.current.onPresence = (p: { userId: string; online?: boolean; lastSeen?: number | null }) => {
    setPresence((prev) => ({ ...prev, [p.userId]: { online: p.online, lastSeen: p.lastSeen ?? null, at: Date.now() } }));
  };
  h.current.onCallIncoming = (d: IncomingCall) => {
    if (activeCallRef.current || incomingRef.current) { socketRef.current?.emit('call:reject', { callId: d.callId }); return; }
    setIncomingCall(d);
    incomingRef.current = d;
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification('Incoming ' + d.kind + ' call', { body: d.from.displayName + ' is calling you', tag: 'call-' + d.callId, icon: '/icons/icon-192.png', requireInteraction: true } as any);
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* ignore */ }
    }
  };
  h.current.onCallAnswered = async (d: { callId: string; sdp: string }) => {
    const ctx = callCtx.current;
    if (!ctx.pc || ctx.callId !== d.callId) return;
    try {
      await ctx.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
      for (const c of ctx.pendingRemoteIce.splice(0)) await ctx.pc.addIceCandidate(c).catch(() => {});
    } catch {
      toast('Call connection failed.', 'error');
      endCall();
    }
  };
  h.current.onCallIce = async (d: { callId: string; candidate: RTCIceCandidateInit }) => {
    const ctx = callCtx.current;
    if (!ctx.pc || ctx.callId !== d.callId) return;
    if (ctx.pc.remoteDescription) await ctx.pc.addIceCandidate(d.candidate).catch(() => {});
    else ctx.pendingRemoteIce.push(d.candidate);
  };
  h.current.onCallEnded = (d: { callId: string; reason?: string; status?: string; duration?: number }) => {
    if (incomingRef.current?.callId === d.callId) { setIncomingCall(null); incomingRef.current = null; }
    const cur = activeCallRef.current;
    const ctx = callCtx.current;
    if (cur && (cur.callId === d.callId || (d.callId && ctx.callId === d.callId))) {
      closePeer();
      setActiveCall(null);
      const r = d.reason || d.status;
      if (r === 'declined') toast('Call declined.', 'info');
      else if (r === 'cancelled') toast('Call cancelled.', 'info');
      else if (r === 'no_answer' || r === 'missed') toast('No answer.', 'info');
      else if (r === 'ended') toast(d.duration != null ? `Call ended · ${formatDuration(d.duration)}` : 'Call ended.', 'info');
      else if (r === 'answered_elsewhere') toast('Call answered on another device.', 'info');
      setTimeout(refreshCalls, 300);
    }
  };
  h.current.onUnauthorized = () => {
    if (!getToken()) return;
    sessionStorage.removeItem('vyro_sk');
    keysRef.current = null;
    socketRef.current?.disconnect();
    socketRef.current = null;
    setToken(null);
    setMe(null);
    setConversations([]);
    setMessages({});
    setBoot('anon');
    toast('Your session ended. Please sign in again.', 'info');
  };
  h.current.onSuspended = (message?: string) => { toast(message || 'This account is suspended.', 'error'); };

  /* ---------------- boot ---------------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await C.initCrypto();
      try {
        const cfg = await api<AppConfig>('GET', '/api/config');
        if (!cancelled) { setConfig(cfg); cfgRef.current = cfg; }
      } catch { /* config is optional for boot */ }
      if (!getToken()) { if (!cancelled) setBoot('anon'); return; }
      try {
        const { user } = await api<{ user: Me }>('GET', '/api/me');
        if (cancelled) return;
        applyMe(user);
        const stored = sessionStorage.getItem('vyro_sk');
        if (stored) {
          try {
            const sk = C.unb64(stored);
            keysRef.current = { publicKey: C.unb64(user.publicKey), privateKey: sk };
            setBoot('authed');
            return;
          } catch { sessionStorage.removeItem('vyro_sk'); }
        }
        setBoot('locked');
      } catch {
        setToken(null);
        if (!cancelled) setBoot('anon');
      }
    })();
    const onUnauth = () => h.current.onUnauthorized?.();
    const onSusp = (e: Event) => h.current.onSuspended?.((e as CustomEvent).detail);
    window.addEventListener('vyro:unauthorized', onUnauth);
    window.addEventListener('vyro:suspended', onSusp);
    return () => { cancelled = true; window.removeEventListener('vyro:unauthorized', onUnauth); window.removeEventListener('vyro:suspended', onSusp); };
  }, [applyMe]);

  /* ---------------- socket lifecycle ---------------- */
  useEffect(() => {
    if (boot !== 'authed') return;
    const s = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'], reconnection: true, reconnectionDelayMax: 5000 });
    socketRef.current = s;
    s.on('connect', () => { setConnected(true); refreshConversations(); refreshCalls(); });
    s.on('disconnect', () => setConnected(false));
    s.on('connect_error', () => setConnected(false));
    s.on('message:new', (m: Message) => h.current.onMessageNew(m));
    s.on('message:updated', (d: { message: Message }) => h.current.onMessageUpdated(d.message));
    s.on('message:reaction', (d: any) => h.current.onMessageReaction(d));
    s.on('receipt', (d: any) => h.current.onReceipt(d));
    s.on('typing', (d: any) => h.current.onTyping(d));
    s.on('presence:update', (p: any) => h.current.onPresence(p));
    s.on('conversation:added', () => { refreshConversations(); });
    s.on('conversation:updated', () => { refreshConversations(); });
    s.on('conversation:removed', (d: { conversationId: string }) => {
      setConversations((prev) => prev.filter((c) => c.id !== d.conversationId));
      if (activeConvRef.current === d.conversationId) { activeConvRef.current = null; setActiveConvIdState(null); }
    });
    s.on('status:new', () => setStatusTick((t) => t + 1));
    s.on('status:view', () => setStatusTick((t) => t + 1));
    s.on('call:incoming', (d: IncomingCall) => h.current.onCallIncoming(d));
    s.on('call:answered', (d: any) => h.current.onCallAnswered(d));
    s.on('call:ice', (d: any) => h.current.onCallIce(d));
    s.on('call:ended', (d: any) => h.current.onCallEnded(d));
    s.on('account:suspended', (d: any) => { h.current.onSuspended(d?.reason); });
    refreshConversations();
    refreshCalls();
    return () => {
      s.disconnect();
      if (socketRef.current === s) socketRef.current = null;
      setConnected(false);
    };
  }, [boot, refreshConversations, refreshCalls]);

  /* typing indicator expiry + presence clock */
  const [, setClock] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      setClock((c) => c + 1);
      setTyping((prev) => {
        let changed = false;
        const now = Date.now();
        const next: typeof prev = {};
        for (const [cid, users] of Object.entries(prev)) {
          const keep: Record<string, number> = {};
          for (const [uid2, at] of Object.entries(users)) {
            if (now - at < 4500) keep[uid2] = at; else changed = true;
          }
          if (Object.keys(keep).length) next[cid] = keep;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  /* ---------------- auth actions ---------------- */
  const login = useCallback(async (username: string, password: string) => {
    const res = await api<{ token: string; user: Me; keys: { encPrivateKey: string; nonce: string; kdfSalt: string } }>('POST', '/api/auth/login', { username, password, device: navigator.userAgent.slice(0, 100) });
    let priv: Uint8Array;
    try { priv = C.unwrapPrivateKey(res.keys, password); }
    catch {
      try { await api('POST', '/api/auth/logout', undefined); } catch { /* ignore */ }
      const e = new ApiError('KEY_UNLOCK', 'This password cannot unlock your encryption keys.', 400);
      throw e;
    }
    setToken(res.token);
    applyMe(res.user);
    persistKey(priv, res.user);
    setBoot('authed');
  }, [applyMe, persistKey]);

  const register = useCallback(async (username: string, displayName: string, password: string) => {
    const identity = C.generateIdentity();
    const wrapped = C.wrapPrivateKey(identity.privateKey, password);
    const rec = C.createRecoveryBundle(identity.privateKey);
    const res = await api<{ token: string; user: Me }>('POST', '/api/auth/register', {
      username, displayName, password, device: navigator.userAgent.slice(0, 100),
      keys: {
        publicKey: C.b64(identity.publicKey), encPrivateKey: wrapped.encPrivateKey, nonce: wrapped.nonce, kdfSalt: wrapped.kdfSalt,
        encPrivateKeyRecovery: rec.encPrivateKey, recoveryNonce: rec.nonce, recoverySalt: rec.kdfSalt, recoveryCodeHash: rec.codeHash,
      },
    });
    setToken(res.token);
    applyMe(res.user);
    persistKey(identity.privateKey, res.user);
    sessionStorage.setItem('vyro_pending_recovery', rec.code);
    setBoot('authed');
    return { recoveryCode: rec.code };
  }, [applyMe, persistKey]);

  const unlock = useCallback(async (password: string) => {
    const k = await api<{ encPrivateKey: string; nonce: string; kdfSalt: string }>('GET', '/api/me/keys');
    const priv = C.unwrapPrivateKey(k, password);
    if (!meRef.current) await refreshMe();
    persistKey(priv, meRef.current!);
    setBoot('authed');
  }, [persistKey, refreshMe]);

  const recover = useCallback(async (username: string, code: string, newPassword: string) => {
    const codeHash = C.codeHashOf(code);
    const begin = await api<{ wrappedKey: string; nonce: string; salt: string; publicKey: string }>('POST', '/api/auth/recover/begin', { username, codeHash });
    let priv: Uint8Array;
    try { priv = C.recoverPrivateKey(begin.wrappedKey, begin.nonce, begin.salt, code); }
    catch { throw new ApiError('BAD_RECOVERY', 'This recovery code cannot unlock your encryption keys.', 400); }
    const wrapped = C.wrapPrivateKey(priv, newPassword);
    const rec = C.createRecoveryBundle(priv);
    const res = await api<{ token: string; user: Me }>('POST', '/api/auth/recover/complete', {
      username, codeHash, password: newPassword,
      keys: {
        publicKey: begin.publicKey, encPrivateKey: wrapped.encPrivateKey, nonce: wrapped.nonce, kdfSalt: wrapped.kdfSalt,
        encPrivateKeyRecovery: rec.encPrivateKey, recoveryNonce: rec.nonce, recoverySalt: rec.kdfSalt, recoveryCodeHash: rec.codeHash,
      },
    });
    setToken(res.token);
    applyMe(res.user);
    persistKey(priv, res.user);
    sessionStorage.setItem('vyro_pending_recovery', rec.code);
    setBoot('authed');
    return { recoveryCode: rec.code };
  }, [applyMe, persistKey]);

  const logout = useCallback(async () => {
    try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
    if (callCtx.current.pc) endCall();
    sessionStorage.removeItem('vyro_sk');
    keysRef.current = null;
    socketRef.current?.disconnect();
    socketRef.current = null;
    setToken(null);
    setMe(null);
    setConversations([]);
    setMessages({});
    setHasMore({});
    setPresence({});
    setCalls([]);
    setTranslations({});
    setIncomingCall(null);
    setActiveCall(null);
    activeConvRef.current = null;
    setActiveConvIdState(null);
    setBoot('anon');
  }, [endCall]);

  const setActiveConvId = useCallback((id: string | null) => {
    activeConvRef.current = id;
    setActiveConvIdState(id);
  }, []);

  /* ---------------- push ---------------- */
  const checkPush = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { setPushState('unsupported'); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setPushState(sub && Notification.permission === 'granted' ? 'enabled' : 'disabled');
    } catch { setPushState('disabled'); }
  }, []);
  const enablePush = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Push notifications are not supported in this browser.');
    const cfg = cfgRef.current;
    if (!cfg?.vapidPublicKey) throw new Error('Push is not configured on the server.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Notification permission was not granted.');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey) as BufferSource });
    }
    const j: any = sub.toJSON();
    await api('POST', '/api/me/push', { subscription: { endpoint: j.endpoint, keys: j.keys } });
    setPushState('enabled');
  }, []);
  const disablePush = useCallback(async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
        await api('DELETE', '/api/me/push', { endpoint }).catch(() => {});
      }
    } finally { setPushState('disabled'); }
  }, []);

  const value: AppValue = useMemo(() => ({
    boot, me, config, connected, conversations, messages, hasMore, presence, typing, toasts, calls, incomingCall, activeCall, translations, statusTick, activeConvId,
    setActiveConvId, toast, dismissToast,
    login, register, unlock, recover, logout,
    updateProfile, uploadAvatar, updatePrivacy, updateSettings, changePassword, deleteAccount, refreshMe,
    refreshConversations, openConversation, loadOlder, sendMessage, editMessage, deleteMessage, react, forwardMessage, markRead, notifyTyping, decryptMessage,
    loadEncryptedMedia, loadStatusMedia,
    startDirect, createGroup, updateGroup, setGroupAvatar, addMembers, removeMember, setRole, setInvite, joinInvite, setChatSettings, deleteConversation,
    translateMessage, toggleOriginal,
    bumpStatuses: () => setStatusTick((t) => t + 1), refreshCalls, startCall, acceptCall, rejectCall, endCall, toggleMute, toggleCamera, switchCamera,
    enablePush, disablePush, pushState, checkPush,
  }), [boot, me, config, connected, conversations, messages, hasMore, presence, typing, toasts, calls, incomingCall, activeCall, translations, statusTick, activeConvId,
    setActiveConvId, toast, dismissToast, login, register, unlock, recover, logout, updateProfile, uploadAvatar, updatePrivacy, updateSettings, changePassword, deleteAccount,
    refreshMe, refreshConversations, openConversation, loadOlder, sendMessage, editMessage, deleteMessage, react, forwardMessage, markRead, notifyTyping, decryptMessage,
    loadEncryptedMedia, loadStatusMedia, startDirect, createGroup, updateGroup, setGroupAvatar, addMembers, removeMember, setRole, setInvite, joinInvite, setChatSettings,
    deleteConversation, translateMessage, toggleOriginal, refreshCalls, startCall, acceptCall, rejectCall, endCall, toggleMute, toggleCamera, switchCamera,
    enablePush, disablePush, pushState, checkPush]);

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
