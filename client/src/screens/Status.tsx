import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, CirclePlus, Eye, Image as ImageIcon, Loader2, Plus, Trash2, Type, Users, VolumeX, X, BellOff, Send,
} from 'lucide-react';
import { useApp } from '../state';
import { api, uploadWithProgress } from '../lib/api';
import type { StatusGroup, StatusItem } from '../lib/types';
import { cx, STATUS_BG, formatBytes, timeAgo } from '../lib/util';
import { Avatar, EmptyState, Modal, Spinner } from '../components/ui';

interface StatusData { mine: StatusGroup | null; others: StatusGroup[]; muted: string[]; }

export function StatusScreen() {
  const { statusTick, bumpStatuses, toast, config, me } = useApp();
  const [data, setData] = useState<StatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [viewing, setViewing] = useState<{ group: StatusGroup; mine: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<StatusData>('GET', '/api/statuses');
      setData(r);
      setError('');
    } catch (e: any) { setError(e?.message || 'Could not load status.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load, statusTick]);

  const unmute = async (userId: string) => {
    try { await api('POST', '/api/statuses/mute', { userId, muted: false }); toast('Status updates unmuted.', 'ok'); load(); }
    catch (e: any) { toast(e?.message || 'Could not update.', 'error'); }
  };

  return (
    <div className="page-pane">
      <div className="pane-head">
        <div><h2>Status</h2><span className="pane-sub">Updates disappear after 24 hours</span></div>
        <button className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}><CirclePlus size={16} /> Add status</button>
      </div>
      <div className="page-scroll">
        {loading && <div className="center-pad"><Spinner size={24} /></div>}
        {error && !loading && <EmptyState icon={<ImageIcon size={26} />} title="Status did not load" text={error} action={<button className="btn btn-ghost btn-sm" onClick={load}>Try again</button>} />}
        {data && (
          <>
            <div className="my-status-card">
              <button className="my-status-left" onClick={() => data.mine ? setViewing({ group: data.mine, mine: true }) : setCreateOpen(true)}>
                <Avatar user={me ? { id: me.id, displayName: me.displayName, avatar: me.avatar } : null} size={52} />
                <span>
                  <b>My status</b>
                  <small>{data.mine ? `Tap to view · ${data.mine.statuses.length} update${data.mine.statuses.length > 1 ? 's' : ''}` : 'Share a text, photo or video'}</small>
                </span>
              </button>
              <button className="icon-btn primary" onClick={() => setCreateOpen(true)} aria-label="Add status" title="Add status"><Plus size={19} /></button>
            </div>

            <div className="section-label">Recent updates</div>
            {!data.others.length && (
              <EmptyState
                icon={<Users size={26} />}
                title="No status updates"
                text="When people you chat with share a status, it appears here for 24 hours."
              />
            )}
            <div className="status-grid">
              {data.others.map((g) => (
                <button key={g.user.id} className="status-card" onClick={() => setViewing({ group: g, mine: false })}>
                  {g.statuses[0].kind === 'text' ? (
                    <span className={cx('status-cover text')} style={{ background: STATUS_BG[g.statuses[0].bg || 'violet'] || STATUS_BG.violet }}>
                      <span>{(g.statuses[0].text || '').slice(0, 90)}</span>
                    </span>
                  ) : (
                    <StatusThumb item={g.statuses[0]} />
                  )}
                  <span className={cx('status-ring', g.hasUnviewed && 'unviewed')}>
                    <Avatar user={g.user} size={42} />
                  </span>
                  <span className="status-card-text">
                    <b>{g.user.displayName}</b>
                    <small>{timeAgo(g.latestAt || g.statuses[g.statuses.length - 1].createdAt)}</small>
                  </span>
                </button>
              ))}
            </div>

            {data.muted.length > 0 && (
              <>
                <div className="section-label">Muted updates</div>
                {data.muted.map((id) => (
                  <div key={id} className="plain-row"><BellOff size={16} /> <span>Muted status updates</span><button className="btn btn-ghost btn-sm" onClick={() => unmute(id)}>Unmute</button></div>
                ))}
              </>
            )}
            <p className="fine-print">Status updates are visible to your contacts (or everyone, if you choose). You can delete a status at any time or mute someone's updates.</p>
          </>
        )}
      </div>

      {createOpen && <CreateStatus onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); bumpStatuses(); }} />}
      {viewing && (
        <StatusViewer
          group={viewing.group}
          mine={viewing.mine}
          startIndex={0}
          onClose={() => { setViewing(null); bumpStatuses(); }}
          onChanged={load}
        />
      )}
    </div>
  );
}

