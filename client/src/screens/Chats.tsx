import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, ArchiveRestore, BellOff, Bell, CheckCheck, MessageSquarePlus, MoreVertical, Pencil, Pin, PinOff,
  Search, Trash2, Users, UserPlus, UserRound, X, MessageCircle, Loader2, Check,
} from 'lucide-react';
import { useApp } from '../state';
import { api, ApiError } from '../lib/api';
import type { Conversation, PublicUser } from '../lib/types';
import { cx, formatListTime } from '../lib/util';
import { Avatar, EmptyState, Modal, Spinner } from '../components/ui';
import { convAvatarUser, convPeer, convTitle, messagePreview, presenceLine } from '../lib/conv';

/* ---------------- chat list ---------------- */
export function ChatList({ onSelect, onNewChat, onNewGroup }: { onSelect: (convId: string) => void; onNewChat: () => void; onNewGroup: () => void }) {
  const app = useApp();
  const { conversations, me, typing, presence, decryptMessage, setChatSettings, deleteConversation, markRead, messages, toast } = app;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [menuConv, setMenuConv] = useState<Conversation | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Conversation | null>(null);
  const myId = me?.id;
  const now = Date.now();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      if (c.archived) return false;
      if (filter === 'unread' && !c.unread) return false;
      if (filter === 'groups' && c.type !== 'group') return false;
      if (!q) return true;
      const title = convTitle(c, myId).toLowerCase();
      if (title.includes(q)) return true;
      if (c.members.some((m) => (m.displayName || '').toLowerCase().includes(q) || (m.username || '').toLowerCase().includes(q))) return true;
      const loaded = messages[c.id];
      if (loaded?.some((m) => {
        if (m.deletedAt) return false;
        const p = decryptMessage(m, c);
        return !!p?.x && p.x.toLowerCase().includes(q);
      })) return true;
      return false;
    }).sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  }, [conversations, query, filter, myId, messages, decryptMessage]);

  const archived = conversations.filter((c) => c.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const totalUnread = conversations.reduce((n, c) => n + (c.archived ? 0 : c.unread), 0);

  const renderRow = (c: Conversation) => {
    const peer = convPeer(c, myId);
    const title = convTitle(c, myId);
    const av = convAvatarUser(c, myId);
    const activeTyping = Object.keys(typing[c.id] || {}).filter((u) => u !== myId && Date.now() - typing[c.id][u] < 4500);
    const preview = activeTyping.length ? null : messagePreview(c, c.lastMessage, myId, decryptMessage);
    const online = c.type === 'direct' && peer ? (presence[peer.id]?.online ?? !!peer.online) : false;
    const muted = c.mutedUntil > now;
    return (
      <div
        key={c.id}
        className={cx('chat-row', c.unread > 0 && 'has-unread')}
        role="button"
        tabIndex={0}
        onClick={() => onSelect(c.id)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(c.id); } }}
        onContextMenu={(e) => { e.preventDefault(); setMenuConv(c); }}
      >
        {c.type === 'group' ? (
          <span className="avatar group-avatar" style={{ width: 48, height: 48 }}>
            {c.avatar ? <img src={c.avatar} alt="" /> : <Users size={20} />}
          </span>
        ) : (
          <Avatar user={av} size={48} online={online} />
        )}
        <div className="chat-row-main">
          <div className="chat-row-top">
            <span className="chat-row-name">{title}</span>
            {c.pinned && <Pin size={12} className="muted-ico" />}
            {muted && <BellOff size={12} className="muted-ico" />}
            <span className="chat-row-time">{c.lastMessage ? formatListTime(c.lastMessage.createdAt) : ''}</span>
          </div>
          <div className="chat-row-bottom">
            <span className={cx('chat-row-preview', activeTyping.length > 0 && 'typing-text')}>
              {activeTyping.length ? (c.type === 'group' ? 'typing…' : 'typing…') : preview}
            </span>
            {c.unread > 0 && <span className={cx('unread-badge', muted && 'muted')}>{c.unread > 99 ? '99+' : c.unread}</span>}
          </div>
        </div>
        <button className="icon-btn chat-row-more" aria-label={'Options for ' + title} onClick={(e) => { e.stopPropagation(); setMenuConv(c); }}>
          <MoreVertical size={17} />
        </button>
      </div>
    );
  };

  return (
    <div className="list-pane">
      <div className="pane-head">
        <div>
          <h2>Chats</h2>
          {totalUnread > 0 && <span className="pane-sub">{totalUnread} unread</span>}
        </div>
        <div className="pane-actions">
          <button className="icon-btn" onClick={onNewGroup} title="New group" aria-label="New group"><Users size={19} /></button>
          <button className="btn btn-primary btn-sm" onClick={onNewChat}><MessageSquarePlus size={16} /> New chat</button>
        </div>
      </div>

      <div className="search-wrap">
        <Search size={16} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats and messages" aria-label="Search chats" />
        {query && <button className="icon-btn tiny" onClick={() => setQuery('')} aria-label="Clear search"><X size={14} /></button>}
      </div>

      <div className="chips">
        {(['all', 'unread', 'groups'] as const).map((f) => (
          <button key={f} className={cx('chip', filter === f && 'on')} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'unread' ? 'Unread' : 'Groups'}
          </button>
        ))}
      </div>

      <div className="list-scroll">
        {archived.length > 0 && (
          <button className="archive-row" onClick={() => setShowArchived((v) => !v)}>
            <Archive size={16} />
            <span>Archived</span>
            <span className="archive-count">{archived.length}</span>
          </button>
        )}
        {showArchived && archived.map(renderRow)}
        {filtered.map(renderRow)}
        {!filtered.length && !showArchived && (
          <EmptyState
            icon={<MessageCircle size={26} />}
            title={query ? 'No chats found' : filter === 'unread' ? 'No unread chats' : 'No conversations yet'}
            text={query ? 'Try another name or word.' : 'Find someone by username and start a private chat.'}
            action={!query && filter === 'all' ? <button className="btn btn-primary btn-sm" onClick={onNewChat}><UserPlus size={15} /> Find people</button> : undefined}
          />
        )}
      </div>

      <Modal open={!!menuConv} onClose={() => setMenuConv(null)} title={menuConv ? convTitle(menuConv, myId) : ''} sheet>
        {menuConv && (
          <div className="menu-list">
            <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { pinned: !c.pinned }).catch(() => toast('Could not update chat.', 'error')); }}>
              {menuConv.pinned ? <PinOff size={17} /> : <Pin size={17} />} {menuConv.pinned ? 'Unpin chat' : 'Pin chat'}
            </button>
            <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { archived: !c.archived }).catch(() => toast('Could not update chat.', 'error')); }}>
              {menuConv.archived ? <ArchiveRestore size={17} /> : <Archive size={17} />} {menuConv.archived ? 'Unarchive chat' : 'Archive chat'}
            </button>
            {menuConv.mutedUntil > Date.now() ? (
              <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { mutedUntil: 0 }).catch(() => toast('Could not update chat.', 'error')); }}>
                <Bell size={17} /> Unmute notifications
              </button>
            ) : (
              <>
                <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { mutedUntil: Date.now() + 8 * 3600_000 }).catch(() => toast('Could not update chat.', 'error')); }}>
                  <BellOff size={17} /> Mute for 8 hours
                </button>
                <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { mutedUntil: Date.now() + 7 * 86400_000 }).catch(() => toast('Could not update chat.', 'error')); }}>
                  <BellOff size={17} /> Mute for 1 week
                </button>
                <button className="menu-item" onClick={async () => { const c = menuConv; setMenuConv(null); await setChatSettings(c.id, { mutedUntil: Date.now() + 365 * 86400_000 }).catch(() => toast('Could not update chat.', 'error')); }}>
                  <BellOff size={17} /> Mute always
                </button>
              </>
            )}
            {menuConv.unread > 0 && (
              <button className="menu-item" onClick={() => { const c = menuConv; setMenuConv(null); markRead(c.id, c.lastMessage?.seq || 0); }}>
                <CheckCheck size={17} /> Mark as read
              </button>
            )}
            <button className="menu-item danger" onClick={() => { const c = menuConv; setMenuConv(null); setConfirmDelete(c); }}>
              <Trash2 size={17} /> {menuConv.type === 'group' ? 'Leave group' : 'Delete chat'}
            </button>
          </div>
        )}
      </Modal>

      <Modal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title={confirmDelete?.type === 'group' ? 'Leave group?' : 'Delete chat?'}
        footer={(
          <>
            <button className="btn btn-ghost" onClick={() => setConfirmDelete(null)}>Cancel</button>
            <button
              className="btn btn-danger"
              onClick={async () => {
                if (!confirmDelete) return;
                const id = confirmDelete.id;
                setConfirmDelete(null);
                try { await deleteConversation(id); toast(confirmDelete.type === 'group' ? 'You left the group.' : 'Chat deleted for you.', 'ok'); }
                catch (e: any) { toast(e?.message || 'Could not delete the chat.', 'error'); }
              }}
            >
              {confirmDelete?.type === 'group' ? 'Leave' : 'Delete'}
            </button>
          </>
        )}
      >
        <p className="confirm-text">
          {confirmDelete?.type === 'group'
            ? 'You will stop receiving messages from this group. Other members stay in the group.'
            : 'This hides the conversation from your chat list. The other person keeps their copy of the chat. A new message will bring it back.'}
        </p>
      </Modal>
    </div>
  );
}

