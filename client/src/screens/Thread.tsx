import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Ban, Bell, BellOff, Check, CheckCheck, ChevronDown, Copy, Download, ExternalLink, File as FileIcon, Flag,
  Image as ImageIcon, Link2, LogOut, MailOpen, MessageSquare, Mic, MoreVertical, Pencil, Phone, Play, Plus, Reply, Search,
  Send, Smile, Square, Trash2, UserMinus, UserPlus, Users, Video, X, Volume2, Camera, ShieldCheck, Info,
} from 'lucide-react';
import { useApp } from '../state';
import { api, ApiError, uploadWithProgress } from '../lib/api';
import type { Conversation, MediaMeta, Message, Payload, PublicUser } from '../lib/types';
import { cx, formatBytes, formatClock, formatDay, formatDuration } from '../lib/util';
import { Avatar, EmptyState, Field, Lightbox, Modal, Spinner, Toggle } from '../components/ui';
import { convAvatarUser, convPeer, convTitle, mediaLabel, presenceLine } from '../lib/conv';
import { useUserSearch } from './Chats';

const LANG_NAMES: Record<string, string> = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', ru: 'Russian',
  uk: 'Ukrainian', ar: 'Arabic', hi: 'Hindi', bn: 'Bengali', 'zh-CN': 'Chinese', 'zh-TW': 'Chinese', ja: 'Japanese', ko: 'Korean',
  tr: 'Turkish', id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', pl: 'Polish', sv: 'Swedish', ro: 'Romanian', el: 'Greek',
  he: 'Hebrew', fa: 'Persian', ur: 'Urdu', sw: 'Swahili', fil: 'Filipino', ms: 'Malay', cs: 'Czech', hu: 'Hungarian', da: 'Danish',
  fi: 'Finnish', no: 'Norwegian', sk: 'Slovak', bg: 'Bulgarian', hr: 'Croatian', sr: 'Serbian', ta: 'Tamil', te: 'Telugu',
  mr: 'Marathi', gu: 'Gujarati', kn: 'Kannada', ml: 'Malayalam', pa: 'Punjabi',
};
const QUICK_EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const COMPOSER_EMOJI = ['😀', '😂', '🥰', '😍', '😎', '🤔', '👍', '🙏', '❤️', '🔥', '🎉', '😢', '😮', '😡', '👏', '💯', '✅', '😅', '🤝', '✨'];

/* ====================================================================== */
/* Media                                                                  */
/* ====================================================================== */
function VoiceBars({ levels, progress }: { levels: number[]; progress: number }) {
  const bars = levels.length ? levels : Array.from({ length: 28 }, (_, i) => 0.25 + 0.45 * Math.abs(Math.sin(i * 0.7)));
  return (
    <div className="voice-bars" aria-hidden>
      {bars.map((v, i) => (
        <i key={i} className={i / bars.length <= progress ? 'on' : ''} style={{ height: Math.max(4, Math.round(v * 30)) }} />
      ))}
    </div>
  );
}

function MediaItem({ msg, attId, meta, onLightbox }: { msg: Message; attId: string; meta: MediaMeta; onLightbox: (url: string) => void }) {
  const { loadEncryptedMedia, toast } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(meta.kind === 'image');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);

  const load = useCallback(async () => {
    if (url) return;
    setError('');
    setPct(0);
    setStarted(true);
    try {
      const u = await loadEncryptedMedia(attId, meta, (p) => setPct(p));
      setUrl(u);
      setPct(null);
    } catch (e: any) {
      setPct(null);
      setError(e?.message || 'Could not load this file.');
    }
  }, [attId, meta, url, loadEncryptedMedia]);

  useEffect(() => { if (meta.kind === 'image' && !url && pct === null && !error) load(); /* eslint-disable-next-line */ }, []);

  const download = async () => {
    let u = url;
    if (!u) { await load(); return; }
    const a = document.createElement('a');
    a.href = u;
    a.download = meta.name || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  // if the user clicked Download before the file finished loading
  useEffect(() => {
    if (url && (meta.kind === 'file' || meta.kind === 'video')) { /* loaded on demand below */ }
  }, [url, meta.kind]);

  if (meta.kind === 'image') {
    if (url) return <img className="msg-img" src={url} alt={meta.name || 'Photo'} onClick={() => onLightbox(url)} loading="lazy" />;
    if (error) return <button className="media-fallback" onClick={load}><ImageIcon size={20} /><span>{error} Tap to retry.</span></button>;
    return <div className="media-loading"><Spinner size={18} /><span>{pct != null ? `Loading photo ${pct}%` : 'Loading photo…'}</span></div>;
  }
  if (meta.kind === 'video') {
    if (url) return <video className="msg-video" src={url} controls playsInline preload="metadata" />;
    return (
      <button className="media-card" onClick={load} disabled={pct !== null}>
        <span className="media-ico"><Video size={20} /></span>
        <span className="media-txt"><b>Video</b><small>{formatBytes(meta.size)}{pct != null ? ` · loading ${pct}%` : error ? ` · ${error}` : ''}</small></span>
        {pct !== null ? <Spinner size={16} /> : <Play size={18} />}
      </button>
    );
  }
  if (meta.kind === 'audio') {
    const dur = meta.duration || 0;
    const toggle = async () => {
      if (!url) {
        try {
          setPct(0);
          const u = await loadEncryptedMedia(attId, meta, (p) => setPct(p));
          setUrl(u);
          setPct(null);
          setTimeout(() => audioRef.current?.play().catch(() => {}), 60);
        } catch (e: any) { setPct(null); setError(e?.message || 'Could not load the voice message.'); }
        return;
      }
      const a = audioRef.current;
      if (!a) return;
      if (a.paused) a.play().catch(() => {}); else a.pause();
    };
    const total = dur || (audioRef.current?.duration && isFinite(audioRef.current.duration) ? audioRef.current.duration : 0);
    const progress = total > 0 ? Math.min(1, cur / total) : 0;
    return (
      <div className="voice-player">
        {url && (
          <audio
            ref={audioRef}
            src={url}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); setCur(0); }}
            onTimeUpdate={(e) => setCur((e.target as HTMLAudioElement).currentTime)}
          />
        )}
        <button className="voice-play" onClick={toggle} aria-label={playing ? 'Pause voice message' : 'Play voice message'} disabled={pct !== null}>
          {pct !== null ? <Spinner size={16} /> : playing ? <Square size={14} /> : <Play size={16} />}
        </button>
        <div
          className="voice-mid"
          onClick={(e) => {
            const a = audioRef.current;
            if (!a || !total) return;
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            try { a.currentTime = ratio * total; setCur(ratio * total); } catch { /* not seekable yet */ }
          }}
        >
          <VoiceBars levels={meta.waveform || []} progress={progress} />
          <div className="voice-meta"><span>{formatDuration(cur)}</span><span>{formatDuration(total)}</span>{error && <span className="voice-err">{error}</span>}</div>
        </div>
      </div>
    );
  }
  // generic file
  return (
    <button className="media-card" onClick={download} disabled={pct !== null}>
      <span className="media-ico"><FileIcon size={20} /></span>
      <span className="media-txt"><b>{meta.name || 'File'}</b><small>{formatBytes(meta.size)}{pct != null ? ` · ${pct}%` : ''}{url ? ' · downloaded' : ''}</small></span>
      {pct !== null ? <Spinner size={16} /> : url ? <Check size={17} /> : <Download size={17} />}
    </button>
  );
}

