import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, SwitchCamera, Video, VideoOff } from 'lucide-react';
import { useApp } from '../state';
import { Avatar } from './ui';
import { formatDuration } from '../lib/util';

/** Quiet ringtone built with WebAudio (no audio files, no external requests). */
function useRingtone(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let ctx: AudioContext | null = null;
    let timer: any = null;
    let stopped = false;
    const beep = (at: number, freq: number, dur: number) => {
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.08, at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + dur + 0.05);
    };
    const ring = () => {
      if (!ctx || stopped) return;
      const t = ctx.currentTime + 0.02;
      beep(t, 740, 0.22); beep(t + 0.28, 880, 0.22); beep(t + 0.62, 740, 0.22); beep(t + 0.9, 880, 0.26);
    };
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      ctx = new AC();
      ctx.resume?.().catch(() => {});
      ring();
      timer = setInterval(ring, 2200);
    } catch { /* audio not available: the visual alert still shows */ }
    return () => { stopped = true; clearInterval(timer); try { ctx?.close(); } catch { /* ignore */ } };
  }, [active]);
}

function useDuration(since: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [since]);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

export function CallOverlay() {
  const { incomingCall, activeCall, acceptCall, rejectCall, endCall, toggleMute, toggleCamera, switchCamera } = useApp();
  useRingtone(!!incomingCall && !activeCall);
  const active = !!activeCall;
  const remoteRef = useRef<HTMLVideoElement>(null);
  const localRef = useRef<HTMLVideoElement>(null);
  const remoteStream = activeCall?.remoteStream || null;
  const localStream = activeCall?.localStream || null;
  const duration = useDuration(activeCall?.connectedAt || null);

  useEffect(() => {
    if (remoteRef.current && remoteStream) {
      remoteRef.current.srcObject = remoteStream;
      remoteRef.current.play().catch(() => {});
    }
  }, [remoteStream, activeCall?.status, activeCall?.kind]);
  useEffect(() => {
    if (localRef.current && localStream) {
      localRef.current.srcObject = localStream;
      localRef.current.play().catch(() => {});
    }
  }, [localStream, activeCall?.kind]);

  useEffect(() => {
    if (!incomingCall) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') rejectCall(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [incomingCall, rejectCall]);

  if (incomingCall && !activeCall) {
    const { from, kind } = incomingCall;
    return (
      <div className="call-screen incoming" role="dialog" aria-modal="true" aria-label={'Incoming ' + kind + ' call from ' + from.displayName}>
        <div className="call-top">
          <span className="call-kind">{kind === 'video' ? <Video size={15} /> : <Phone size={15} />} Incoming {kind} call</span>
        </div>
        <div className="call-center">
          <div className="call-pulse"><Avatar user={from} size={104} /></div>
          <h2>{from.displayName}</h2>
          <p>@{from.username} · VYRO encrypted call</p>
        </div>
        <div className="call-controls incoming-controls">
          <button className="call-btn red" onClick={rejectCall} aria-label="Decline call"><PhoneOff size={26} /><span>Decline</span></button>
          <button className="call-btn green" onClick={acceptCall} aria-label="Accept call">{kind === 'video' ? <Video size={26} /> : <Phone size={26} />}<span>Accept</span></button>
        </div>
      </div>
    );
  }

  if (!activeCall) return null;
  const isVideo = activeCall.kind === 'video';
  const showRemoteVideo = isVideo && activeCall.remoteStream && activeCall.status === 'active';
  const statusText = activeCall.status === 'ringing'
    ? (activeCall.direction === 'out' ? 'Ringing…' : 'Connecting…')
    : activeCall.status === 'connecting' ? 'Connecting…'
      : formatDuration(duration);

  return (
    <div className={'call-screen active ' + (showRemoteVideo ? 'video-on' : '')} role="dialog" aria-modal="true" aria-label={activeCall.kind + ' call with ' + activeCall.peer.displayName}>
      {isVideo && <video ref={remoteRef} className="call-remote-video" autoPlay playsInline muted={false} />}
      <div className="call-top">
        <span className="call-kind">{isVideo ? <Video size={15} /> : <Phone size={15} />} {activeCall.direction === 'out' ? 'Outgoing' : 'Incoming'} {activeCall.kind} call · end-to-end encrypted</span>
      </div>

      {!showRemoteVideo && (
        <div className="call-center">
          <Avatar user={activeCall.peer} size={108} />
          <h2>{activeCall.peer.displayName}</h2>
          <p className="call-status">{statusText}</p>
          {activeCall.status === 'ringing' && activeCall.direction === 'out' && <p className="call-hint">Waiting for the other person to answer…</p>}
          {isVideo && activeCall.status === 'active' && !activeCall.remoteStream && <p className="call-hint">Camera is off on the other side</p>}
        </div>
      )}

      {showRemoteVideo && (
        <div className="call-remote-info">
          <b>{activeCall.peer.displayName}</b>
          <span>{formatDuration(duration)}</span>
        </div>
      )}

      {isVideo && localStream && !activeCall.camOff && (
        <video ref={localRef} className="call-local-video" autoPlay playsInline muted />
      )}

      <div className="call-controls">
        <button className={'call-btn dark ' + (activeCall.muted ? 'off' : '')} onClick={toggleMute} aria-label={activeCall.muted ? 'Unmute microphone' : 'Mute microphone'} title={activeCall.muted ? 'Unmute' : 'Mute'}>
          {activeCall.muted ? <MicOff size={24} /> : <Mic size={24} />}<span>{activeCall.muted ? 'Unmute' : 'Mute'}</span>
        </button>
        {isVideo && (
          <>
            <button className={'call-btn dark ' + (activeCall.camOff ? 'off' : '')} onClick={toggleCamera} aria-label={activeCall.camOff ? 'Turn camera on' : 'Turn camera off'} title={activeCall.camOff ? 'Camera on' : 'Camera off'}>
              {activeCall.camOff ? <VideoOff size={24} /> : <Video size={24} />}<span>{activeCall.camOff ? 'Camera on' : 'Camera off'}</span>
            </button>
            <button className="call-btn dark" onClick={() => switchCamera().catch(() => {})} aria-label="Switch camera" title="Switch camera">
              <SwitchCamera size={24} /><span>Flip</span>
            </button>
          </>
        )}
        <button className="call-btn red" onClick={endCall} aria-label="End call" title="End call"><PhoneOff size={26} /><span>End</span></button>
      </div>
    </div>
  );
}
