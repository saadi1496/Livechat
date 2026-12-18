import React, { useState } from 'react';
import { Ban, Flag, MessageSquare, Search, UserSearch, X } from 'lucide-react';
import { useApp } from '../state';
import { api } from '../lib/api';
import type { PublicUser } from '../lib/types';
import { Avatar, EmptyState, Modal, Spinner } from '../components/ui';
import { ReportModal } from './Thread';
import { presenceLine } from '../lib/conv';
import { useUserSearch } from './Chats';

export function DiscoverScreen({ onOpenConv }: { onOpenConv: (id: string) => void }) {
  const { startDirect, presence, toast } = useApp();
  const [query, setQuery] = useState('');
  const { users, loading, error } = useUserSearch(query, true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [profile, setProfile] = useState<(PublicUser & { blockedByMe?: boolean }) | null>(null);
  const [reportTarget, setReportTarget] = useState<PublicUser | null>(null);

  const message = async (u: PublicUser) => {
    setBusyId(u.id);
    try {
      const conv = await startDirect(u.id);
      setProfile(null);
      onOpenConv(conv.id);
    } catch (e: any) { toast(e?.message || 'Could not start a chat with this user.', 'error'); }
    finally { setBusyId(null); }
  };
  const openProfile = async (u: PublicUser) => {
    try {
      const r = await api<{ user: PublicUser }>('GET', '/api/users/' + u.id);
      setProfile(r.user as any);
    } catch (e: any) { toast(e?.message || 'Could not open this profile.', 'error'); }
  };
  const toggleBlock = async () => {
    if (!profile) return;
    try {
      if (profile.blockedByMe) { await api('DELETE', '/api/users/blocks/' + profile.id); toast(`Unblocked @${profile.username}.`, 'ok'); }
      else { await api('POST', '/api/users/blocks', { userId: profile.id }); toast(`Blocked @${profile.username}.`, 'ok'); }
      const r = await api<{ user: PublicUser }>('GET', '/api/users/' + profile.id);
      setProfile(r.user as any);
    } catch (e: any) { toast(e?.message || 'Could not update block.', 'error'); }
  };

  return (
    <div className="page-pane">
      <div className="pane-head">
        <div><h2>Discover</h2><span className="pane-sub">Find people by username or name</span></div>
      </div>
      <div className="page-scroll">
        <div className="search-wrap solid big">
          <Search size={18} />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search @username or name" aria-label="Search people" />
          {loading && <Spinner size={16} />}
          {query && !loading && <button className="icon-btn tiny" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} /></button>}
        </div>

        {!query.trim() && (
          <EmptyState
            icon={<UserSearch size={28} />}
            title="Find your people"
            text="Type a username or a name to find someone on VYRO. Usernames are unique public handles — no phone numbers are shown or needed."
          />
        )}
        {error && <div className="form-error" role="alert">{error}</div>}
        {query.trim() && !loading && !error && !users.length && (
          <EmptyState icon={<UserSearch size={26} />} title={`No one found for “${query.trim()}”`} text="Check the spelling, or share your @username so they can find you." />
        )}
        <div className="result-list">
          {users.map((u) => {
            const line = presenceLine(u.id, presence, u);
            return (
              <div key={u.id} className="user-row card">
                <button className="user-row-main" onClick={() => openProfile(u)}>
                  <Avatar user={u} size={46} online={line.online} />
                  <div className="user-row-text">
                    <div className="user-row-name">{u.displayName}{u.role === 'admin' && <span className="role-badge">Staff</span>}</div>
                    <div className="user-row-sub">@{u.username} · {line.text}</div>
                  </div>
                </button>
                <button className="btn btn-primary btn-sm" disabled={busyId === u.id || !!u.blockedByMe || !!u.blocksMe} onClick={() => message(u)}>
                  {busyId === u.id ? <Spinner size={14} /> : <><MessageSquare size={15} /> {u.blockedByMe || u.blocksMe ? 'Unavailable' : 'Message'}</>}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <Modal open={!!profile} onClose={() => setProfile(null)} title="Profile" sheet>
        {profile && (
          <div className="info-block">
            <div className="info-hero">
              <Avatar user={profile} size={76} />
              <h3>{profile.displayName}</h3>
              <span className="info-sub">@{profile.username}</span>
              {profile.bio && <p className="info-bio">{profile.bio}</p>}
            </div>
            <div className="info-actions">
              <button className="btn btn-primary" disabled={busyId === profile.id || profile.blockedByMe || profile.blocksMe} onClick={() => message(profile)}><MessageSquare size={16} /> Message</button>
              <button className="btn btn-ghost" onClick={toggleBlock}><Ban size={16} /> {profile.blockedByMe ? 'Unblock' : 'Block'}</button>
              <button className="btn btn-ghost" onClick={() => { const p = profile; setProfile(null); setReportTarget(p); }}><Flag size={16} /> Report</button>
            </div>
            {profile.blockedByMe && <p className="fine-print">You blocked this user. They cannot message or call you. Unblock them to chat again.</p>}
          </div>
        )}
      </Modal>
      <ReportModal open={!!reportTarget} onClose={() => setReportTarget(null)} target={reportTarget} />
    </div>
  );
}