/* ====================================================================== */
/* Message bubble                                                         */
/* ====================================================================== */
function MessageBubble({
  msg, conv, allMessages, highlight, onMore, onReply, onEdit, onLightbox, senderClick,
}: {
  msg: Message; conv: Conversation; allMessages: Message[]; highlight: boolean;
  onMore: (m: Message) => void; onReply: (m: Message) => void; onEdit: (m: Message) => void; onLightbox: (url: string) => void;
  senderClick?: (u: PublicUser) => void;
}) {
  const app = useApp();
  const { me, decryptMessage, translations, translateMessage, toggleOriginal, react, config } = app;
  const myId = me!.id;
  const own = msg.senderId === myId;
  const autoTried = useRef(false);

  if (msg.kind === 'system') {
    return <div className="sys-msg" id={'msg-' + msg.id}>{msg.deletedAt ? 'Group updated' : msg.cipher}</div>;
  }

  const payload = msg.deletedAt ? null : decryptMessage(msg, conv);
  const tr = translations[msg.id];
  const hasText = !!payload?.x;
  const trActive = !!tr && !tr.loading && !tr.error && !tr.same;

  useEffect(() => {
    if (me?.settings.autoTranslate && !own && !msg.deletedAt && msg.kind === 'text' && hasText && !translations[msg.id] && !autoTried.current) {
      autoTried.current = true;
      translateMessage(msg);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.settings.autoTranslate, msg.id, hasText]);

  const sender = conv.members.find((m) => m.id === msg.senderId);
  const replied = msg.replyTo ? allMessages.find((m) => m.id === msg.replyTo) : undefined;
  const repliedPayload = replied ? decryptMessage(replied, conv) : null;
  const repliedSender = replied ? conv.members.find((m) => m.id === replied.senderId) : undefined;
  const others = conv.members.filter((m) => m.id !== myId);
  const deliveredAll = others.length > 0 && others.every((m) => msg.deliveredBy?.includes(m.id));
  const readAll = others.length > 0 && others.every((m) => msg.readBy?.includes(m.id));
  const reactions = msg.reactions || [];
  const grouped = useMemo(() => {
    const map = new Map<string, { count: number; mine: boolean }>();
    for (const r of reactions) {
      const g = map.get(r.emoji) || { count: 0, mine: false };
      g.count++; if (r.userId === myId) g.mine = true;
      map.set(r.emoji, g);
    }
    return [...map.entries()];
  }, [reactions, myId]);

  const displayText = trActive && !tr!.showOriginal ? tr!.text : (payload?.x || '');
  const showTicks = own && !msg.deletedAt;

  if (msg.deletedAt) {
    return (
      <div className={cx('msg-row', own ? 'own' : 'other')} id={'msg-' + msg.id}>
        <div className="bubble deleted"><span className="deleted-text">This message was deleted</span><span className="msg-meta">{formatClock(msg.createdAt)}</span></div>
      </div>
    );
  }

  return (
    <div className={cx('msg-row', own ? 'own' : 'other', highlight && 'highlight')} id={'msg-' + msg.id}>
      <div className={cx('bubble', own ? 'own' : 'other', msg.kind === 'media' && 'has-media')}>
        {!own && conv.type === 'group' && (
          <button className="msg-sender" onClick={() => sender && senderClick?.(sender)}>{sender?.displayName || 'Unknown'}</button>
        )}
        {msg.forwardedFrom && <div className="fwd-label"><ForwardIcon /> Forwarded · {msg.forwardedFrom}</div>}
        {replied && (
          <button className="reply-quote" onClick={() => document.getElementById('msg-' + replied.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>
            <span className="reply-bar" />
            <span className="reply-body">
              <b>{repliedSender?.id === myId ? 'You' : repliedSender?.displayName || 'Unknown'}</b>
              <small>{replied.deletedAt ? 'Deleted message' : (repliedPayload ? mediaLabel(repliedPayload) : 'Encrypted message')}</small>
            </span>
          </button>
        )}

        {payload && payload.a && payload.a.length > 0 && (
          <div className="msg-media">
            {payload.a.map((meta, i) => {
              const attId = msg.attachmentIds[i];
              if (!attId) return null;
              return <MediaItem key={attId + i} msg={msg} attId={attId} meta={meta} onLightbox={onLightbox} />;
            })}
          </div>
        )}

        {payload === null && (
          <div className="undecryptable"><ShieldCheck size={14} /> This message cannot be decrypted on this device.</div>
        )}

        {displayText && <div className="msg-text">{displayText}</div>}

        {tr && (
          <div className="tr-note">
            {tr.loading && <span><Spinner size={12} /> Translating…</span>}
            {tr.error && <button onClick={() => translateMessage(msg)}>{tr.error} Tap to retry.</button>}
            {!tr.loading && !tr.error && tr.same && <span>Already in your language</span>}
            {trActive && (
              <>
                <span>Translated from {LANG_NAMES[tr.detected || ''] || tr.detected || 'another language'}</span>
                <button onClick={() => toggleOriginal(msg.id)}>{tr.showOriginal ? 'Show translation' : 'Show original'}</button>
              </>
            )}
          </div>
        )}

        <div className="msg-meta">
          {msg.editedAt && <span className="edited">edited</span>}
          <span>{formatClock(msg.createdAt)}</span>
          {showTicks && (
            <span className={cx('ticks', readAll && 'read')} title={readAll ? 'Read' : deliveredAll ? 'Delivered' : 'Sent'}>
              {deliveredAll ? <CheckCheck size={15} /> : <Check size={15} />}
            </span>
          )}
          <button className="msg-more" onClick={() => onMore(msg)} aria-label="Message options"><ChevronDown size={14} /></button>
        </div>

        {grouped.length > 0 && (
          <div className="reactions">
            {grouped.map(([emoji, g]) => (
              <button key={emoji} className={cx('reaction', g.mine && 'mine')} onClick={() => react(conv.id, msg, emoji).catch(() => {})}>
                {emoji}<span>{g.count > 1 ? g.count : ''}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {/* quick actions shown on hover (desktop) */}
      {!msg.deletedAt && (
        <div className="bubble-actions">
          <button className="icon-btn tiny" title="Reply" aria-label="Reply" onClick={() => onReply(msg)}><Reply size={14} /></button>
          {own && (msg.kind === 'text' || payload?.a?.length) && <button className="icon-btn tiny" title="Edit" aria-label="Edit" onClick={() => onEdit(msg)}><Pencil size={13} /></button>}
        </div>
      )}
    </div>
  );
}
function ForwardIcon() { return <ExternalLink size={11} style={{ display: 'inline', verticalAlign: '-1px' }} />; }

/* ====================================================================== */
/* Composer                                                               */
/* ====================================================================== */
type PendingFile = { file: File; name: string; mime: string; kind: 'image' | 'video' | 'audio' | 'file'; preview?: string };

function kindOf(mime: string): PendingFile['kind'] {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

function Composer({
  conv, replyTo, editing, onCancelReply, onCancelEdit, onSent,
}: {
  conv: Conversation; replyTo: Message | null; editing: Message | null;
  onCancelReply: () => void; onCancelEdit: () => void; onSent: () => void;
}) {
  const { me, config, sendMessage, editMessage, decryptMessage, notifyTyping, toast, connected } = useApp();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [recLevels, setRecLevels] = useState<number[]>([]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[]; levels: number[]; started: number; tick: any; audioCtx?: AudioContext; cancelled: boolean } | null>(null);
  const myId = me!.id;

  useEffect(() => { setText(''); setFiles([]); setError(''); setEmojiOpen(false); }, [conv.id]);
  useEffect(() => {
    if (editing) {
      const p = decryptMessage(editing, conv);
      setText(p?.x || '');
      requestAnimationFrame(() => taRef.current?.focus());
    } else {
      setText('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(140, Math.max(24, ta.scrollHeight)) + 'px';
  }, [text]);

  useEffect(() => () => { files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)); // eslint-disable-next-line
  }, []);

  const replyPayload = replyTo ? decryptMessage(replyTo, conv) : null;
  const replySender = replyTo ? conv.members.find((m) => m.id === replyTo.senderId) : undefined;

  const addFiles = (fl: FileList | null) => {
    if (!fl) return;
    const max = config?.maxUploadBytes || 30 * 1024 * 1024;
    const next: PendingFile[] = [];
    for (const f of Array.from(fl).slice(0, 10)) {
      if (f.size > max) { toast(`${f.name} is larger than ${formatBytes(max)}.`, 'error'); continue; }
      if (f.size === 0) { toast(`${f.name} is empty.`, 'error'); continue; }
      const kind = kindOf(f.type || '');
      next.push({ file: f, name: f.name.slice(0, 120), mime: f.type || 'application/octet-stream', kind, preview: kind === 'image' ? URL.createObjectURL(f) : undefined });
    }
    if (next.length) setFiles((prev) => [...prev, ...next].slice(0, 10));
  };
  const removeFile = (i: number) => setFiles((prev) => { const f = prev[i]; if (f?.preview) URL.revokeObjectURL(f.preview); return prev.filter((_, idx) => idx !== i); });

  const doSend = async () => {
    if (sending) return;
    setError('');
    const body = text.trim();
    if (editing) {
      if (!body) return;
      setSending(true);
      try { await editMessage(conv.id, editing, body); onCancelEdit(); setText(''); }
      catch (e: any) { setError(e?.message || 'Could not save the edit.'); }
      finally { setSending(false); }
      return;
    }
    if (!body && !files.length) return;
    setSending(true);
    try {
      if (files.length) {
        setPct(0);
        await sendMessage(conv.id, { x: body }, { replyTo: replyTo?.id, files: files.map((f) => ({ file: f.file, name: f.name, mime: f.mime, kind: f.kind })), onProgress: (p) => setPct(p) });
        files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
        setFiles([]);
      } else {
        await sendMessage(conv.id, { x: body }, { replyTo: replyTo?.id });
      }
      setText('');
      onCancelReply();
      onSent();
    } catch (e: any) {
      if (e?.code === 'BLOCKED') setError('You cannot message this user.');
      else if (e?.code === 'SUSPENDED') setError('This account is suspended.');
      else setError(e?.message || 'Message not sent. Check your connection and try again.');
    } finally { setSending(false); setPct(null); }
  };

  /* ---------------- voice recording ---------------- */
  const stopRecording = (send: boolean) => {
    const r = recRef.current;
    if (!r) return;
    r.cancelled = !send;
    clearInterval(r.tick);
    try { if (r.rec.state !== 'inactive') r.rec.stop(); } catch { /* ignore */ }
  };
  const startRecording = async () => {
    if (sending || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast('Voice recording is not supported in this browser.', 'error'); return; }
    setError('');
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e: any) {
      const n = e?.name;
      toast(n === 'NotAllowedError' ? 'Microphone permission was denied. Allow it in your browser settings.' : n === 'NotFoundError' ? 'No microphone was found on this device.' : 'Could not start the microphone.', 'error');
      return;
    }
    try {
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => (MediaRecorder as any).isTypeSupported?.(m)) || '';
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const r: NonNullable<typeof recRef.current> = { rec, stream, chunks: [], levels: [], started: Date.now(), tick: null, cancelled: false };
      let analyser: AnalyserNode | null = null; let buf: Uint8Array | null = null;
      try {
        const AC = window.AudioContext || (window as any).webkitAudioContext;
        const audioCtx = new AC();
        r.audioCtx = audioCtx;
        const src = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser(); analyser.fftSize = 512;
        src.connect(analyser);
        buf = new Uint8Array(analyser.fftSize);
      } catch { /* level meter is optional */ }
      rec.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
      rec.onstop = async () => {
        clearInterval(r.tick);
        stream.getTracks().forEach((t) => t.stop());
        r.audioCtx?.close().catch(() => {});
        if (recRef.current === r) recRef.current = null;
        setRecording(false); setRecSec(0); setRecLevels([]);
        if (r.cancelled) return;
        const blob = new Blob(r.chunks, { type: rec.mimeType || 'audio/webm' });
        const duration = Math.max(1, Math.round((Date.now() - r.started) / 1000));
        if (blob.size < 100) { toast('The recording was too short.', 'error'); return; }
        setSending(true); setPct(0);
        try {
          const levels = r.levels.length > 48 ? r.levels.filter((_, i) => i % Math.ceil(r.levels.length / 48) === 0).slice(0, 48) : r.levels;
          await sendMessage(conv.id, {}, { replyTo: replyTo?.id, files: [{ file: blob, name: 'Voice message', mime: blob.type || 'audio/webm', kind: 'audio', duration, waveform: levels }], onProgress: (p) => setPct(p) });
          onCancelReply(); onSent();
        } catch (e: any) {
          setError(e?.code === 'BLOCKED' ? 'You cannot message this user.' : (e?.message || 'Voice message was not sent.'));
        } finally { setSending(false); setPct(null); }
      };
      recRef.current = r;
      rec.start(250);
      setRecording(true); setRecSec(0); setRecLevels([]);
      r.tick = setInterval(() => {
        const elapsed = Date.now() - r.started;
        setRecSec(Math.floor(elapsed / 1000));
        if (analyser && buf) {
          analyser.getByteTimeDomainData(buf as any);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
          r.levels.push(Math.min(1, Math.sqrt(sum / buf.length) * 3.2));
          setRecLevels([...r.levels.slice(-48)]);
        }
        if (elapsed > 5 * 60_000) stopRecording(true);
      }, 100);
      if (elapsedCheck()) { /* noop */ }
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      toast('Could not start recording on this device.', 'error');
    }
  };
  function elapsedCheck() { return false; }

  useEffect(() => () => { const r = recRef.current; if (r) { r.cancelled = true; clearInterval(r.tick); try { r.rec.stop(); } catch { /* ignore */ } r.stream.getTracks().forEach((t) => t.stop()); } }, []);

  const canSend = editing ? !!text.trim() : (!!text.trim() || files.length > 0);

  return (
    <div className="composer-wrap">
      {(replyTo || editing) && (
        <div className="composer-context">
          {editing ? <Pencil size={15} /> : <Reply size={15} />}
          <div className="composer-context-text">
            <b>{editing ? 'Editing message' : `Replying to ${replySender?.id === myId ? 'yourself' : replySender?.displayName || 'message'}`}</b>
            <small>{editing ? (replyPayload?.x || '') : (replyPayload ? mediaLabel(replyPayload) : 'Message')}</small>
          </div>
          <button className="icon-btn tiny" onClick={editing ? onCancelEdit : onCancelReply} aria-label="Cancel"><X size={16} /></button>
        </div>
      )}
      {error && <div className="composer-error" role="alert">{error}<button className="icon-btn tiny" onClick={() => setError('')} aria-label="Dismiss"><X size={13} /></button></div>}
      {pct !== null && (
        <div className="upload-bar"><div className="upload-fill" style={{ width: pct + '%' }} /><span>{pct < 100 ? `Uploading… ${pct}%` : 'Finishing…'}</span></div>
      )}

      {recording ? (
        <div className="composer recording-bar">
          <button className="icon-btn danger" onClick={() => stopRecording(false)} aria-label="Delete recording" title="Delete recording"><Trash2 size={19} /></button>
          <span className="rec-dot" /> <span className="rec-time">{formatDuration(recSec)}</span>
          <div className="rec-wave"><VoiceBars levels={recLevels} progress={0} /></div>
          <button className="icon-btn primary" onClick={() => stopRecording(true)} aria-label="Stop and send voice message" title="Send voice message"><Send size={18} /></button>
        </div>
      ) : (
        <>
          {files.length > 0 && (
            <div className="pending-files">
              {files.map((f, i) => (
                <div key={i} className="pending-file">
                  {f.preview ? <img src={f.preview} alt="" /> : f.kind === 'audio' ? <Mic size={16} /> : f.kind === 'video' ? <Video size={16} /> : <FileIcon size={16} />}
                  <span className="pf-name">{f.name}<small>{formatBytes(f.file.size)}</small></span>
                  <button className="icon-btn tiny" onClick={() => removeFile(i)} aria-label={'Remove ' + f.name}><X size={14} /></button>
                </div>
              ))}
            </div>
          )}
          {emojiOpen && (
            <div className="emoji-pop">
              {COMPOSER_EMOJI.map((e) => <button key={e} onClick={() => { setText((t) => t + e); taRef.current?.focus(); }}>{e}</button>)}
            </div>
          )}
          <div className="composer">
            <input ref={fileRef} type="file" hidden multiple accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,.json" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            <button className="icon-btn" onClick={() => fileRef.current?.click()} title="Attach file" aria-label="Attach file" disabled={sending || !!editing}><Plus size={20} /></button>
            <button className={cx('icon-btn', emojiOpen && 'active')} onClick={() => setEmojiOpen((v) => !v)} title="Emoji" aria-label="Emoji" disabled={sending}><Smile size={19} /></button>
            <textarea
              ref={taRef}
              value={text}
              onChange={(e) => { setText(e.target.value); notifyTyping(conv.id); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); doSend(); } }}
              onPaste={(e) => { const fl = e.clipboardData?.files; if (fl && fl.length) { addFiles(fl); e.preventDefault(); } }}
              placeholder={editing ? 'Edit message…' : 'Message'}
              rows={1}
              aria-label="Message text"
              disabled={sending && pct !== null}
            />
            {canSend ? (
              <button className="icon-btn primary send-btn" onClick={doSend} disabled={sending} aria-label="Send message" title="Send">
                {sending ? <Spinner size={17} /> : <Send size={18} />}
              </button>
            ) : (
              <button className="icon-btn primary send-btn" onClick={startRecording} disabled={sending || !!editing || !connected} aria-label="Record voice message" title="Record voice message">
                <Mic size={19} />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/* ====================================================================== */
/* Info modal                                                             */
/* ====================================================================== */
function ChatInfoModal({ conv, open, onClose, onSelectConv }: { conv: Conversation; open: boolean; onClose: () => void; onSelectConv?: (id: string) => void }) {
  const app = useApp();
  const { me, presence, decryptMessage, startDirect, deleteConversation, updateGroup, setGroupAvatar, addMembers, removeMember, setRole, setInvite, setChatSettings, toast } = app;
  const myId = me!.id;
  const peer = convPeer(conv, myId);
  const [profile, setProfile] = useState<(PublicUser & { blockedByMe?: boolean; blocksMe?: boolean }) | null>(null);
  const [name, setName] = useState(conv.name);
  const [desc, setDesc] = useState(conv.description);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const search = useUserSearch(query, open && conv.type === 'group' && conv.myRole === 'admin');
  const avatarInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setName(conv.name); setDesc(conv.description); setQuery(''); }, [conv.id, open, conv.name, conv.description]);
  useEffect(() => {
    if (!open || conv.type !== 'direct' || !peer?.id) { setProfile(null); return; }
    api<{ user: PublicUser }>('GET', '/api/users/' + peer.id).then((r) => setProfile(r.user as any)).catch(() => setProfile(null));
  }, [open, conv.type, peer?.id]);

  const isAdmin = conv.type === 'group' && conv.myRole === 'admin';
  const line = peer ? presenceLine(peer.id, presence, peer) : { online: false, text: '' };
  const candidates = search.users.filter((u) => !conv.members.some((m) => m.id === u.id));

  const toggleBlock = async () => {
    if (!peer) return;
    try {
      if (profile?.blockedByMe) { await api('DELETE', '/api/users/blocks/' + peer.id); toast(`You unblocked ${peer.displayName}.`, 'ok'); }
      else { await api('POST', '/api/users/blocks', { userId: peer.id }); toast(`You blocked ${peer.displayName}. They cannot message or call you.`, 'ok'); }
      const r = await api<{ user: PublicUser }>('GET', '/api/users/' + peer.id);
      setProfile(r.user as any);
    } catch (e: any) { toast(e?.message || 'Could not update block.', 'error'); }
  };
  const copyInvite = async () => {
    if (!conv.inviteToken) return;
    const link = `${location.origin}/?invite=${conv.inviteToken}`;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied.', 'ok'); } catch { toast(link, 'info'); }
  };

  return (
    <>
      <Modal open={open} onClose={onClose} title={conv.type === 'group' ? 'Group info' : 'Contact info'} sheet>
        {conv.type === 'direct' && peer && (
          <div className="info-block">
            <div className="info-hero">
              <Avatar user={{ ...peer, avatar: peer.avatar }} size={72} online={line.online} />
              <h3>{peer.displayName}</h3>
              <span className="info-sub">@{peer.username} · {line.text}</span>
              {peer.bio && <p className="info-bio">{peer.bio}</p>}
            </div>
            <div className="info-actions">
              <button className="btn btn-ghost" onClick={() => { onClose(); startDirect(peer.id).then((c) => onSelectConv?.(c.id)).catch(() => {}); }}><MessageSquare size={16} /> Message</button>
              <button className="btn btn-ghost" onClick={toggleBlock}><Ban size={16} /> {profile?.blockedByMe ? 'Unblock' : 'Block'}</button>
              <button className="btn btn-ghost" onClick={() => setReportOpen(true)}><Flag size={16} /> Report</button>
            </div>
            <div className="info-section">
              <div className="info-row"><BellOff size={16} /><span>Notifications</span>
                <Toggle checked={conv.mutedUntil > Date.now()} onChange={(v) => setChatSettings(conv.id, { mutedUntil: v ? Date.now() + 365 * 86400_000 : 0 }).catch(() => {})} label="Mute chat" />
              </div>
              <div className="info-row"><ShieldCheck size={16} /><span>Messages are end-to-end encrypted</span></div>
            </div>
            <button className="btn btn-danger-ghost btn-block" onClick={async () => { onClose(); try { await deleteConversation(conv.id); toast('Chat deleted.', 'ok'); } catch (e: any) { toast(e?.message || 'Could not delete.', 'error'); } }}>
              <Trash2 size={16} /> Delete chat
            </button>
          </div>
        )}

        {conv.type === 'group' && (
          <div className="info-block">
            <div className="info-hero">
              <div className="group-avatar big">
                {conv.avatar ? <img src={conv.avatar} alt="" /> : <Users size={30} />}
                {isAdmin && <button className="avatar-edit" onClick={() => avatarInput.current?.click()} aria-label="Change group photo"><Camera size={14} /></button>}
                <input ref={avatarInput} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif" onChange={async (e) => {
                  const f = e.target.files?.[0]; e.target.value = '';
                  if (!f) return;
                  if (f.size > (app.config?.maxAvatarBytes || 5 * 1024 * 1024)) { toast('Image is too large (max 5 MB).', 'error'); return; }
                  try { await setGroupAvatar(conv.id, f); toast('Group photo updated.', 'ok'); } catch (err: any) { toast(err?.message || 'Could not update photo.', 'error'); }
                }} />
              </div>
              <h3>{conv.name}</h3>
              <span className="info-sub">{conv.memberCount} members · created {formatDay(conv.createdAt)}</span>
              {conv.description && <p className="info-bio">{conv.description}</p>}
            </div>

            {isAdmin && (
              <div className="form-grid">
                <div className="field">
                  <span className="field-label">Group name</span>
                  <div className="input-wrap"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></div>
                </div>
                <div className="field">
                  <span className="field-label">Description</span>
                  <div className="input-wrap"><input value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={200} /></div>
                </div>
                <button className="btn btn-ghost btn-sm" disabled={!name.trim() || (name === conv.name && desc === conv.description)} onClick={async () => {
                  try { await updateGroup(conv.id, { name: name.trim(), description: desc.trim() }); toast('Group updated.', 'ok'); } catch (e: any) { toast(e?.message || 'Could not update group.', 'error'); }
                }}>Save changes</button>
              </div>
            )}

            <div className="info-section">
              <div className="info-section-title">Members</div>
              {conv.members.map((m) => (
                <div key={m.id} className="member-row">
                  <Avatar user={m} size={36} online={presence[m.id]?.online} />
                  <div className="member-text">
                    <b>{m.id === myId ? 'You' : m.displayName}</b>
                    <small>@{m.username}{m.deleted ? ' · account deleted' : ''}</small>
                  </div>
                  {m.memberRole === 'admin' && <span className="role-badge">Admin</span>}
                  {isAdmin && m.id !== myId && !m.deleted && (
                    <div className="member-actions">
                      {m.memberRole !== 'admin' && <button className="icon-btn tiny" title="Make admin" onClick={async () => { try { await setRole(conv.id, m.id, 'admin'); } catch (e: any) { toast(e?.message || 'Could not change role.', 'error'); } }}><ShieldCheck size={15} /></button>}
                      <button className="icon-btn tiny danger" title="Remove from group" onClick={async () => { try { await removeMember(conv.id, m.id); } catch (e: any) { toast(e?.message || 'Could not remove member.', 'error'); } }}><UserMinus size={15} /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {isAdmin && (
              <div className="info-section">
                <div className="info-section-title"><UserPlus size={15} /> Add members</div>
                <div className="search-wrap solid">
                  <Search size={15} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by username or name" />
                  {search.loading && <Spinner size={14} />}
                </div>
                {query.trim() && (
                  <div className="add-results">
                    {!candidates.length && !search.loading && <p className="hint-center">No one to add for “{query.trim()}”.</p>}
                    {candidates.map((u) => (
                      <button key={u.id} className="user-row as-btn" disabled={adding || u.blockedByMe || u.blocksMe} onClick={async () => {
                        setAdding(true);
                        try { await addMembers(conv.id, [u.id]); toast(`${u.displayName} added.`, 'ok'); setQuery(''); } catch (e: any) { toast(e?.message || 'Could not add this user.', 'error'); } finally { setAdding(false); }
                      }}>
                        <Avatar user={u} size={34} />
                        <div className="user-row-text"><div className="user-row-name">{u.displayName}</div><div className="user-row-sub">@{u.username}</div></div>
                        <Plus size={16} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="info-section">
              <div className="info-section-title"><Link2 size={15} /> Invite link</div>
              {isAdmin ? (
                <>
                  <div className="info-row">
                    <span>Anyone with the link can join</span>
                    <Toggle checked={!!conv.inviteToken} onChange={async (v) => {
                      setInviteBusy(true);
                      try { await setInvite(conv.id, v); toast(v ? 'Invite link is active.' : 'Invite link turned off.', 'ok'); } catch (e: any) { toast(e?.message || 'Could not update invite link.', 'error'); } finally { setInviteBusy(false); }
                    }} disabled={inviteBusy} label="Invite link" />
                  </div>
                  {conv.inviteToken && (
                    <div className="invite-row">
                      <code>{location.origin + '/?invite=' + conv.inviteToken}</code>
                      <button className="btn btn-ghost btn-sm" onClick={copyInvite}><Copy size={14} /> Copy</button>
                    </div>
                  )}
                </>
              ) : <p className="hint-center">Only group admins can manage invite links.</p>}
            </div>

            <div className="info-section">
              <div className="info-row"><BellOff size={16} /><span>Mute notifications</span>
                <Toggle checked={conv.mutedUntil > Date.now()} onChange={(v) => setChatSettings(conv.id, { mutedUntil: v ? Date.now() + 365 * 86400_000 : 0 }).catch(() => {})} label="Mute group" />
              </div>
            </div>

            <button className="btn btn-danger-ghost btn-block" onClick={() => setConfirmLeave(true)}><LogOut size={16} /> Leave group</button>
          </div>
        )}
      </Modal>
      <ReportModal open={reportOpen} onClose={() => setReportOpen(false)} target={conv.type === 'direct' ? peer || null : null} />
      <Modal
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        title="Leave group?"
        footer={(
          <>
            <button className="btn btn-ghost" onClick={() => setConfirmLeave(false)}>Cancel</button>
            <button className="btn btn-danger" onClick={async () => {
              setConfirmLeave(false); onClose();
              try { await removeMember(conv.id, myId); toast('You left the group.', 'ok'); } catch (e: any) { toast(e?.message || 'Could not leave the group.', 'error'); }
            }}>Leave</button>
          </>
        )}
      >
        <p className="confirm-text">You will stop receiving messages from “{conv.name}”. Other members stay in the group.</p>
      </Modal>
    </>
  );
}

export function ReportModal({ open, onClose, target, messageId }: { open: boolean; onClose: () => void; target: PublicUser | null; messageId?: string }) {
  const { toast } = useApp();
  const [reason, setReason] = useState('spam');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setReason('spam'); setDetails(''); } }, [open]);
  if (!target) return <Modal open={false} onClose={onClose}><span /></Modal>;
  const submit = async () => {
    setBusy(true);
    try {
      await api('POST', '/api/users/reports', { targetUserId: target.id, messageId, reason, details: details.trim() });
      toast('Report sent to the VYRO moderation team. Thank you.', 'ok');
      onClose();
    } catch (e: any) { toast(e?.message || 'Could not send the report.', 'error'); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Report @${target.username}`} footer={(
      <>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-danger" disabled={busy} onClick={submit}>{busy ? <Spinner size={16} /> : 'Send report'}</button>
      </>
    )}>
      <div className="form-grid">
        <div className="chips wrap">
          {[['spam', 'Spam'], ['abuse', 'Abuse'], ['harassment', 'Harassment'], ['impersonation', 'Impersonation'], ['scam', 'Scam'], ['other', 'Other']].map(([k, label]) => (
            <button key={k} className={cx('chip', reason === k && 'on')} onClick={() => setReason(k)}>{label}</button>
          ))}
        </div>
        <div className="field">
          <span className="field-label">Details (optional)</span>
          <textarea className="textarea" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} rows={3} placeholder="Tell moderators what happened" />
        </div>
        <p className="auth-note">Moderators review reports. They cannot read your end-to-end encrypted messages; reports include the reference to the message and your details.</p>
      </div>
    </Modal>
  );
}

/* ====================================================================== */
/* Forward modal                                                          */
/* ====================================================================== */
function ForwardModal({ msg, conv, open, onClose }: { msg: Message | null; conv: Conversation; open: boolean; onClose: () => void }) {
  const { conversations, me, forwardMessage, toast } = useApp();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setSelected([]); }, [open]);
  const targets = conversations.filter((c) => c.id !== conv.id && !c.archived);
  const toggle = (id: string) => setSelected((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const go = async () => {
    if (!msg || !selected.length) return;
    setBusy(true);
    try {
      await forwardMessage(msg, conv, selected);
      toast(`Forwarded to ${selected.length} chat${selected.length > 1 ? 's' : ''}.`, 'ok');
      onClose();
    } catch (e: any) { toast(e?.message || 'Could not forward the message.', 'error'); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Forward to…" sheet footer={(
      <>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !selected.length} onClick={go}>{busy ? <Spinner size={16} /> : `Forward${selected.length ? ' · ' + selected.length : ''}`}</button>
      </>
    )}>
      <div className="user-results">
        {!targets.length && <EmptyState icon={<MessageSquare size={24} />} title="No other chats" text="Start another chat first, then you can forward messages to it." />}
        {targets.map((c) => {
          const on = selected.includes(c.id);
          return (
            <button key={c.id} className="user-row as-btn" onClick={() => toggle(c.id)}>
              {c.type === 'group' ? (
                <span className="avatar group-avatar" style={{ width: 40, height: 40 }}>{c.avatar ? <img src={c.avatar} alt="" /> : <Users size={17} />}</span>
              ) : <Avatar user={convAvatarUser(c, me?.id)} size={40} />}
              <div className="user-row-text"><div className="user-row-name">{convTitle(c, me?.id)}</div><div className="user-row-sub">{c.type === 'group' ? c.memberCount + ' members' : 'Private chat'}</div></div>
              <span className={cx('check-circle', on && 'on')}>{on && <Check size={14} />}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/* ====================================================================== */
/* Thread                                                                 */
/* ====================================================================== */
export function ChatThread({ convId, onBack, onOpenConv }: { convId: string; onBack: () => void; onOpenConv?: (id: string) => void }) {
  const app = useApp();
  const { me, conversations, messages, hasMore, typing, presence, translations, loadOlder, markRead, openConversation, startCall, react, translateMessage, deleteMessage, sendMessage, toast, connected, decryptMessage } = app;
  const conv = conversations.find((c) => c.id === convId);
  const list = messages[convId] || [];
  const myId = me!.id;
  const [showSearch, setShowSearch] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [showInfo, setShowInfo] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menuMsg, setMenuMsg] = useState<Message | null>(null);
  const [forwardMsg, setForwardMsg] = useState<Message | null>(null);
  const [reportMsg, setReportMsg] = useState<Message | null>(null);
  const [confirmDel, setConfirmDel] = useState<Message | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevLen = useRef(0);

  useEffect(() => {
    setReplyTo(null); setEditing(null); setShowSearch(false); setSearchQ(''); setShowInfo(false); setMenuMsg(null);
    stickRef.current = true; prevLen.current = 0;
  }, [convId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current && list.length !== prevLen.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevLen.current = list.length;
  }, [list]);

  // mark read while the thread is open and visible (depends only on primitives to avoid render loops)
  const lastSeq = list.length ? list[list.length - 1].seq : 0;
  const readWatermark = conv?.lastReadSeq || 0;
  useEffect(() => {
    if (!lastSeq) return;
    const mark = () => { if (document.visibilityState === 'visible') markRead(convId, lastSeq); };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [convId, lastSeq, readWatermark, markRead]);

  if (!conv) {
    return (
      <div className="thread-pane">
        <div className="thread-empty">
          <EmptyState icon={<MessageSquare size={26} />} title="Chat not available" text="This conversation was removed or does not exist." action={<button className="btn btn-ghost btn-sm" onClick={onBack}>Back to chats</button>} />
        </div>
      </div>
    );
  }

  const peer = convPeer(conv, myId);
  const title = convTitle(conv, myId);
  const line = peer ? presenceLine(peer.id, presence, peer) : { online: false, text: '' };
  const typingUsers = Object.keys(typing[convId] || {}).filter((u) => u !== myId && Date.now() - (typing[convId][u] || 0) < 4500);
  const typingNames = typingUsers.map((u) => conv.members.find((m) => m.id === u)?.displayName || 'Someone');
  const subtitle = typingUsers.length
    ? (conv.type === 'group' ? `${typingNames.slice(0, 2).join(', ')}${typingUsers.length > 2 ? ' and others' : ''} typing…` : 'typing…')
    : conv.type === 'group' ? `${conv.memberCount} members${conv.description ? ' · ' + conv.description : ''}` : line.text;

  const q = searchQ.trim().toLowerCase();
  const results = q ? list.filter((m) => !m.deletedAt && m.kind !== 'system' && (decryptMessage(m, conv)?.x || '').toLowerCase().includes(q)) : [];

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (el.scrollTop < 50 && hasMore[convId] && !loadingOlder) {
      setLoadingOlder(true);
      const before = el.scrollHeight;
      loadOlder(convId).finally(() => requestAnimationFrame(() => { const e2 = scrollRef.current; if (e2) e2.scrollTop += e2.scrollHeight - before; setLoadingOlder(false); }));
    }
  };

  const jumpTo = (m: Message) => {
    setHighlight(m.id);
    document.getElementById('msg-' + m.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => setHighlight(null), 1800);
  };

  const menuPayload = menuMsg ? decryptMessage(menuMsg, conv) : null;
  const menuOwn = menuMsg?.senderId === myId;
  const menuSender = menuMsg ? conv.members.find((m) => m.id === menuMsg.senderId) : undefined;

  return (
    <div className="thread-pane">
      <div className="thread-head">
        <button className="icon-btn back-btn" onClick={onBack} aria-label="Back to chats"><ArrowLeft size={20} /></button>
        <button className="thread-peer" onClick={() => setShowInfo(true)}>
          {conv.type === 'group' ? (
            <span className="avatar group-avatar" style={{ width: 40, height: 40 }}>{conv.avatar ? <img src={conv.avatar} alt="" /> : <Users size={18} />}</span>
          ) : <Avatar user={{ ...(peer || {}), id: peer?.id || conv.id, displayName: title, avatar: peer?.avatar || null }} size={40} online={line.online} />}
          <span className="thread-peer-text">
            <b>{title}</b>
            <small className={cx(typingUsers.length > 0 && 'typing-text')}>{subtitle}</small>
          </span>
        </button>
        <div className="thread-actions">
          {conv.type === 'direct' && (
            <>
              <button className="icon-btn" onClick={() => startCall(convId, 'voice')} title="Voice call" aria-label="Voice call" disabled={!connected}><Phone size={18} /></button>
              <button className="icon-btn" onClick={() => startCall(convId, 'video')} title="Video call" aria-label="Video call" disabled={!connected}><Video size={18} /></button>
            </>
          )}
          <button className={cx('icon-btn', showSearch && 'active')} onClick={() => { setShowSearch((v) => !v); setSearchQ(''); }} title="Search in chat" aria-label="Search in chat"><Search size={18} /></button>
          <button className="icon-btn" onClick={() => setShowInfo(true)} title="Chat info" aria-label="Chat info"><Info size={18} /></button>
        </div>
        {showSearch && (
          <div className="thread-search">
            <Search size={15} />
            <input autoFocus value={searchQ} onChange={(e) => setSearchQ(e.target.value)} placeholder="Search this conversation" aria-label="Search messages" />
            {q && <span className="search-count">{results.length} found</span>}
            <button className="icon-btn tiny" onClick={() => { setShowSearch(false); setSearchQ(''); }} aria-label="Close search"><X size={15} /></button>
            {q && results.length > 0 && (
              <div className="thread-search-results">
                {results.slice(-30).reverse().map((m) => (
                  <button key={m.id} className="search-hit" onClick={() => { jumpTo(m); }}>
                    <b>{m.senderId === myId ? 'You' : conv.members.find((x) => x.id === m.senderId)?.displayName || 'Unknown'}</b>
                    <span>{decryptMessage(m, conv)?.x}</span>
                    <small>{formatDay(m.createdAt)} {formatClock(m.createdAt)}</small>
                  </button>
                ))}
                {hasMore[convId] && (
                  <button className="btn btn-ghost btn-sm btn-block" disabled={loadingOlder} onClick={() => { setLoadingOlder(true); loadOlder(convId).finally(() => setLoadingOlder(false)); }}>
                    {loadingOlder ? <Spinner size={14} /> : 'Search older messages'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="thread-body" ref={scrollRef} onScroll={onScroll}>
        {hasMore[convId] && (
          <div className="load-older">
            <button className="btn btn-ghost btn-sm" disabled={loadingOlder} onClick={async () => { setLoadingOlder(true); const el = scrollRef.current; const before = el?.scrollHeight || 0; await loadOlder(convId); requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop += scrollRef.current.scrollHeight - before; }); setLoadingOlder(false); }}>
              {loadingOlder ? <Spinner size={14} /> : 'Load older messages'}
            </button>
          </div>
        )}
        {!list.length && (
          <div className="thread-start">
            <EmptyState
              icon={<ShieldCheck size={26} />}
              title={conv.type === 'group' ? `Welcome to ${conv.name}` : `Say hello to ${title}`}
              text="Messages, photos, files and calls are protected with end-to-end encryption. No one outside this chat can read them."
            />
          </div>
        )}
        {list.map((m, i) => {
          const prev = list[i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          return (
            <React.Fragment key={m.id}>
              {newDay && <div className="day-sep"><span>{formatDay(m.createdAt)}</span></div>}
              <MessageBubble
                msg={m}
                conv={conv}
                allMessages={list}
                highlight={highlight === m.id}
                onMore={setMenuMsg}
                onReply={(x) => { setEditing(null); setReplyTo(x); }}
                onEdit={(x) => { setReplyTo(null); setEditing(x); }}
                onLightbox={setLightbox}
              />
            </React.Fragment>
          );
        })}
        {typingUsers.length > 0 && (
          <div className="typing-row"><span className="typing-dots"><i /><i /><i /></span></div>
        )}
        <div style={{ height: 6 }} />
      </div>

      <Composer
        conv={conv}
        replyTo={replyTo}
        editing={editing}
        onCancelReply={() => setReplyTo(null)}
        onCancelEdit={() => setEditing(null)}
        onSent={() => { stickRef.current = true; requestAnimationFrame(() => { const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; }); }}
      />

      {/* message options */}
      <Modal open={!!menuMsg} onClose={() => setMenuMsg(null)} sheet title={menuMsg ? (menuOwn ? 'Your message' : `From ${menuSender?.displayName || 'member'}`) : ''}>
        {menuMsg && !menuMsg.deletedAt && (
          <div className="msg-menu">
            <div className="quick-reacts">
              {QUICK_EMOJI.map((e) => {
                const mine = menuMsg.reactions?.some((r) => r.userId === myId && r.emoji === e);
                return <button key={e} className={cx('quick-react', mine && 'mine')} onClick={() => { setMenuMsg(null); react(convId, menuMsg, e).catch(() => toast('Could not react.', 'error')); }}>{e}</button>;
              })}
            </div>
            <div className="menu-list">
              <button className="menu-item" onClick={() => { const m = menuMsg; setMenuMsg(null); setEditing(null); setReplyTo(m); }}><Reply size={17} /> Reply</button>
              {menuPayload?.x && (
                <button className="menu-item" onClick={async () => { try { await navigator.clipboard.writeText(menuPayload.x!); toast('Copied to clipboard.', 'ok'); } catch { toast('Clipboard is not available.', 'error'); } setMenuMsg(null); }}><Copy size={17} /> Copy text</button>
              )}
              {menuPayload?.x && menuMsg.kind === 'text' && (
                <button className="menu-item" onClick={() => { const m = menuMsg; setMenuMsg(null); translateMessage(m); setTimeout(() => jumpTo(m), 50); }}><Volume2 size={17} /> Translate</button>
              )}
              <button className="menu-item" onClick={() => { const m = menuMsg; setMenuMsg(null); setForwardMsg(m); }}><ExternalLink size={17} /> Forward</button>
              {menuOwn && (
                <>
                  <button className="menu-item" onClick={() => { const m = menuMsg; setMenuMsg(null); setReplyTo(null); setEditing(m); }}><Pencil size={17} /> Edit</button>
                  <button className="menu-item danger" onClick={() => { const m = menuMsg; setMenuMsg(null); setConfirmDel(m); }}><Trash2 size={17} /> Delete for everyone</button>
                </>
              )}
              {!menuOwn && menuSender && !menuSender.deleted && (
                <button className="menu-item danger" onClick={() => { const m = menuMsg; setMenuMsg(null); setReportMsg(m); }}><Flag size={17} /> Report message</button>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ForwardModal msg={forwardMsg} conv={conv} open={!!forwardMsg} onClose={() => setForwardMsg(null)} />
      <ReportModal open={!!reportMsg} onClose={() => setReportMsg(null)} target={reportMsg ? conv.members.find((m) => m.id === reportMsg.senderId) || null : null} messageId={reportMsg?.id} />
      <ChatInfoModal conv={conv} open={showInfo} onClose={() => setShowInfo(false)} onSelectConv={onOpenConv} />

      <Modal
        open={!!confirmDel}
        onClose={() => setConfirmDel(null)}
        title="Delete message?"
        footer={(
          <>
            <button className="btn btn-ghost" onClick={() => setConfirmDel(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={async () => {
              const m = confirmDel; setConfirmDel(null);
              if (!m) return;
              try { await deleteMessage(convId, m); toast('Message deleted for everyone.', 'ok'); } catch (e: any) { toast(e?.message || 'Could not delete the message.', 'error'); }
            }}>Delete</button>
          </>
        )}
      >
        <p className="confirm-text">This removes the message for everyone in the chat. It cannot be undone.</p>
      </Modal>

      <Lightbox src={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
}

export default ChatThread;