/* ---------------- user search (shared) ---------------- */
export function useUserSearch(query: string, enabled = true) {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const q = query.trim();
    if (!enabled || !q) { setUsers([]); setLoading(false); setError(''); return; }
    setLoading(true);
    setError('');
    const t = setTimeout(async () => {
      try {
        const r = await api<{ users: PublicUser[] }>('GET', '/api/users/search?q=' + encodeURIComponent(q));
        setUsers(r.users);
      } catch (e: any) {
        setError(e?.message || 'Search failed.');
        setUsers([]);
      } finally { setLoading(false); }
    }, 280);
    return () => clearTimeout(t);
  }, [query, enabled]);
  return { users, loading, error };
}

/* ---------------- new chat ---------------- */
export function NewChatModal({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (convId: string) => void }) {
  const { startDirect, toast } = useApp();
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const { users, loading, error } = useUserSearch(query, open);
  useEffect(() => { if (open) setQuery(''); }, [open]);

  const pick = async (u: PublicUser) => {
    if (u.blockedByMe || u.blocksMe) { toast('You cannot message this user.', 'error'); return; }
    setBusyId(u.id);
    try {
      const conv = await startDirect(u.id);
      onClose();
      onPick(conv.id);
    } catch (e: any) {
      toast(e instanceof ApiError ? e.message : 'Could not start the chat.', 'error');
    } finally { setBusyId(null); }
  };

  return (
    <Modal open={open} onClose={onClose} title="New chat" sheet>
      <div className="search-wrap solid">
        <Search size={16} />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by username or name" aria-label="Search people" />
        {loading && <Loader2 size={16} className="spin" />}
      </div>
      <div className="user-results">
        {error && <div className="form-error">{error}</div>}
        {!query.trim() && <p className="hint-center">Enter a @username or a name. No phone number is needed.</p>}
        {query.trim() && !loading && !users.length && !error && <p className="hint-center">No user found for “{query.trim()}”.</p>}
        {users.map((u) => (
          <div key={u.id} className="user-row">
            <Avatar user={u} size={42} online={u.online} />
            <div className="user-row-text">
              <div className="user-row-name">{u.displayName}</div>
              <div className="user-row-sub">@{u.username}</div>
            </div>
            <button className="btn btn-primary btn-sm" disabled={busyId === u.id || u.blockedByMe || u.blocksMe} onClick={() => pick(u)}>
              {busyId === u.id ? <Spinner size={14} /> : u.blockedByMe || u.blocksMe ? 'Unavailable' : 'Message'}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/* ---------------- new group ---------------- */
export function NewGroupModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (convId: string) => void }) {
  const { createGroup, toast } = useApp();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<PublicUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { users, loading } = useUserSearch(query, open);

  useEffect(() => { if (open) { setName(''); setDescription(''); setQuery(''); setSelected([]); setError(''); } }, [open]);
  const toggle = (u: PublicUser) => setSelected((s) => s.some((x) => x.id === u.id) ? s.filter((x) => x.id !== u.id) : [...s, u]);
  const create = async () => {
    setError('');
    if (!name.trim()) { setError('Give the group a name.'); return; }
    if (!selected.length) { setError('Add at least one member.'); return; }
    setBusy(true);
    try {
      const conv = await createGroup(name.trim(), description.trim(), selected.map((u) => u.id));
      onClose();
      onCreated(conv.id);
    } catch (e: any) { setError(e?.message || 'Could not create the group.'); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New group"
      sheet
      footer={(
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={create}>{busy ? <Spinner size={16} /> : `Create group${selected.length ? ' · ' + (selected.length + 1) : ''}`}</button>
        </>
      )}
    >
      <div className="form-grid">
        <div className="field">
          <span className="field-label">Group name</span>
          <div className="input-wrap"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Weekend crew" maxLength={60} /></div>
        </div>
        <div className="field">
          <span className="field-label">Description (optional)</span>
          <div className="input-wrap"><input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this group about?" maxLength={200} /></div>
        </div>
        {selected.length > 0 && (
          <div className="selected-chips">
            {selected.map((u) => (
              <button key={u.id} className="chip on" onClick={() => toggle(u)} title="Remove">@{u.username} <X size={12} /></button>
            ))}
          </div>
        )}
        <div className="field">
          <span className="field-label">Add members</span>
          <div className="search-wrap solid">
            <Search size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by username or name" />
            {loading && <Loader2 size={16} className="spin" />}
          </div>
        </div>
        <div className="user-results">
          {query.trim() && !users.length && !loading && <p className="hint-center">No user found.</p>}
          {users.map((u) => {
            const on = selected.some((x) => x.id === u.id);
            return (
              <button key={u.id} className="user-row as-btn" onClick={() => toggle(u)} disabled={!!u.blockedByMe || !!u.blocksMe}>
                <Avatar user={u} size={38} />
                <div className="user-row-text">
                  <div className="user-row-name">{u.displayName}</div>
                  <div className="user-row-sub">@{u.username}{u.blockedByMe || u.blocksMe ? ' · unavailable' : ''}</div>
                </div>
                <span className={cx('check-circle', on && 'on')}>{on && <Check size={14} />}</span>
              </button>
            );
          })}
        </div>
        {error && <div className="form-error">{error}</div>}
        <p className="auth-note">People can only be added if their privacy settings allow it. Group chats use end-to-end encryption.</p>
      </div>
    </Modal>
  );
}

/* small helper for other screens */
export function UserRow({ user, right }: { user: PublicUser; right?: React.ReactNode }) {
  const { presence } = useApp();
  const line = presenceLine(user.id, presence, user);
  return (
    <div className="user-row">
      <Avatar user={user} size={44} online={line.online} />
      <div className="user-row-text">
        <div className="user-row-name">{user.displayName}</div>
        <div className="user-row-sub">@{user.username} · {line.text}</div>
      </div>
      {right}
    </div>
  );
}

export { UserRound, Pencil };