function StatusThumb({ item }: { item: StatusItem }) {
  const { loadStatusMedia } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!item.attachmentUrl) return;
    loadStatusMedia(item.attachmentUrl).then((u) => { if (alive) setUrl(u); }).catch(() => {});
    return () => { alive = false; };
  }, [item.attachmentUrl, loadStatusMedia]);
  if (!url) return <span className="status-cover placeholder"><ImageIcon size={22} /></span>;
  return <img className="status-cover" src={url} alt="" loading="lazy" />;
}

/* ---------------- create ---------------- */
function CreateStatus({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { me, config, toast } = useApp();
  const [kind, setKind] = useState<'text' | 'image' | 'video'>('text');
  const [text, setText] = useState('');
  const [caption, setCaption] = useState('');
  const [bg, setBg] = useState('violet');
  const [privacy, setPrivacy] = useState<'contacts' | 'everyone'>(me?.privacy.statusPrivacy || 'contacts');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const chooseFile = (f: File | null) => {
    if (!f) return;
    const max = config?.maxUploadBytes || 30 * 1024 * 1024;
    if (f.size > max) { setError(`File is larger than ${formatBytes(max)}.`); return; }
    if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(f.type)) { setError('Choose a JPEG, PNG, WebP, GIF, MP4, WebM or MOV file.'); return; }
    setError('');
    setFile(f);
    setKind(f.type.startsWith('video/') ? 'video' : 'image');
    if (preview) URL.revokeObjectURL(preview);
    setPreview(URL.createObjectURL(f));
  };

  const post = async () => {
    setError('');
    setBusy(true);
    try {
      if (kind === 'text') {
        if (!text.trim()) { setError('Write something for your status.'); setBusy(false); return; }
        await api('POST', '/api/statuses', { kind: 'text', text: text.trim(), bg, privacy });
      } else {
        if (!file) { setError('Choose a photo or video first.'); setBusy(false); return; }
        setPct(0);
        const fd = new FormData();
        fd.append('file', file);
        fd.append('purpose', 'status');
        fd.append('mime', file.type);
        fd.append('name', file.name);
        const up = await uploadWithProgress<{ id: string }>('/api/attachments', fd, (p) => setPct(p));
        await api('POST', '/api/statuses', { kind, attachmentId: up.id, caption: caption.trim(), privacy });
      }
      toast('Status posted. It will disappear in 24 hours.', 'ok');
      onCreated();
    } catch (e: any) { setError(e?.message || 'Could not post the status.'); }
    finally { setBusy(false); setPct(null); }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="New status"
      sheet
      footer={(
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={post} disabled={busy}>{busy ? <Spinner size={16} /> : <><Send size={15} /> Post status</>}</button>
        </>
      )}
    >
      <div className="form-grid">
        <div className="seg">
          <button className={cx(kind === 'text' && 'on')} onClick={() => setKind('text')}><Type size={15} /> Text</button>
          <button className={cx(kind !== 'text' && 'on')} onClick={() => { if (!file) fileRef.current?.click(); else setKind(file.type.startsWith('video/') ? 'video' : 'image'); }}><ImageIcon size={15} /> Photo / Video</button>
        </div>
        <input ref={fileRef} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" onChange={(e) => { chooseFile(e.target.files?.[0] || null); e.target.value = ''; }} />
        {kind === 'text' ? (
          <>
            <div className="status-preview" style={{ background: STATUS_BG[bg] }}>
              <span>{text || 'Type your status…'}</span>
            </div>
            <div className="field">
              <span className="field-label">Text</span>
              <textarea className="textarea" rows={3} maxLength={700} value={text} onChange={(e) => setText(e.target.value)} placeholder="What's happening?" autoFocus />
              <span className="field-hint">{text.length}/700</span>
            </div>
            <div className="field">
              <span className="field-label">Background</span>
              <div className="bg-swatches">
                {Object.keys(STATUS_BG).map((k) => (
                  <button key={k} className={cx('bg-swatch', bg === k && 'on')} style={{ background: STATUS_BG[k] }} onClick={() => setBg(k)} aria-label={k + ' background'} />
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            {preview ? (
              <div className="status-preview-media">
                {kind === 'video' ? <video src={preview} controls playsInline /> : <img src={preview} alt="Preview" />}
                <button className="btn btn-ghost btn-sm change-media" onClick={() => fileRef.current?.click()}><ImageIcon size={14} /> Change file</button>
              </div>
            ) : (
              <button className="drop-zone" onClick={() => fileRef.current?.click()}><ImageIcon size={24} /><span>Choose a photo or video</span><small>Up to {formatBytes(config?.maxUploadBytes || 30 * 1024 * 1024)}</small></button>
            )}
            {file && <p className="fine-print">{file.name} · {formatBytes(file.size)}</p>}
            <div className="field">
              <span className="field-label">Caption (optional)</span>
              <input className="input" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={200} placeholder="Add a caption" />
            </div>
          </>
        )}
        <div className="field">
          <span className="field-label">Who can see this</span>
          <div className="chips">
            <button className={cx('chip', privacy === 'contacts' && 'on')} onClick={() => setPrivacy('contacts')}>My contacts</button>
            <button className={cx('chip', privacy === 'everyone' && 'on')} onClick={() => setPrivacy('everyone')}>Everyone</button>
          </div>
          <span className="field-hint">“Contacts” means people who share a chat with you.</span>
        </div>
        {pct !== null && <div className="upload-bar"><div className="upload-fill" style={{ width: pct + '%' }} /><span>Uploading… {pct}%</span></div>}
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

/* ---------------- viewer ---------------- */
function StatusViewer({ group, mine, startIndex, onClose, onChanged }: { group: StatusGroup; mine: boolean; startIndex: number; onClose: () => void; onChanged: () => void }) {
  const { me, loadStatusMedia, toast } = useApp();
  const [index, setIndex] = useState(startIndex);
  const [tick, setTick] = useState(0);
  const [progress, setProgress] = useState(0);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaErr, setMediaErr] = useState('');
  const [viewers, setViewers] = useState<{ user: any; viewedAt: number }[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [muted, setMuted] = useState(false);
  const item = group.statuses[index];
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewedRef = useRef<Set<string>>(new Set());

  const next = useCallback(() => {
    if (index < group.statuses.length - 1) { setIndex(index + 1); setTick((t) => t + 1); }
    else onClose();
  }, [index, group.statuses.length, onClose]);

  // mark viewed + load media
  useEffect(() => {
    if (!item) return;
    setProgress(0); setMediaUrl(null); setMediaErr('');
    if (!mine && !viewedRef.current.has(item.id)) {
      viewedRef.current.add(item.id);
      api('POST', `/api/statuses/${item.id}/view`).catch(() => {});
    }
    if (item.attachmentUrl) {
      let alive = true;
      loadStatusMedia(item.attachmentUrl).then((u) => { if (alive) setMediaUrl(u); }).catch((e: any) => { if (alive) setMediaErr(e?.message || 'Could not load media.'); });
      return () => { alive = false; };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  // auto advance timer (text = 5s; media = until ended or 30s max)
  useEffect(() => {
    if (!item) return;
    if (item.kind !== 'text' && mediaUrl) return; // advanced by video end or click
    const start = Date.now();
    const dur = item.kind === 'text' ? 5000 : 15000;
    const iv = setInterval(() => {
      const p = Math.min(1, (Date.now() - start) / dur);
      setProgress(p);
      if (p >= 1) { clearInterval(iv); next(); }
    }, 60);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, tick, mediaUrl]);

  const loadViewers = async () => {
    try { const r = await api<{ viewers: any[] }>('GET', `/api/statuses/${item.id}/viewers`); setViewers(r.viewers); }
    catch (e: any) { toast(e?.message || 'Could not load viewers.', 'error'); }
  };
  const remove = async () => {
    setConfirmDelete(false);
    try { await api('DELETE', '/api/statuses/' + item.id); toast('Status deleted.', 'ok'); onChanged(); onClose(); }
    catch (e: any) { toast(e?.message || 'Could not delete status.', 'error'); }
  };
  const toggleMute = async () => {
    const nm = !muted;
    try { await api('POST', '/api/statuses/mute', { userId: group.user.id, muted: nm }); setMuted(nm); toast(nm ? `Muted ${group.user.displayName}'s status updates.` : 'Unmuted status updates.', 'ok'); onChanged(); }
    catch (e: any) { toast(e?.message || 'Could not update.', 'error'); }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') { if (index > 0) setIndex(index - 1); else onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, next, onClose]);

  if (!item) return null;

  return (
    <div className="story" role="dialog" aria-modal="true">
      <div className="story-bg" style={{ background: item.kind === 'text' ? (STATUS_BG[item.bg || 'violet'] || STATUS_BG.violet) : '#05060a' }}>
        {item.kind !== 'text' && mediaUrl && item.kind === 'image' && <img className="story-media" src={mediaUrl} alt={item.caption || 'Status'} />}
        {item.kind !== 'text' && mediaUrl && item.kind === 'video' && (
          <video ref={videoRef} className="story-media" src={mediaUrl} autoPlay playsInline controls={false}
            onTimeUpdate={(e) => { const v = e.target as HTMLVideoElement; if (v.duration && isFinite(v.duration)) setProgress(Math.min(1, v.currentTime / v.duration)); }}
            onEnded={next} />
        )}
        {item.kind !== 'text' && !mediaUrl && !mediaErr && <div className="story-center"><Spinner size={26} /></div>}
        {item.kind !== 'text' && mediaErr && <div className="story-center"><p>{mediaErr}</p><button className="btn btn-ghost btn-sm" onClick={() => { setMediaErr(''); setTick((t) => t + 1); }}>Retry</button></div>}
      </div>

      <div className="story-top">
        <div className="story-bars">
          {group.statuses.map((s, i) => (
            <span key={s.id} className="story-bar"><i style={{ width: i < index ? '100%' : i === index ? `${Math.round(progress * 100)}%` : '0%' }} /></span>
          ))}
        </div>
        <div className="story-head">
          <Avatar user={group.user} size={36} />
          <div className="story-head-text">
            <b>{mine ? 'My status' : group.user.displayName}</b>
            <small>{timeAgo(item.createdAt)} · {item.expiresAt - Date.now() > 0 ? `${Math.max(1, Math.round((item.expiresAt - Date.now()) / 3600000))}h left` : 'expiring'}{item.privacy === 'everyone' ? ' · Everyone' : ''}</small>
          </div>
          {!mine && <button className="icon-btn on-dark" onClick={toggleMute} title="Mute status updates" aria-label="Mute status updates">{muted ? <BellOff size={18} /> : <VolumeX size={18} />}</button>}
          {mine && <button className="icon-btn on-dark" onClick={() => setConfirmDelete(true)} title="Delete status" aria-label="Delete status"><Trash2 size={18} /></button>}
          <button className="icon-btn on-dark" onClick={onClose} aria-label="Close status"><X size={20} /></button>
        </div>
      </div>

      <button className="story-zone left" onClick={() => { if (index > 0) { setIndex(index - 1); setTick((t) => t + 1); } else onClose(); }} aria-label="Previous status" />
      <button className="story-zone right" onClick={next} aria-label="Next status" />

      <div className="story-bottom">
        {item.kind === 'text' && <div className="story-text">{item.text}</div>}
        {item.kind !== 'text' && item.caption && <div className="story-caption">{item.caption}</div>}
        {mine && (
          <button className="story-viewers" onClick={loadViewers}><Eye size={16} /> {item.viewersCount || 0} view{(item.viewersCount || 0) === 1 ? '' : 's'} <ChevronRight size={14} /></button>
        )}
      </div>

      <Modal open={!!viewers} onClose={() => setViewers(null)} title="Viewed by" sheet>
        {viewers && !viewers.length && <p className="hint-center">No one has viewed this status yet.</p>}
        {viewers?.map((v) => (
          <div key={v.user.id} className="user-row"><Avatar user={v.user} size={38} /><div className="user-row-text"><div className="user-row-name">{v.user.displayName}</div><div className="user-row-sub">@{v.user.username} · {timeAgo(v.viewedAt)}</div></div></div>
        ))}
      </Modal>
      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete status?" footer={(
        <><button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button><button className="btn btn-danger" onClick={remove}>Delete</button></>
      )}>
        <p className="confirm-text">This status will be removed for everyone right away.</p>
      </Modal>
    </div>
  );
}
