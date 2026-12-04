import React, { useEffect, useRef, useState } from 'react';
import type { Meeting } from '../../../../packages/shared-types/src/index.ts';
import { apiRequest, ApiClientError } from '../lib/apiClient.ts';
import { MeetingWorkspace } from './MeetingWorkspace.tsx';

interface InviteRoomInfo {
  meetingId: string;
  title: string;
  agenda: string;
  language: string;
  status: string;
}

interface GuestJoinResponse {
  accessToken: string;
  guestId: string;
  displayName: string;
  meetingId: string;
  meeting: Meeting;
}

export const JoinCallView: React.FC<{ inviteToken: string }> = ({ inviteToken }) => {
  const [roomInfo, setRoomInfo] = useState<InviteRoomInfo | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<GuestJoinResponse | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    void apiRequest<InviteRoomInfo>(`/api/v1/public/join/${encodeURIComponent(inviteToken)}`)
      .then(setRoomInfo)
      .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Invalid video invite link'));
  }, [inviteToken]);

  useEffect(() => {
    let active = true;
    async function initPreview() {
      if (!navigator.mediaDevices?.getUserMedia) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        setPreviewStream(stream);
      } catch {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (!active) {
            audioOnly.getTracks().forEach((t) => t.stop());
            return;
          }
          setCamOn(false);
          setPreviewStream(audioOnly);
          setMediaNotice('Camera unavailable — joining with microphone audio.');
        } catch {
          setMicOn(false);
          setCamOn(false);
          setMediaNotice('Camera & microphone permission blocked — you can still watch and view live notes.');
        }
      }
    }
    void initPreview();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (previewVideoRef.current && previewStream) {
      previewVideoRef.current.srcObject = previewStream;
    }
  }, [previewStream]);

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!displayName.trim()) return;
    setJoining(true);
    setError(null);
    try {
      const res = await apiRequest<GuestJoinResponse>(`/api/v1/public/join/${encodeURIComponent(inviteToken)}`, {
        method: 'POST',
        body: { displayName: displayName.trim() }
      });
      setJoined(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to join call');
    } finally {
      setJoining(false);
    }
  }

  if (joined) {
    return (
      <div style={{ maxWidth: 1240, margin: '0 auto', padding: '18px 20px' }}>
        <MeetingWorkspace
          token={joined.accessToken}
          meeting={joined.meeting}
          currentUserName={joined.displayName}
          isGuestMode
          initialVideoStream={previewStream}
          initialMicEnabled={micOn}
          initialCamEnabled={camOn}
          autoStartVideoCall
          onMeetingUpdated={(m) => setJoined((prev) => (prev ? { ...prev, meeting: m } : prev))}
          onMeetingDeleted={() => {
            window.location.href = '/';
          }}
          onAskEviaAboutMeeting={() => {}}
        />
      </div>
    );
  }

  return (
    <div className="vx-auth-wrap">
      <div className="vx-auth-card" style={{ maxWidth: 540 }}>
        <div className="vx-brand" style={{ padding: 0, marginBottom: 14 }}>
          <div className="vx-brand-mark" style={{ width: 42, height: 42 }}>
            <img src="/vinxa-logo.png" alt="VINXA LIVE" className="vx-brand-logo" />
          </div>
          <div>
            <div className="vx-brand-title">VINXA LIVE · VIDEO ROOM</div>
            <div className="vx-brand-sub">{roomInfo ? roomInfo.title : 'Preparing meeting room...'}</div>
          </div>
        </div>

        {error && (
          <div role="alert" className="vx-banner-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        {mediaNotice && (
          <div className="vx-banner-info" style={{ marginBottom: 12 }}>
            {mediaNotice}
          </div>
        )}

        <div className="vx-video-tile" style={{ marginBottom: 12 }}>
          <video ref={previewVideoRef} autoPlay playsInline muted style={{ opacity: camOn && previewStream ? 1 : 0 }} />
          {(!camOn || !previewStream) && <div className="vx-video-avatar">{(displayName[0] ?? 'G').toUpperCase()}</div>}
          <div className="vx-video-overlay">
            <span className="vx-video-name">{displayName || 'Your Camera Preview'}</span>
            <span className="vx-video-name">{micOn ? 'Mic On' : 'Muted'} · {camOn ? 'Cam On' : 'Cam Off'}</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className="vx-btn"
            onClick={() => {
              const next = !micOn;
              setMicOn(next);
              previewStream?.getAudioTracks().forEach((t) => {
                t.enabled = next;
              });
            }}
          >
            {micOn ? 'Mute Mic' : 'Unmute Mic'}
          </button>
          <button
            type="button"
            className="vx-btn"
            onClick={() => {
              const next = !camOn;
              setCamOn(next);
              previewStream?.getVideoTracks().forEach((t) => {
                t.enabled = next;
              });
            }}
          >
            {camOn ? 'Stop Camera' : 'Start Camera'}
          </button>
        </div>

        <form onSubmit={handleJoin} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label htmlFor="guest-display-name" style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
            Your Name (No login required)
          </label>
          <input
            id="guest-display-name"
            className="vx-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g., Rohan"
            required
          />
          <button type="submit" className="vx-btn vx-btn-primary" disabled={joining || !roomInfo}>
            {joining ? 'Joining...' : 'Join Video Call'}
          </button>
        </form>
      </div>
    </div>
  );
};
