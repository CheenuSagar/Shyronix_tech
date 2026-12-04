import React, { useEffect, useRef, useState } from 'react';

export interface VideoTileParticipant {
  peerId: string;
  displayName: string;
  stream: MediaStream | null;
  isLocal?: boolean;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing?: boolean;
}

const VideoTile: React.FC<{
  participant: VideoTileParticipant;
  isPinned?: boolean;
  canPin?: boolean;
  onTogglePin?: () => void;
}> = ({ participant, isPinned, canPin, onTogglePin }) => {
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
    <div
      className="vx-video-tile"
      data-testid={`video-tile-${participant.isLocal ? 'local' : participant.peerId}`}
      onDoubleClick={canPin ? onTogglePin : undefined}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={Boolean(participant.isLocal)}
        style={{ opacity: hasVideo ? 1 : 0 }}
      />
      {!hasVideo && <div className="vx-video-avatar">{initials}</div>}

      {canPin && onTogglePin && (
        <div className="vx-video-tile-actions">
          <button
            type="button"
            className="vx-video-pin-btn"
            aria-label={isPinned ? `Unpin ${participant.displayName}` : `Focus ${participant.displayName}`}
            onClick={onTogglePin}
          >
            {isPinned ? 'Grid View' : 'Focus'}
          </button>
        </div>
      )}

      <div className="vx-video-overlay">
        <span className="vx-video-name">
          {participant.displayName} {participant.isLocal ? '(You)' : ''}
          {participant.screenSharing ? ' · Sharing' : ''}
        </span>
        {!participant.micEnabled && (
          <span className="vx-video-name vx-video-name-muted">Muted</span>
        )}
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
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pinnedPeerId, setPinnedPeerId] = useState<string | null>(null);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen]);

  const pinnedParticipant =
    pinnedPeerId && participants.length > 1
      ? participants.find((p) => p.peerId === pinnedPeerId) ?? null
      : null;
  const otherParticipants = pinnedParticipant
    ? participants.filter((p) => p.peerId !== pinnedParticipant.peerId)
    : participants;

  return (
    <div
      className={`vx-video-stage ${isFullscreen ? 'vx-video-stage-fullscreen' : ''}`}
      aria-label="Live Video Call Stage"
    >
      <div className="vx-video-topbar">
        <span>
          Live Call · {participants.length} {participants.length === 1 ? 'participant' : 'participants'}
        </span>
        <button
          type="button"
          className="vx-video-pin-btn"
          onClick={() => setIsFullscreen((v) => !v)}
          aria-pressed={isFullscreen}
        >
          {isFullscreen ? 'Exit Big Screen' : 'Big Screen'}
        </button>
      </div>

      {pinnedParticipant ? (
        <div className="vx-video-spotlight-layout">
          <div className="vx-video-spotlight-main">
            <VideoTile
              participant={pinnedParticipant}
              isPinned
              canPin
              onTogglePin={() => setPinnedPeerId(null)}
            />
          </div>
          {otherParticipants.length > 0 && (
            <div className="vx-video-strip">
              {otherParticipants.map((p) => (
                <VideoTile
                  key={p.peerId}
                  participant={p}
                  canPin
                  onTogglePin={() => setPinnedPeerId(p.peerId)}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="vx-video-grid">
          {participants.map((p) => (
            <VideoTile
              key={p.peerId}
              participant={p}
              canPin={participants.length > 1}
              onTogglePin={() => setPinnedPeerId(p.peerId)}
            />
          ))}
        </div>
      )}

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
        <button
          type="button"
          className={`vx-call-btn ${isFullscreen ? 'primary' : ''}`}
          aria-label="Toggle Fullscreen Video"
          onClick={() => setIsFullscreen((v) => !v)}
        >
          {isFullscreen ? 'Minimize' : 'Full Screen'}
        </button>
        <button type="button" className="vx-call-btn end" onClick={onEndCall}>
          {isGuest ? 'Leave Call' : 'End Video Call'}
        </button>
      </div>
    </div>
  );
};
