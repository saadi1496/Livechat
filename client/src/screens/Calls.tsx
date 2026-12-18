import React, { useEffect } from 'react';
import { Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from 'lucide-react';
import { useApp } from '../state';
import { cx, formatDuration, formatListTime } from '../lib/util';
import { Avatar, EmptyState, Spinner } from '../components/ui';

export function CallsScreen({ onOpenConv }: { onOpenConv: (id: string) => void }) {
  const { calls, refreshCalls, startCall, connected, presence } = useApp();
  useEffect(() => { refreshCalls(); }, [refreshCalls]);

  const label = (c: (typeof calls)[number]) => {
    if (c.status === 'missed' || (c.direction === 'incoming' && !c.answeredAt && c.status !== 'declined')) return 'Missed ' + c.kind + ' call';
    if (c.status === 'declined') return c.direction === 'incoming' ? 'Declined call' : 'Declined';
    if (c.status === 'cancelled') return c.direction === 'outgoing' ? 'Cancelled call' : 'Missed call';
    if (c.status === 'accepted' || c.status === 'ended') return (c.direction === 'outgoing' ? 'Outgoing ' : 'Incoming ') + c.kind + ' call';
    return c.kind + ' call';
  };

  return (
    <div className="page-pane">
      <div className="pane-head">
        <div><h2>Calls</h2><span className="pane-sub">Voice and video calls over WebRTC</span></div>
        <button className="btn btn-ghost btn-sm" onClick={refreshCalls}><PhoneCall size={15} /> Refresh</button>
      </div>
      <div className="page-scroll">
        {!calls.length && (
          <EmptyState
            icon={<Phone size={26} />}
            title="No calls yet"
            text="Open a private chat and tap the phone or video button to call. Calls are direct and encrypted in transit with WebRTC."
          />
        )}
        <div className="result-list">
          {calls.map((c) => {
            const missed = c.status === 'missed' || (c.direction === 'incoming' && !c.answeredAt && c.status !== 'declined');
            const online = presence[c.other.id]?.online ?? c.other.online;
            const Icon = c.kind === 'video' ? Video : c.direction === 'outgoing' ? PhoneOutgoing : missed ? PhoneMissed : PhoneIncoming;
            return (
              <div key={c.id} className="call-row card">
                <button className="call-row-main" onClick={() => c.conversationId && onOpenConv(c.conversationId)}>
                  <Avatar user={c.other} size={46} />
                  <div className="user-row-text">
                    <div className={cx('user-row-name', missed && 'missed')}>{c.other.deleted ? 'Deleted user' : c.other.displayName}</div>
                    <div className={cx('user-row-sub', missed && 'missed')}>
                      <Icon size={13} /> {label(c)}{c.duration > 0 && (c.status === 'ended' || c.status === 'accepted') ? ` · ${formatDuration(c.duration)}` : ''} · {formatListTime(c.createdAt)}
                    </div>
                  </div>
                </button>
                <div className="call-row-actions">
                  <button className="icon-btn" title="Voice call" aria-label={'Voice call ' + c.other.displayName} disabled={!connected || !c.conversationId} onClick={() => startCall(c.conversationId, 'voice')}><Phone size={17} /></button>
                  <button className="icon-btn" title="Video call" aria-label={'Video call ' + c.other.displayName} disabled={!connected || !c.conversationId} onClick={() => startCall(c.conversationId, 'video')}><Video size={18} /></button>
                </div>
              </div>
            );
          })}
        </div>
        <p className="fine-print">Missed and declined calls appear here. If the other person is offline, the call is logged as missed and they get a notification.</p>
      </div>
    </div>
  );
}
