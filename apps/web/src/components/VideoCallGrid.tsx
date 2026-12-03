import React, { useEffect, useRef } from 'react';

export interface VideoTileParticipant {
  peerId: string;
  displayName: string;
  stream: MediaStream | null;
  isLocal?: boolean;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing?: boolean;
}

const VideoTile: React.FC<{ participant: VideoTileParticipant }> = ({ participant }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== participant.stream) {
      el.srcObject = participant.stream;
      if (participant.stream) {
        void el.play().catch(() => {});
      }
    }
  }, [participant.stream]);

  const hasLiveVideoTrack = Boolean(
    participant.stream && participant.stream.getVideoTracks().some((t) => t.enabled && t.readyState !== 'ended')
  );
  const hasVideo = hasLiveVideoTrack && participant.camEnabled;
  const initials = participant.displayName
    .split(/\s+/)
    .map((p) => p[0] ?? '')
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'P';

  return (
    <div className="vx-video-tile" data-testid={`video-tile-${participant.isLocal ? 'local' : participant.peerId}`}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={Boolean(participant.isLocal)}
        style={{ opacity: hasVideo ? 1 : 0 }}
      />
      {!hasVideo && <div className="vx-video-avatar">{initials}</div>}
      <div className="vx-video-overlay">
        <span className="vx-video-name">
          {participant.displayName} {participant.isLocal ? '(You)' : ''}
          {participant.screenSharing ? ' · Sharing Screen' : ''}
        </span>
        <span className="vx-video-name">
          {participant.micEnabled ? 'Mic On' : 'Muted'} · {participant.camEnabled ? 'Cam On' : 'Cam Off'}
        </span>
      </div>
    </div>
  );
};

interface VideoCallGridProps {
  participants: VideoTileParticipant[];
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleScreen: () => void;
  onCopyInvite: () => void;
  onEndCall: () => void;
  isGuest?: boolean;
}

export const VideoCallGrid: React.FC<VideoCallGridProps> = ({
  participants,
  micEnabled,
  camEnabled,
  screenSharing,
  onToggleMic,
  onToggleCam,
  onToggleScreen,
  onCopyInvite,
  onEndCall,
  isGuest
}) => {
  return (
    <div className="vx-video-stage" aria-label="Live Video Call Stage">
      <div className="vx-video-grid">
        {participants.map((p) => (
          <VideoTile key={p.peerId} participant={p} />
        ))}
      </div>
      <div className="vx-call-bar">
        <button type="button" className={`vx-call-btn ${micEnabled ? '' : 'off'}`} onClick={onToggleMic}>
          {micEnabled ? 'Mute Mic' : 'Unmute Mic'}
        </button>
        <button type="button" className={`vx-call-btn ${camEnabled ? '' : 'off'}`} onClick={onToggleCam}>
          {camEnabled ? 'Stop Camera' : 'Start Camera'}
        </button>
        <button type="button" className="vx-call-btn" onClick={onToggleScreen}>
          {screenSharing ? 'Stop Screen Share' : 'Share Screen'}
        </button>
        {!isGuest && (
          <button type="button" className="vx-call-btn" onClick={onCopyInvite}>
            Copy Video Invite Link
          </button>
        )}
        <button type="button" className="vx-call-btn end" onClick={onEndCall}>
          {isGuest ? 'Leave Call' : 'End Video Call'}
        </button>
      </div>
    </div>
  );
};
