import React, { useEffect, useRef, useState } from 'react';
import type {
  ActionItem,
  Decision,
  LanguageTag,
  Meeting,
  MeetingSummary,
  RecordingMetadata,
  TranscriptSegment
} from '../../../../packages/shared-types/src/index.ts';
import { formatDurationMs, formatLanguageLabel, getSpeakerColor } from '../../../../packages/ui/src/index.ts';
import {
  apiRequest,
  ApiClientError,
  buildWsUrl,
  enqueueOfflineSegment,
  getApiBaseUrl,
  getPublicAppOrigin,
  loadOfflineQueue,
  saveOfflineQueue,
  triggerFileDownload
} from '../lib/apiClient.ts';
import {
  buildLocalMeetingPdfExport,
  buildShareableSummaryText,
  checkNativeSpeechAvailable,
  generateOfflineFallbackIntelligence,
  isNativeMobileRuntime,
  isNativeScreenShareAvailable,
  shareNotesNatively,
  startNativeScreenShare,
  startNativeSpeechCapture,
  stopNativeScreenShare,
  stopNativeSpeechCapture
} from '../lib/nativeBridge.ts';
import { VideoCallGrid, type VideoTileParticipant } from './VideoCallGrid.tsx';

interface MeetingWorkspaceProps {
  token: string;
  meeting: Meeting;
  currentUserName?: string;
  isGuestMode?: boolean;
  initialVideoStream?: MediaStream | null;
  initialMicEnabled?: boolean;
  initialCamEnabled?: boolean;
  autoStartVideoCall?: boolean;
  onMeetingUpdated: (meeting: Meeting) => void;
  onMeetingDeleted: (meetingId: string) => void;
  onAskEviaAboutMeeting: (meetingId: string, question: string) => void;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface PeerMeta {
  peerId: string;
  displayName: string;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing?: boolean;
}

export const MeetingWorkspace: React.FC<MeetingWorkspaceProps> = ({
  token,
  meeting,
  currentUserName = 'Speaker 1',
  isGuestMode = false,
  initialVideoStream = null,
  initialMicEnabled = true,
  initialCamEnabled = true,
  autoStartVideoCall = false,
  onMeetingUpdated,
  onMeetingDeleted,
  onAskEviaAboutMeeting
}) => {
  const [tab, setTab] = useState<'transcript' | 'summary' | 'decisions' | 'actions' | 'chapters'>('transcript');
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [summary, setSummary] = useState<MeetingSummary | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [recordings, setRecordings] = useState<RecordingMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [wsState, setWsState] = useState<'connecting' | 'connected' | 'disconnected'>('disconnected');

  // Consent, Audio & Video Call state
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentChecked, setConsentChecked] = useState(true);
  const [captureMode, setCaptureMode] = useState<'mic' | 'mic_and_tab' | 'video_call'>('mic');
  const [micPermission, setMicPermission] = useState<'unknown' | 'granted' | 'denied'>('unknown');
  const [isRecording, setIsRecording] = useState(meeting.status === 'recording');
  const [inVideoCall, setInVideoCall] = useState(autoStartVideoCall);
  const [localCallStream, setLocalCallStream] = useState<MediaStream | null>(initialVideoStream);
  const [micEnabled, setMicEnabled] = useState(initialMicEnabled);
  const [camEnabled, setCamEnabled] = useState(initialCamEnabled);
  const [screenSharing, setScreenSharing] = useState(false);
  const [remotePeers, setRemotePeers] = useState<VideoTileParticipant[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const [liveInterim, setLiveInterim] = useState('');

  // Transcript, editing & sharing state
  const [speakerInput, setSpeakerInput] = useState(currentUserName);
  const [captionInput, setCaptionInput] = useState('');
  const [captionLang, setCaptionLang] = useState<LanguageTag>(meeting.language);
  const [showRedacted, setShowRedacted] = useState(meeting.isRedacted);
  const [exportedOutput, setExportedOutput] = useState<{
    format: string;
    filename: string;
    content: string;
    contentType?: string;
    contentBase64?: string;
  } | null>(null);
  const [quickQuestion, setQuickQuestion] = useState('');
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editSpeaker, setEditSpeaker] = useState('');
  const [editText, setEditText] = useState('');
  const [shareUrl, setShareUrl] = useState<string | null>(() =>
    meeting.shareToken && getPublicAppOrigin() ? `${getPublicAppOrigin()}/?share=${meeting.shareToken}` : null
  );
  const [inviteUrl, setInviteUrl] = useState<string | null>(() =>
    meeting.inviteToken && getPublicAppOrigin() ? `${getPublicAppOrigin()}/?join=${meeting.inviteToken}` : null
  );

  const wsRef = useRef<WebSocket | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>([
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ]);
  const selfPeerIdRef = useRef<string>('local');
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const localCallStreamRef = useRef<MediaStream | null>(initialVideoStream);
  const micEnabledRef = useRef<boolean>(initialMicEnabled);
  const camEnabledRef = useRef<boolean>(initialCamEnabled);
  const screenSharingRef = useRef<boolean>(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const tabStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const nativeScreenStopRef = useRef<(() => Promise<void>) | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);
  const nativeSpeechCleanupRef = useRef<(() => Promise<void>) | null>(null);
  const recordingStartedAtRef = useRef<number>(Date.now());
  const speakerInputRef = useRef<string>(currentUserName);
  const captionLangRef = useRef<LanguageTag>(meeting.language);
  const isRecordingRef = useRef(false);
  const inVideoCallRef = useRef(autoStartVideoCall);
  const lastSeqRef = useRef<number>(0);
  const meetingRef = useRef<Meeting>(meeting);
  const segmentRefs = useRef<Record<string, HTMLDivElement | null>>({});

  meetingRef.current = meeting;
  isRecordingRef.current = isRecording;
  inVideoCallRef.current = inVideoCall;
  localCallStreamRef.current = localCallStream;
  micEnabledRef.current = micEnabled;
  camEnabledRef.current = camEnabled;
  screenSharingRef.current = screenSharing;
  speakerInputRef.current = speakerInput;
  captionLangRef.current = captionLang;

  async function refreshAll() {
    setLoading(true);
    setError(null);
    try {
      const [segs, sum, decs, acts, recs] = await Promise.all([
        apiRequest<TranscriptSegment[]>(`/api/v1/meetings/${meeting.id}/transcripts`, { token }),
        apiRequest<MeetingSummary | null>(`/api/v1/meetings/${meeting.id}/summary`, { token }),
        apiRequest<Decision[]>(`/api/v1/decisions?meetingId=${encodeURIComponent(meeting.id)}`, { token }),
        apiRequest<ActionItem[]>(`/api/v1/action-items?meetingId=${encodeURIComponent(meeting.id)}`, { token }),
        apiRequest<RecordingMetadata[]>(`/api/v1/meetings/${meeting.id}/recordings`, { token })
      ]);
      setSegments(segs);
      lastSeqRef.current = segs.reduce((max, s) => Math.max(max, s.sequence), 0);
      setSummary(sum);
      setDecisions(decs);
      setActions(acts);
      setRecordings(recs);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load meeting workspace');
    } finally {
      setLoading(false);
    }
  }

  function closeAllPeerConnections() {
    for (const pc of peerConnectionsRef.current.values()) {
      pc.close();
    }
    peerConnectionsRef.current.clear();
    pendingIceRef.current.clear();
    setRemotePeers([]);
  }

  async function flushPendingIce(peerId: string, pc: RTCPeerConnection) {
    const queued = pendingIceRef.current.get(peerId);
    if (!queued || queued.length === 0) return;
    pendingIceRef.current.delete(peerId);
    for (const cand of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    }
  }

  function createOrGetPeerConnection(peer: PeerMeta): RTCPeerConnection | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    const existing = peerConnectionsRef.current.get(peer.peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: iceServersRef.current
    });

    const localStream = localCallStreamRef.current;
    if (localStream) {
      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'rtc.ice_candidate',
            targetPeerId: peer.peerId,
            candidate: ev.candidate
          })
        );
      }
    };

    pc.ontrack = (ev) => {
      const incoming = ev.streams?.[0] ?? new MediaStream([ev.track]);
      // Clone track list into a fresh MediaStream so React detects stream update reliably
      const remoteStream = new MediaStream(incoming.getTracks());
      const hasVideoTrack = remoteStream.getVideoTracks().length > 0 || ev.track.kind === 'video';
      setRemotePeers((prev) =>
        prev.some((p) => p.peerId === peer.peerId)
          ? prev.map((p) =>
              p.peerId === peer.peerId
                ? { ...p, stream: remoteStream, camEnabled: hasVideoTrack ? true : p.camEnabled }
                : p
            )
          : [
              ...prev,
              {
                peerId: peer.peerId,
                displayName: peer.displayName,
                stream: remoteStream,
                micEnabled: peer.micEnabled,
                camEnabled: hasVideoTrack ? true : peer.camEnabled,
                screenSharing: peer.screenSharing
              }
            ]
      );
    };

    peerConnectionsRef.current.set(peer.peerId, pc);
    setRemotePeers((prev) =>
      prev.some((p) => p.peerId === peer.peerId)
        ? prev
        : [
            ...prev,
            {
              peerId: peer.peerId,
              displayName: peer.displayName,
              stream: null,
              micEnabled: peer.micEnabled,
              camEnabled: peer.camEnabled,
              screenSharing: peer.screenSharing
            }
          ]
    );
    return pc;
  }

  async function sendOfferToPeer(peerId: string, pc: RTCPeerConnection) {
    if (pc.signalingState !== 'stable') return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    wsRef.current?.send(JSON.stringify({ type: 'rtc.offer', targetPeerId: peerId, sdp: offer }));
  }

  async function negotiateWithPeer(peer: PeerMeta) {
    const pc = createOrGetPeerConnection(peer);
    if (!pc) return;
    // Deterministic initiator avoids initial SDP offer glare
    if (selfPeerIdRef.current < peer.peerId) {
      await sendOfferToPeer(peer.peerId, pc);
    }
  }

  // Attach local tracks & renegotiate with ALL peers whenever localCallStream starts/updates
  useEffect(() => {
    if (!localCallStream) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'rtc.media_state',
          micEnabled: micEnabledRef.current,
          camEnabled: localCallStream.getVideoTracks().length > 0 && camEnabledRef.current,
          screenSharing: screenSharingRef.current
        })
      );
    }
    for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
      const senders = pc.getSenders();
      let tracksChanged = false;
      for (const track of localCallStream.getTracks()) {
        const match = senders.find((s) => s.track?.kind === track.kind);
        if (match) {
          if (match.track !== track) {
            void match.replaceTrack(track);
          }
        } else {
          pc.addTrack(track, localCallStream);
          tracksChanged = true;
        }
      }
      if (tracksChanged && pc.signalingState === 'stable') {
        void sendOfferToPeer(peerId, pc);
      }
    }
  }, [localCallStream]);

  useEffect(() => {
    setIsRecording(meeting.status === 'recording');
    setShowRedacted(meeting.isRedacted);
    setShareUrl(
      meeting.shareToken && getPublicAppOrigin() ? `${getPublicAppOrigin()}/?share=${meeting.shareToken}` : null
    );
    setInviteUrl(
      meeting.inviteToken && getPublicAppOrigin() ? `${getPublicAppOrigin()}/?join=${meeting.inviteToken}` : null
    );
    void refreshAll();
  }, [meeting.id]);

  // Fetch ICE/TURN config and run live WebSocket + HTTP SSE fallback
  useEffect(() => {
    void apiRequest<{ iceServers: RTCIceServer[] }>('/api/v1/rtc/ice-servers', { token })
      .then((res) => {
        if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
          iceServersRef.current = res.iceServers;
        }
      })
      .catch(() => {});
  }, [token]);

  useEffect(() => {
    let closedByEffect = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let sseAbortController: AbortController | null = null;

    function stopSseFallback() {
      if (sseAbortController) {
        sseAbortController.abort();
        sseAbortController = null;
      }
    }

    async function handleRealtimePayload(payload: any, ws?: WebSocket) {
      if (payload.type === 'connection.ready') {
        if (payload.selfPeerId) selfPeerIdRef.current = payload.selfPeerId;
        if (Array.isArray(payload.segments) && payload.segments.length > 0) {
          setSegments((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            const merged = [...prev, ...payload.segments.filter((s: TranscriptSegment) => !existingIds.has(s.id))];
            lastSeqRef.current = merged.reduce((max, s) => Math.max(max, s.sequence), 0);
            return merged;
          });
        }
        if (Array.isArray(payload.peers)) {
          for (const peer of payload.peers as PeerMeta[]) {
            await negotiateWithPeer(peer);
          }
        }
        if (ws && ws.readyState === WebSocket.OPEN && localCallStreamRef.current) {
          ws.send(
            JSON.stringify({
              type: 'rtc.media_state',
              micEnabled: micEnabledRef.current,
              camEnabled: localCallStreamRef.current.getVideoTracks().length > 0 && camEnabledRef.current,
              screenSharing: screenSharingRef.current
            })
          );
        }
      } else if (payload.type === 'transcript.replay' && Array.isArray(payload.segments)) {
        setSegments((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const merged = [...prev, ...payload.segments.filter((s: TranscriptSegment) => !existingIds.has(s.id))];
          lastSeqRef.current = merged.reduce((max, s) => Math.max(max, s.sequence), 0);
          return merged;
        });
      } else if (payload.type === 'room.peer_joined' && payload.peer) {
        await negotiateWithPeer(payload.peer as PeerMeta);
        if (ws && ws.readyState === WebSocket.OPEN && localCallStreamRef.current) {
          ws.send(
            JSON.stringify({
              type: 'rtc.media_state',
              micEnabled: micEnabledRef.current,
              camEnabled: localCallStreamRef.current.getVideoTracks().length > 0 && camEnabledRef.current,
              screenSharing: screenSharingRef.current
            })
          );
        }
      } else if (payload.type === 'room.peer_left' && payload.peerId) {
        const pc = peerConnectionsRef.current.get(payload.peerId);
        pc?.close();
        peerConnectionsRef.current.delete(payload.peerId);
        pendingIceRef.current.delete(payload.peerId);
        setRemotePeers((prev) => prev.filter((p) => p.peerId !== payload.peerId));
      } else if (payload.type === 'rtc.offer' && payload.fromPeerId && payload.sdp) {
        const pc = createOrGetPeerConnection({
          peerId: payload.fromPeerId,
          displayName: payload.fromDisplayName ?? 'Participant',
          micEnabled: true,
          camEnabled: true
        });
        if (pc && ws && ws.readyState === WebSocket.OPEN) {
          if (pc.signalingState !== 'stable') {
            await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          }
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(payload.fromPeerId, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          ws.send(JSON.stringify({ type: 'rtc.answer', targetPeerId: payload.fromPeerId, sdp: answer }));
        }
      } else if (payload.type === 'rtc.answer' && payload.fromPeerId && payload.sdp) {
        const pc = peerConnectionsRef.current.get(payload.fromPeerId);
        if (pc && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(payload.fromPeerId, pc);
        }
      } else if (payload.type === 'rtc.ice_candidate' && payload.fromPeerId && payload.candidate) {
        const pc = peerConnectionsRef.current.get(payload.fromPeerId);
        if (pc) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
          } else {
            const q = pendingIceRef.current.get(payload.fromPeerId) ?? [];
            q.push(payload.candidate);
            pendingIceRef.current.set(payload.fromPeerId, q);
          }
        }
      } else if (payload.type === 'rtc.media_state' && payload.peerId) {
        setRemotePeers((prev) =>
          prev.map((p) =>
            p.peerId === payload.peerId
              ? {
                  ...p,
                  micEnabled: payload.micEnabled ?? p.micEnabled,
                  camEnabled: payload.camEnabled ?? p.camEnabled,
                  screenSharing: payload.screenSharing ?? p.screenSharing
                }
              : p
          )
        );
      } else if (payload.type === 'transcript.partial' && payload.text) {
        setLiveInterim(`${payload.speakerLabel ?? 'Speaker 1'}: ${payload.text}`);
      } else if (payload.type === 'transcript.segment' && payload.segment) {
        const seg = payload.segment as TranscriptSegment;
        lastSeqRef.current = Math.max(lastSeqRef.current, seg.sequence);
        setLiveInterim('');
        setSegments((prev) => (prev.some((p) => p.id === seg.id) ? prev : [...prev, seg]));
      } else if (payload.type === 'meeting.status' && payload.status) {
        onMeetingUpdated({ ...meetingRef.current, status: payload.status });
      }
    }

    async function startSseFallback() {
      if (closedByEffect || sseAbortController) return;
      const controller = new AbortController();
      sseAbortController = controller;
      try {
        const base = getApiBaseUrl();
        const res = await fetch(
          `${base}/api/v1/meetings/${encodeURIComponent(meeting.id)}/events?lastSequence=${lastSeqRef.current}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal
          }
        );
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!closedByEffect && !controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const line = frame
              .split('\n')
              .find((l) => l.startsWith('data:'));
            if (!line) continue;
            try {
              const payload = JSON.parse(line.slice(5).trim());
              await handleRealtimePayload(payload);
            } catch {
              // ignore malformed SSE event
            }
          }
        }
      } catch {
        // ignore aborted or transient SSE failure
      }
    }

    function connect() {
      if (closedByEffect) return;
      setWsState('connecting');
      const ws = new WebSocket(buildWsUrl(meeting.id, token, lastSeqRef.current));
      wsRef.current = ws;

      ws.onopen = () => {
        stopSseFallback();
        setWsState('connected');
        const queue = loadOfflineQueue();
        const mine = queue.filter((q) => q.meetingId === meeting.id);
        if (mine.length > 0) {
          for (const item of mine) {
            ws.send(JSON.stringify({ type: 'transcript.final', speakerLabel: item.speakerLabel, text: item.text }));
          }
          saveOfflineQueue(queue.filter((q) => q.meetingId !== meeting.id));
        }
      };

      ws.onmessage = async (ev) => {
        try {
          const payload = JSON.parse(ev.data as string);
          await handleRealtimePayload(payload, ws);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setWsState('disconnected');
        if (!closedByEffect) {
          void startSseFallback();
          reconnectTimer = setTimeout(connect, 2000);
        }
      };
    }

    connect();
    return () => {
      closedByEffect = true;
      stopSseFallback();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      closeAllPeerConnections();
      wsRef.current?.close();
    };
  }, [meeting.id, token]);

  useEffect(() => {
    if (autoStartVideoCall) {
      startBrowserSpeechRecognition();
    }
    return () => {
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      void nativeSpeechCleanupRef.current?.();
      nativeSpeechCleanupRef.current = null;
    };
  }, []);

  async function flushOfflineSegmentsHttp(): Promise<void> {
    const queue = loadOfflineQueue();
    const mine = queue.filter((q) => q.meetingId === meetingRef.current.id);
    if (mine.length === 0) return;

    const remaining = queue.filter((q) => q.meetingId !== meetingRef.current.id);
    const failed: typeof mine = [];
    for (const item of mine) {
      try {
        const saved = await apiRequest<TranscriptSegment>(`/api/v1/meetings/${meetingRef.current.id}/transcripts`, {
          method: 'POST',
          token,
          body: {
            speakerLabel: item.speakerLabel,
            text: item.text,
            language: captionLangRef.current,
            source: 'offline_sync'
          }
        });
        lastSeqRef.current = Math.max(lastSeqRef.current, saved.sequence);
        setSegments((prev) => (prev.some((s) => s.id === saved.id) ? prev : [...prev.filter((s) => s.id !== item.id), saved]));
      } catch {
        failed.push(item);
      }
    }
    saveOfflineQueue([...remaining, ...failed]);
  }

  function commitLiveSpokenText(rawText: string) {
    const text = rawText.trim();
    if (!text) return;
    const speaker = speakerInputRef.current.trim() || 'Speaker 1';
    const lang = captionLangRef.current;

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'transcript.final', speakerLabel: speaker, text, language: lang })
      );
      return;
    }

    const elapsedMs = Math.max(0, Date.now() - recordingStartedAtRef.current);
    const localId = `offline_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextSeq = lastSeqRef.current + 1;
    lastSeqRef.current = nextSeq;
    const optimisticSeg: TranscriptSegment = {
      id: localId,
      orgId: meetingRef.current.orgId,
      meetingId: meetingRef.current.id,
      sequence: nextSeq,
      speakerLabel: speaker,
      speakerConfidence: 0.9,
      startMs: elapsedMs,
      endMs: elapsedMs + 2000,
      text,
      redactedText: text,
      language: lang === 'auto' ? 'hi-en' : lang,
      hasPii: false,
      piiTypes: [],
      isPartial: false,
      isHighlighted: false,
      highlightNote: null,
      source: 'live_ws',
      createdAt: new Date().toISOString()
    };
    setSegments((prev) => [...prev, optimisticSeg]);

    void apiRequest<TranscriptSegment>(`/api/v1/meetings/${meetingRef.current.id}/transcripts`, {
      method: 'POST',
      token,
      body: {
        speakerLabel: speaker,
        text,
        startMs: elapsedMs,
        endMs: elapsedMs + 2000,
        language: lang,
        source: 'live_ws'
      }
    })
      .then((saved) => {
        lastSeqRef.current = Math.max(lastSeqRef.current, saved.sequence);
        setSegments((prev) => prev.map((s) => (s.id === localId ? saved : s)));
      })
      .catch(() => {
        enqueueOfflineSegment({
          id: localId,
          meetingId: meetingRef.current.id,
          speakerLabel: speaker,
          text,
          createdAt: optimisticSeg.createdAt
        });
      });
  }

  function startBrowserSpeechRecognition() {
    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) return;

    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = captionLangRef.current === 'hi-IN' ? 'hi-IN' : 'en-IN';
      rec.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const transcript = ev.results[i][0]?.transcript?.trim() ?? '';
          if (!transcript) continue;
          if (ev.results[i].isFinal) {
            setLiveInterim('');
            commitLiveSpokenText(transcript);
          } else {
            interim += `${transcript} `;
          }
        }
        if (interim) {
          const speaker = speakerInputRef.current.trim() || 'Speaker 1';
          setLiveInterim(`${speaker}: ${interim.trim()}`);
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({
                type: 'transcript.partial',
                speakerLabel: speaker,
                text: interim.trim(),
                language: captionLangRef.current
              })
            );
          }
        }
      };
      rec.onerror = () => {};
      rec.onend = () => {
        if (isRecordingRef.current || inVideoCallRef.current) {
          setTimeout(() => {
            if (isRecordingRef.current || inVideoCallRef.current) {
              try {
                rec.start();
              } catch {
                // ignore
              }
            }
          }, 150);
        }
      };
      rec.start();
      speechRecRef.current = rec;
    } catch {
      // Browser STT unavailable; manual/WAV upload remains active
    }
  }

  async function confirmConsentAndStart(): Promise<void> {
    if (!consentChecked) return;
    setConsentOpen(false);
    setError(null);
    setStatusNotice(null);
    setBusyAction('start-rec');
    recordingStartedAtRef.current = Date.now();

    try {
      let combinedStream: MediaStream | null = null;
      const wantVideo = captureMode === 'video_call';
      const useNativeSpeech = captureMode === 'mic' && (await checkNativeSpeechAvailable());

      if (useNativeSpeech) {
        try {
          nativeSpeechCleanupRef.current = await startNativeSpeechCapture(captionLangRef.current, {
            onPartial: (partialText) => {
              const speaker = speakerInputRef.current.trim() || 'Speaker 1';
              setLiveInterim(`${speaker}: ${partialText}`);
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(
                  JSON.stringify({
                    type: 'transcript.partial',
                    speakerLabel: speaker,
                    text: partialText,
                    language: captionLangRef.current
                  })
                );
              }
            },
            onFinal: (finalText) => {
              setLiveInterim('');
              commitLiveSpokenText(finalText);
            },
            onRms: (level) => setAudioLevel(level)
          });
          setMicPermission('granted');
          setMicEnabled(true);
        } catch (nativeErr) {
          setMicPermission('denied');
          setError(
            `Microphone access denied (${nativeErr instanceof Error ? nativeErr.message : 'permission blocked'}).`
          );
          setBusyAction(null);
          return;
        }
      } else if (navigator.mediaDevices?.getUserMedia) {
        try {
          let userStream: MediaStream;
          if (wantVideo) {
            try {
              userStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
              setCamEnabled(true);
            } catch {
              userStream = await navigator.mediaDevices.getUserMedia({ audio: true });
              setCamEnabled(false);
              setStatusNotice('Camera unavailable — started call with microphone audio.');
            }
          } else {
            userStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          }

          mediaStreamRef.current = userStream;
          setMicPermission('granted');
          setMicEnabled(true);
          combinedStream = userStream;

          if (wantVideo) {
            inVideoCallRef.current = true;
            setLocalCallStream(userStream);
            setInVideoCall(true);
            wsRef.current?.send(
              JSON.stringify({ type: 'rtc.media_state', micEnabled: true, camEnabled: userStream.getVideoTracks().length > 0 })
            );
          }

          if (captureMode === 'mic_and_tab' && navigator.mediaDevices.getDisplayMedia) {
            try {
              const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
              tabStreamRef.current = displayStream;
              const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
              if (Ctx) {
                const mixCtx = new Ctx();
                audioCtxRef.current = mixCtx;
                const dest = mixCtx.createMediaStreamDestination();
                mixCtx.createMediaStreamSource(userStream).connect(dest);
                if (displayStream.getAudioTracks().length > 0) {
                  mixCtx.createMediaStreamSource(displayStream).connect(dest);
                }
                combinedStream = dest.stream;
              }
            } catch {
              setStatusNotice('Tab share cancelled — continuing with microphone audio only.');
            }
          }

          const MeterCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          if (MeterCtx && combinedStream && combinedStream.getAudioTracks().length > 0) {
            const ctx = audioCtxRef.current ?? new MeterCtx();
            audioCtxRef.current = ctx;
            const src = ctx.createMediaStreamSource(combinedStream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            const data = new Uint8Array(analyser.frequencyBinCount);
            const tick = () => {
              if (!audioCtxRef.current) return;
              analyser.getByteTimeDomainData(data);
              let sum = 0;
              for (let i = 0; i < data.length; i += 1) {
                const v = (data[i] - 128) / 128;
                sum += v * v;
              }
              setAudioLevel(Math.min(100, Math.round(Math.sqrt(sum / data.length) * 300)));
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }

          if (typeof MediaRecorder !== 'undefined' && combinedStream) {
            recordedChunksRef.current = [];
            const audioOnlyOrStream =
              wantVideo && combinedStream.getAudioTracks().length > 0
                ? new MediaStream(combinedStream.getAudioTracks())
                : combinedStream;
            const mr = new MediaRecorder(audioOnlyOrStream);
            mediaRecorderRef.current = mr;
            mr.ondataavailable = (ev) => {
              if (ev.data.size > 0) {
                recordedChunksRef.current.push(ev.data);
                if (wsRef.current?.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({ type: 'audio.chunk', chunkBytes: ev.data.size, rmsLevel: audioLevel }));
                }
              }
            };
            mr.start(1000);
          }
        } catch (permErr) {
          setMicPermission('denied');
          setError(
            `Microphone access denied (${permErr instanceof Error ? permErr.message : 'permission blocked'}). You can still upload a WAV recording or stream live transcript notes.`
          );
          setBusyAction(null);
          return;
        }
      }

      try {
        const res = await apiRequest<{ meeting: Meeting; recording: RecordingMetadata }>(
          `/api/v1/meetings/${meeting.id}/recordings/start`,
          { method: 'POST', token, body: { mimeType: 'audio/wav', sampleRateHz: 16000 } }
        );
        setRecordings((prev) => [res.recording, ...prev]);
        onMeetingUpdated(res.meeting);
      } catch {
        setStatusNotice('Offline recording started — transcript will sync automatically when network returns.');
      }

      isRecordingRef.current = true;
      setIsRecording(true);
      const hasBrowserSpeech = Boolean(
        (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ||
          (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
      );
      if (useNativeSpeech) {
        setStatusNotice('Live phone transcription active (continues even if screen locks).');
      } else if (hasBrowserSpeech) {
        startBrowserSpeechRecognition();
      } else if (wantVideo && (await checkNativeSpeechAvailable())) {
        try {
          nativeSpeechCleanupRef.current = await startNativeSpeechCapture(captionLangRef.current, {
            onPartial: (partialText) => {
              const speaker = speakerInputRef.current.trim() || 'Speaker 1';
              setLiveInterim(`${speaker}: ${partialText}`);
              if (wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(
                  JSON.stringify({
                    type: 'transcript.partial',
                    speakerLabel: speaker,
                    text: partialText,
                    language: captionLangRef.current
                  })
                );
              }
            },
            onFinal: (finalText) => {
              setLiveInterim('');
              commitLiveSpokenText(finalText);
            },
            onRms: () => {}
          });
        } catch {
          // Concurrent mic speech unavailable on this device during WebRTC; live note box stays active
        }
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not start capture');
    } finally {
      setBusyAction(null);
    }
  }

  async function stopRecording(): Promise<void> {
    setBusyAction('stop-rec');
    setError(null);
    setLiveInterim('');
    isRecordingRef.current = false;
    inVideoCallRef.current = false;
    try {
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
      await nativeSpeechCleanupRef.current?.();
      nativeSpeechCleanupRef.current = null;
      await stopNativeSpeechCapture();

      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const mr = mediaRecorderRef.current!;
          mr.onstop = () => resolve();
          mr.stop();
        });
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
      localCallStream?.getTracks().forEach((t) => t.stop());
      setLocalCallStream(null);
      tabStreamRef.current?.getTracks().forEach((t) => t.stop());
      tabStreamRef.current = null;
      await nativeScreenStopRef.current?.().catch(() => {});
      nativeScreenStopRef.current = null;
      await stopNativeScreenShare();
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setInVideoCall(false);
      setScreenSharing(false);
      closeAllPeerConnections();

      if (audioCtxRef.current) {
        await audioCtxRef.current.close();
        audioCtxRef.current = null;
      }
      setAudioLevel(0);

      if (recordedChunksRef.current.length > 0) {
        const blob = new Blob(recordedChunksRef.current, { type: recordedChunksRef.current[0].type || 'audio/webm' });
        recordedChunksRef.current = [];
        if (blob.size >= 64) {
          const buf = await blob.arrayBuffer();
          await apiRequest(`/api/v1/meetings/${meeting.id}/recordings/upload`, {
            method: 'POST',
            token,
            rawBody: buf,
            headers: { 'Content-Type': blob.type || 'audio/webm' }
          }).catch(() => {});
        }
      }

      if (isGuestMode) {
        setStatusNotice('Left video call.');
        setBusyAction(null);
        return;
      }

      await flushOfflineSegmentsHttp();

      try {
        const res = await apiRequest<{
          meeting: Meeting;
          recording: RecordingMetadata | null;
          summary: MeetingSummary | null;
          decisions: Decision[];
          actionItems: ActionItem[];
        }>(`/api/v1/meetings/${meeting.id}/recordings/stop`, { method: 'POST', token, body: {} });

        setIsRecording(false);
        onMeetingUpdated(res.meeting);
        if (res.summary) setSummary(res.summary);
        if (res.decisions) setDecisions(res.decisions);
        if (res.actionItems) setActions(res.actionItems);
        if (res.summary) {
          setStatusNotice('Meeting ended — transcript stored, summary ready, and PDF ready to download.');
          setTab('summary');
        }
        await refreshAll();
      } catch {
        const localIntel = generateOfflineFallbackIntelligence(meetingRef.current, segments);
        setIsRecording(false);
        setSummary(localIntel.summary);
        setDecisions(localIntel.decisions);
        setActions(localIntel.actionItems);
        setTab('summary');
        setStatusNotice('Offline mode — summary & action items generated locally on your phone.');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not stop call');
    } finally {
      setBusyAction(null);
    }
  }

  function toggleMic() {
    const next = !micEnabled;
    setMicEnabled(next);
    localCallStream?.getAudioTracks().forEach((t) => {
      t.enabled = next;
    });
    wsRef.current?.send(JSON.stringify({ type: 'rtc.media_state', micEnabled: next }));
  }

  function toggleCam() {
    const next = !camEnabled;
    setCamEnabled(next);
    localCallStream?.getVideoTracks().forEach((t) => {
      t.enabled = next;
    });
    wsRef.current?.send(JSON.stringify({ type: 'rtc.media_state', camEnabled: next }));
  }

  async function stopActiveScreenShare() {
    await nativeScreenStopRef.current?.().catch(() => {});
    nativeScreenStopRef.current = null;
    await stopNativeScreenShare();
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    setScreenSharing(false);
    const camTrack = localCallStreamRef.current?.getVideoTracks()[0] ?? null;
    for (const pc of peerConnectionsRef.current.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        void sender.replaceTrack(camTrack).catch(() => {});
      }
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'rtc.media_state',
          screenSharing: false,
          camEnabled: Boolean(camTrack && camEnabledRef.current)
        })
      );
    }
  }

  async function attachScreenShareStream(screenStream: MediaStream) {
    screenStreamRef.current = screenStream;
    const screenTrack = screenStream.getVideoTracks()[0];
    if (!screenTrack) {
      throw new Error('No video track captured for screen sharing.');
    }
    setScreenSharing(true);
    for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else {
        pc.addTrack(screenTrack, screenStream);
        await sendOfferToPeer(peerId, pc);
      }
    }
    screenTrack.onended = () => {
      void stopActiveScreenShare();
    };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'rtc.media_state',
          screenSharing: true,
          camEnabled: true
        })
      );
    }
  }

  async function toggleScreenShare() {
    if (screenSharingRef.current) {
      await stopActiveScreenShare();
      return;
    }

    if (navigator.mediaDevices?.getDisplayMedia) {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        await attachScreenShareStream(screenStream);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          return;
        }
        // Fall through to native Android MediaProjection if WebView rejected getDisplayMedia
      }
    }

    if (isNativeScreenShareAvailable()) {
      try {
        const nativeCapture = await startNativeScreenShare(() => {
          void stopActiveScreenShare();
        });
        nativeScreenStopRef.current = nativeCapture.stop;
        await attachScreenShareStream(nativeCapture.stream);
        setStatusNotice('Mobile screen sharing is live.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Screen share permission was cancelled.');
      }
      return;
    }

    setError('Screen sharing is not supported in this mobile browser. Open VINXA LIVE APK or a desktop browser to share your screen.');
  }

  async function handleInviteLink() {
    setBusyAction('invite');
    try {
      const res = await apiRequest<{ inviteToken: string }>(`/api/v1/meetings/${meeting.id}/invite`, { method: 'POST', token });
      const url = `${getPublicAppOrigin()}/?join=${res.inviteToken}`;
      setInviteUrl(url);
      onMeetingUpdated({ ...meeting, inviteToken: res.inviteToken });
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(url).catch(() => {});
      }
      setStatusNotice('Video call invite link ready — share with participants to join face-to-face.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to generate video invite link');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSendCaption(e: React.FormEvent) {
    e.preventDefault();
    if (!captionInput.trim()) return;
    const text = captionInput.trim();
    setCaptionInput('');

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'transcript.final', speakerLabel: speakerInput, text, language: captionLang })
      );
    } else {
      try {
        const seg = await apiRequest<TranscriptSegment>(`/api/v1/meetings/${meeting.id}/transcripts`, {
          method: 'POST',
          token,
          body: { speakerLabel: speakerInput, text, language: captionLang, source: 'manual' }
        });
        lastSeqRef.current = Math.max(lastSeqRef.current, seg.sequence);
        setSegments((prev) => (prev.some((s) => s.id === seg.id) ? prev : [...prev, seg]));
      } catch {
        const localId = `offline_${Date.now()}`;
        const nextSeq = lastSeqRef.current + 1;
        lastSeqRef.current = nextSeq;
        const elapsedMs = Math.max(0, Date.now() - recordingStartedAtRef.current);
        const createdAt = new Date().toISOString();
        setSegments((prev) => [
          ...prev,
          {
            id: localId,
            orgId: meeting.orgId,
            meetingId: meeting.id,
            sequence: nextSeq,
            speakerLabel: speakerInput,
            speakerConfidence: 1,
            startMs: elapsedMs,
            endMs: elapsedMs + 1500,
            text,
            redactedText: text,
            language: captionLang === 'auto' ? 'hi-en' : captionLang,
            hasPii: false,
            piiTypes: [],
            isPartial: false,
            isHighlighted: false,
            highlightNote: null,
            source: 'manual',
            createdAt
          }
        ]);
        enqueueOfflineSegment({
          id: localId,
          meetingId: meeting.id,
          speakerLabel: speakerInput,
          text,
          createdAt
        });
        setStatusNotice('Offline: transcript line saved locally and will sync automatically when network returns.');
      }
    }
  }

  async function handleHighlightLatestOrSegment(targetSeg?: TranscriptSegment) {
    const seg = targetSeg ?? segments[segments.length - 1];
    if (!seg) {
      setError('Speak or add a transcript segment first before highlighting a moment.');
      return;
    }
    try {
      const updated = await apiRequest<TranscriptSegment>(`/api/v1/meetings/${meeting.id}/transcripts/${seg.id}`, {
        method: 'PATCH',
        token,
        body: { isHighlighted: !seg.isHighlighted }
      });
      setSegments((prev) => prev.map((s) => (s.id === seg.id ? updated : s)));
      setStatusNotice(updated.isHighlighted ? `Highlighted moment at ${formatDurationMs(updated.startMs)}` : 'Removed highlight.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to highlight moment');
    }
  }

  function jumpToSegment(segmentId: string) {
    setTab('transcript');
    setTimeout(() => {
      segmentRefs.current[segmentId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 30);
  }

  async function handleShareLink() {
    setBusyAction('share');
    try {
      const res = await apiRequest<{ shareToken: string }>(`/api/v1/meetings/${meeting.id}/share`, { method: 'POST', token });
      const url = `${getPublicAppOrigin()}/?share=${res.shareToken}`;
      setShareUrl(url);
      onMeetingUpdated({ ...meeting, shareToken: res.shareToken });
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(url).catch(() => {});
      }
      setStatusNotice('Read-only shareable link ready.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to generate share link');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleWavUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyAction('upload');
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await apiRequest<{ recording: RecordingMetadata }>(
        `/api/v1/meetings/${meeting.id}/recordings/upload`,
        {
          method: 'POST',
          token,
          rawBody: buf,
          headers: { 'Content-Type': file.type || 'audio/wav' }
        }
      );
      setRecordings((prev) => [res.recording, ...prev]);
      await refreshAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Audio upload failed');
    } finally {
      setBusyAction(null);
      e.target.value = '';
    }
  }

  async function handleGenerateIntelligence() {
    setBusyAction('intel');
    setError(null);
    try {
      const [sum, decs, acts] = await Promise.all([
        apiRequest<MeetingSummary>(`/api/v1/meetings/${meeting.id}/summary/generate`, {
          method: 'POST',
          token,
          body: { useRedacted: showRedacted }
        }),
        apiRequest<Decision[]>(`/api/v1/meetings/${meeting.id}/decisions/extract`, { method: 'POST', token }),
        apiRequest<ActionItem[]>(`/api/v1/meetings/${meeting.id}/action-items/extract`, { method: 'POST', token })
      ]);
      setSummary(sum);
      setDecisions(decs);
      setActions(acts);
      setTab('summary');
    } catch (err) {
      if (segments.length > 0) {
        const localIntel = generateOfflineFallbackIntelligence(meeting, segments);
        setSummary(localIntel.summary);
        setDecisions(localIntel.decisions);
        setActions(localIntel.actionItems);
        setTab('summary');
        setStatusNotice('Generated local summary & action items from captured transcript.');
      } else {
        setError(err instanceof ApiClientError ? err.message : 'AI generation failed');
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleShareSummaryNotes() {
    setBusyAction('share-notes');
    setError(null);
    try {
      let currentShareUrl = shareUrl;
      if (!currentShareUrl && !isGuestMode) {
        try {
          const res = await apiRequest<{ shareToken: string }>(`/api/v1/meetings/${meeting.id}/share`, { method: 'POST', token });
          currentShareUrl = `${getPublicAppOrigin()}/?share=${res.shareToken}`;
          setShareUrl(currentShareUrl);
          onMeetingUpdated({ ...meeting, shareToken: res.shareToken });
        } catch {
          // offline: share summary text directly without link
        }
      }
      const text = buildShareableSummaryText(meeting, summary, decisions, actions, currentShareUrl);
      const mode = await shareNotesNatively({
        title: `${meeting.title} — Meeting Notes`,
        text,
        url: currentShareUrl ?? undefined
      });
      setStatusNotice(
        mode === 'fallback'
          ? 'Summary & action items copied to clipboard.'
          : 'Share sheet opened for meeting notes.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to share notes');
    } finally {
      setBusyAction(null);
    }
  }

  async function fetchOrBuildPdfExport(): Promise<{
    format: string;
    filename: string;
    content: string;
    contentType: string;
    contentBase64?: string;
  }> {
    await flushOfflineSegmentsHttp();
    try {
      return await apiRequest<{
        format: string;
        filename: string;
        content: string;
        contentType: string;
        contentBase64?: string;
      }>(`/api/v1/meetings/${meeting.id}/export?format=pdf`, { token });
    } catch {
      const localPdf = buildLocalMeetingPdfExport(meeting, summary, decisions, actions, segments, showRedacted);
      return { format: 'pdf', ...localPdf };
    }
  }

  async function handleSharePdf() {
    setBusyAction('share-pdf');
    setError(null);
    try {
      const pdfRes = await fetchOrBuildPdfExport();
      setExportedOutput(pdfRes);
      if (pdfRes.contentBase64) {
        await shareNotesNatively({
          title: `${meeting.title} (PDF)`,
          text: buildShareableSummaryText(meeting, summary, decisions, actions, shareUrl),
          fileBase64: pdfRes.contentBase64,
          fileName: pdfRes.filename,
          mimeType: pdfRes.contentType || 'application/pdf'
        });
        setStatusNotice(`PDF ready to share (${pdfRes.filename}).`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'PDF share failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadMeetingPdf() {
    setBusyAction('download-pdf');
    setError(null);
    try {
      const pdfRes = await fetchOrBuildPdfExport();
      setExportedOutput(pdfRes);
      if (pdfRes.contentBase64) {
        if (isNativeMobileRuntime()) {
          await shareNotesNatively({
            title: `${meeting.title} (PDF)`,
            text: buildShareableSummaryText(meeting, summary, decisions, actions, shareUrl),
            fileBase64: pdfRes.contentBase64,
            fileName: pdfRes.filename,
            mimeType: pdfRes.contentType || 'application/pdf'
          });
        } else {
          triggerFileDownload(pdfRes.filename, pdfRes.contentBase64, pdfRes.contentType || 'application/pdf', true);
        }
        setStatusNotice(`PDF ready (${pdfRes.filename}).`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'PDF download failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExport(format: 'markdown' | 'json' | 'txt' | 'pdf') {
    setBusyAction(`export-${format}`);
    try {
      if (format === 'pdf') {
        const res = await fetchOrBuildPdfExport();
        setExportedOutput(res);
      } else {
        const res = await apiRequest<{
          format: string;
          filename: string;
          content: string;
          contentType: string;
          contentBase64?: string;
        }>(`/api/v1/meetings/${meeting.id}/export?format=${format}`, { token });
        setExportedOutput(res);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Export failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function saveSegmentEdit(segmentId: string) {
    try {
      const updated = await apiRequest<TranscriptSegment>(`/api/v1/meetings/${meeting.id}/transcripts/${segmentId}`, {
        method: 'PATCH',
        token,
        body: { speakerLabel: editSpeaker, text: editText }
      });
      setSegments((prev) => prev.map((s) => (s.id === segmentId ? updated : s)));
      setEditingSegId(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to update transcript segment');
    }
  }

  async function handleRedactMeeting() {
    setBusyAction('redact');
    try {
      await apiRequest(`/api/v1/privacy/redact/${meeting.id}`, { method: 'POST', token });
      setShowRedacted(true);
      onMeetingUpdated({ ...meeting, isRedacted: true });
      await refreshAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Redaction failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteMeeting() {
    setBusyAction('delete');
    try {
      await apiRequest(`/api/v1/meetings/${meeting.id}`, { method: 'DELETE', token });
      onMeetingDeleted(meeting.id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Delete failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function toggleActionStatus(item: ActionItem) {
    const next = item.status === 'done' ? 'open' : 'done';
    const updated = await apiRequest<ActionItem>(`/api/v1/action-items/${item.id}`, {
      method: 'PATCH',
      token,
      body: { status: next }
    });
    setActions((prev) => prev.map((a) => (a.id === item.id ? updated : a)));
  }

  async function dispatchActionWebhook(item: ActionItem) {
    const res = await apiRequest<{ message: string }>(`/api/v1/action-items/${item.id}/dispatch`, {
      method: 'POST',
      token,
      body: {}
    });
    setStatusNotice(res.message);
  }

  const highlightedSegments = segments.filter((s) => s.isHighlighted);
  const allVideoParticipants: VideoTileParticipant[] = [
    {
      peerId: 'local',
      displayName: currentUserName,
      stream: screenStreamRef.current ?? localCallStream,
      isLocal: true,
      micEnabled,
      camEnabled: camEnabled || screenSharing,
      screenSharing
    },
    ...remotePeers
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Consent Prompt Modal */}
      {consentOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Recording Consent Prompt"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.45)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 60,
            padding: 20
          }}
        >
          <div className="vx-card" style={{ maxWidth: 480, width: '100%' }}>
            <h3 style={{ marginTop: 0 }}>Recording & Camera Privacy Consent</h3>
            <p style={{ fontSize: 13.5, color: 'var(--vx-text-secondary)', lineHeight: 1.5 }}>
              VINXA LIVE will show a visible recording indicator while capturing audio/video, stream live transcription,
              scan for sensitive Indian PII, and let you permanently delete the recording and transcript at any time.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
              <label style={{ fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
                <span>Capture Mode:</span>
                <select
                  aria-label="Audio Capture Source"
                  className="vx-select"
                  value={captureMode}
                  onChange={(e) => setCaptureMode(e.target.value as 'mic' | 'mic_and_tab' | 'video_call')}
                >
                  <option value="video_call">Face-to-Face Video Call (Camera + Mic)</option>
                  <option value="mic">Microphone Only</option>
                  <option value="mic_and_tab">Microphone + Shared Browser Tab Audio</option>
                </select>
              </label>
              <label style={{ fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                />
                I confirm all participants have consented to live recording & transcription.
              </label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="vx-btn" onClick={() => setConsentOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="vx-btn vx-btn-primary"
                disabled={!consentChecked}
                onClick={() => void confirmConsentAndStart()}
              >
                Confirm Consent & Start
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean Zoom-style Header & Primary Call Controls */}
      <div className="vx-card" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 19 }}>{meeting.title}</h2>
            <span className={`vx-badge ${isRecording || inVideoCall ? 'vx-badge-live' : 'vx-badge-success'}`}>
              {inVideoCall ? 'LIVE VIDEO CALL' : isRecording ? 'LIVE RECORDING' : meeting.status.toUpperCase()}
            </span>
          </div>
          <p style={{ margin: '5px 0 0', fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
            {formatLanguageLabel(meeting.language)} · {formatDurationMs(meeting.durationMs)}
            {meeting.agenda ? ` · ${meeting.agenda}` : ''}
            {wsState !== 'connected' ? ` · ${wsState}` : ''}
            {micPermission === 'denied' ? ' · Mic blocked' : ''}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {!isRecording && !inVideoCall ? (
            <>
              <button
                type="button"
                className="vx-btn vx-btn-primary"
                disabled={busyAction !== null}
                onClick={() => {
                  setCaptureMode('video_call');
                  setConsentOpen(true);
                }}
              >
                Start Video Call
              </button>
              <button
                type="button"
                className="vx-btn"
                disabled={busyAction !== null}
                onClick={() => {
                  setCaptureMode('mic');
                  setConsentOpen(true);
                }}
              >
                Start Recording
              </button>
            </>
          ) : (
            <button
              type="button"
              className="vx-btn vx-btn-danger"
              disabled={busyAction !== null}
              onClick={() => void stopRecording()}
            >
              Stop Recording
            </button>
          )}

          {!isGuestMode && (
            <button type="button" className="vx-btn" onClick={() => void handleInviteLink()}>
              Invite to Video Call
            </button>
          )}
        </div>
      </div>

      {/* Zoom-style Face-to-Face Video Stage */}
      {inVideoCall && (
        <VideoCallGrid
          participants={allVideoParticipants}
          micEnabled={micEnabled}
          camEnabled={camEnabled}
          screenSharing={screenSharing}
          onToggleMic={toggleMic}
          onToggleCam={toggleCam}
          onToggleScreen={() => void toggleScreenShare()}
          onCopyInvite={() => void handleInviteLink()}
          onEndCall={() => void stopRecording()}
          isGuest={isGuestMode}
        />
      )}

      {(isRecording || inVideoCall) && (
        <div className="vx-card" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--vx-accent-primary)' }}>
              {inVideoCall ? `Live Call Transcript · ${allVideoParticipants.length} participant(s)` : 'Live Mic Transcript'}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11.5, color: 'var(--vx-text-muted)' }}>{segments.length} saved</span>
              <div style={{ width: 100, height: 6, background: '#cbd5e1', borderRadius: 99, overflow: 'hidden' }}>
                <div style={{ width: `${audioLevel}%`, height: '100%', background: 'var(--vx-accent-primary)', transition: 'width 0.1s linear' }} />
              </div>
            </div>
          </div>

          {segments.slice(-4).map((seg) => (
            <div key={seg.id} style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--vx-text-primary)' }}>
              <strong style={{ color: getSpeakerColor(seg.speakerLabel) }}>{seg.speakerLabel}</strong>{' '}
              <span style={{ fontSize: 11, color: 'var(--vx-text-muted)', fontFamily: 'var(--vx-font-mono)' }}>
                [{formatDurationMs(seg.startMs)}]
              </span>
              {': '}
              <span>{showRedacted ? seg.redactedText : seg.text}</span>
            </div>
          ))}

          {liveInterim ? (
            <div style={{ fontSize: 13, fontStyle: 'italic', color: 'var(--vx-accent-primary)' }}>
              Typing live: "{liveInterim}"
            </div>
          ) : segments.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--vx-text-muted)' }}>
              Speak now — every spoken sentence appears here and is saved for your end-of-meeting PDF.
            </div>
          ) : null}
        </div>
      )}

      {!isRecording && !inVideoCall && !isGuestMode && (summary || segments.length > 0) && (
        <div className="vx-banner-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span>
            <strong>{segments.length}</strong> transcript line(s) stored{summary ? ' · Summary ready' : ''}.
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="vx-btn vx-btn-primary"
              disabled={busyAction !== null}
              onClick={() => void handleDownloadMeetingPdf()}
            >
              Download Meeting PDF
            </button>
            <button
              type="button"
              className="vx-btn"
              disabled={busyAction !== null}
              onClick={() => void handleShareSummaryNotes()}
            >
              Share Quick Notes
            </button>
          </div>
        </div>
      )}

      {inviteUrl && (
        <div className="vx-banner-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ wordBreak: 'break-all' }}>
            Invite Link:{' '}
            <a href={inviteUrl} target="_blank" rel="noreferrer" style={{ fontWeight: 700, textDecoration: 'underline' }}>
              {inviteUrl}
            </a>
          </span>
          {!isGuestMode && (
            <button
              type="button"
              className="vx-btn"
              onClick={() => {
                void apiRequest(`/api/v1/meetings/${meeting.id}/invite`, { method: 'DELETE', token }).then(() => {
                  setInviteUrl(null);
                  onMeetingUpdated({ ...meeting, inviteToken: null });
                });
              }}
            >
              Revoke Invite
            </button>
          )}
        </div>
      )}

      {shareUrl && (
        <div className="vx-banner-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ wordBreak: 'break-all' }}>
            Read-only share link:{' '}
            <a href={shareUrl} target="_blank" rel="noreferrer" style={{ fontWeight: 700, textDecoration: 'underline' }}>
              {shareUrl}
            </a>
          </span>
          <button
            type="button"
            className="vx-btn"
            onClick={() => {
              void apiRequest(`/api/v1/meetings/${meeting.id}/share`, { method: 'DELETE', token }).then(() => {
                setShareUrl(null);
                onMeetingUpdated({ ...meeting, shareToken: null });
              });
            }}
          >
            Revoke Link
          </button>
        </div>
      )}

      {highlightedSegments.length > 0 && (
        <div className="vx-card" style={{ padding: '10px 14px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--vx-status-warning)', marginBottom: 6 }}>
            HIGHLIGHTED MOMENTS ({highlightedSegments.length})
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {highlightedSegments.map((h) => (
              <button key={h.id} type="button" className="vx-btn" onClick={() => jumpToSegment(h.id)}>
                ★ {formatDurationMs(h.startMs)} · {h.speakerLabel}
              </button>
            ))}
          </div>
        </div>
      )}

      {statusNotice && <div className="vx-banner-info">{statusNotice}</div>}

      {error && (
        <div role="alert" className="vx-banner-error">
          {error}
        </div>
      )}

      {/* Notes, Transcript & Meeting Intelligence */}
      <div className="vx-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
          <div className="vx-tabs" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            {(['transcript', 'summary', 'decisions', 'actions', 'chapters'] as const).map((t) => (
              <button key={t} type="button" className={`vx-tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
                {t === 'transcript' && `Transcript (${segments.length})`}
                {t === 'summary' && 'Summary & Missed Brief'}
                {t === 'decisions' && `Decisions (${decisions.length})`}
                {t === 'actions' && `Action Items (${actions.length})`}
                {t === 'chapters' && `Chapters (${summary?.chapters?.length ?? 0})`}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {!isGuestMode && (
              <button
                type="button"
                className="vx-btn"
                disabled={busyAction !== null}
                onClick={() => void handleGenerateIntelligence()}
              >
                {busyAction === 'intel' ? 'Generating...' : 'Generate Summary & Extract'}
              </button>
            )}
            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--vx-text-secondary)' }}>
              <input type="checkbox" checked={showRedacted} onChange={(e) => setShowRedacted(e.target.checked)} />
              Hide PII
            </label>
          </div>
        </div>

        {tab === 'transcript' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
            <form onSubmit={handleSendCaption} className="vx-composer-grid">
              <input
                aria-label="Speaker Label"
                className="vx-input"
                value={speakerInput}
                onChange={(e) => setSpeakerInput(e.target.value)}
                placeholder="Speaker"
              />
              <select aria-label="Language" className="vx-select" value={captionLang} onChange={(e) => setCaptionLang(e.target.value as LanguageTag)}>
                <option value="auto">Auto</option>
                <option value="hi-en">Hinglish</option>
                <option value="en-IN">Indian EN</option>
                <option value="hi-IN">Hindi</option>
              </select>
              <input
                aria-label="Live Transcript Input"
                className="vx-input"
                value={captionInput}
                onChange={(e) => setCaptionInput(e.target.value)}
                placeholder="Type a note or live transcript line..."
              />
              <button type="submit" className="vx-btn vx-btn-primary">
                Send Segment
              </button>
            </form>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--vx-text-muted)', fontWeight: 600 }}>Speaker:</span>
              {[currentUserName, 'Customer', 'Speaker 2'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`vx-tab ${speakerInput === preset ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 12, border: '1px solid var(--vx-border-subtle)' }}
                  onClick={() => setSpeakerInput(preset)}
                >
                  {preset}
                </button>
              ))}
              <button type="button" className="vx-btn" onClick={() => void handleHighlightLatestOrSegment()}>
                Highlight Moment
              </button>
              {!isGuestMode && (
                <label className="vx-btn" style={{ cursor: 'pointer' }}>
                  Upload WAV
                  <input type="file" accept="audio/wav,.wav,audio/webm" onChange={handleWavUpload} style={{ display: 'none' }} />
                </label>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <p style={{ color: 'var(--vx-text-secondary)' }}>Loading meeting intelligence...</p>
        ) : tab === 'transcript' ? (
          <div className="vx-segment-list">
            {segments.length === 0 ? (
              <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>
                No transcript segments yet. Start a video call, record audio, upload a WAV file, or stream a spoken segment above.
              </p>
            ) : (
              segments.map((seg) => (
                <div
                  key={seg.id}
                  ref={(el) => {
                    segmentRefs.current[seg.id] = el;
                  }}
                  className="vx-segment"
                  style={seg.isHighlighted ? { borderColor: 'var(--vx-status-warning)', background: 'rgba(245, 158, 11, 0.08)' } : undefined}
                >
                  {editingSegId === seg.id ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <input
                        aria-label="Edit Speaker Label"
                        className="vx-input"
                        value={editSpeaker}
                        onChange={(e) => setEditSpeaker(e.target.value)}
                      />
                      <textarea
                        aria-label="Edit Transcript Text"
                        className="vx-textarea"
                        rows={2}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" className="vx-btn vx-btn-primary" onClick={() => void saveSegmentEdit(seg.id)}>
                          Save
                        </button>
                        <button type="button" className="vx-btn" onClick={() => setEditingSegId(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: 13, color: getSpeakerColor(seg.speakerLabel) }}>
                          {seg.speakerLabel}
                        </span>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          {seg.isHighlighted && <span className="vx-badge vx-badge-warning">★ Highlighted</span>}
                          {seg.hasPii && <span className="vx-badge vx-badge-warning">PII: {seg.piiTypes.join(', ')}</span>}
                          <span className="vx-badge">{formatLanguageLabel(seg.language)}</span>
                          <span style={{ fontSize: 11.5, color: 'var(--vx-text-muted)', fontFamily: 'var(--vx-font-mono)' }}>
                            {formatDurationMs(seg.startMs)}
                          </span>
                          <button
                            type="button"
                            className="vx-btn"
                            style={{ padding: '2px 8px', fontSize: 11.5 }}
                            onClick={() => void handleHighlightLatestOrSegment(seg)}
                          >
                            {seg.isHighlighted ? 'Unstar' : 'Star'}
                          </button>
                          <button
                            type="button"
                            className="vx-btn"
                            style={{ padding: '2px 8px', fontSize: 11.5 }}
                            onClick={() => {
                              setEditingSegId(seg.id);
                              setEditSpeaker(seg.speakerLabel);
                              setEditText(seg.text);
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>
                        {showRedacted ? seg.redactedText : seg.text}
                      </p>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        ) : tab === 'summary' ? (
          summary ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <h4 style={{ margin: '0 0 6px' }}>Overview</h4>
                <p style={{ margin: 0, lineHeight: 1.6, color: 'var(--vx-text-secondary)' }}>{summary.overview}</p>
              </div>
              <div>
                <h4 style={{ margin: '0 0 6px' }}>Key Points</h4>
                <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
                  {summary.keyPoints.map((kp, i) => (
                    <li key={i}>{kp}</li>
                  ))}
                </ul>
              </div>
              <div className="vx-segment">
                <h4 style={{ margin: '0 0 6px', color: 'var(--vx-accent-primary)' }}>Missed-Meeting Brief</h4>
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.55 }}>
                  {summary.missedMeetingBrief}
                </pre>
              </div>
            </div>
          ) : (
            <p style={{ color: 'var(--vx-text-muted)' }}>No summary generated yet. Click "Generate Summary & Extract".</p>
          )
        ) : tab === 'decisions' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {decisions.length === 0 ? (
              <p style={{ color: 'var(--vx-text-muted)' }}>No decisions recorded yet.</p>
            ) : (
              decisions.map((d) => (
                <div key={d.id} className="vx-segment">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>{d.title}</strong>
                    <span className="vx-badge vx-badge-success">{d.status}</span>
                  </div>
                  <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
                    Owner: {d.ownerName} {d.effectiveDate ? `· Effective: ${d.effectiveDate}` : ''} · {d.rationale}
                  </p>
                </div>
              ))
            )}
          </div>
        ) : tab === 'actions' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {actions.length === 0 ? (
              <p style={{ color: 'var(--vx-text-muted)' }}>No action items extracted yet.</p>
            ) : (
              actions.map((a) => (
                <div key={a.id} className="vx-segment" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600, textDecoration: a.status === 'done' ? 'line-through' : 'none' }}>{a.title}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)', marginTop: 4 }}>
                      Assignee: {a.assigneeName} · Priority: {a.priority}
                      {a.dueDateIso ? ` · Due: ${a.dueDateIso}` : ''}
                      {a.dueDateSourceText ? ` ("${a.dueDateSourceText}")` : ''}
                    </div>
                  </div>
                  {!isGuestMode && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="vx-btn" onClick={() => void dispatchActionWebhook(a)}>
                        Send to Jira/Webhook
                      </button>
                      <button type="button" className="vx-btn" onClick={() => void toggleActionStatus(a)}>
                        {a.status === 'done' ? 'Reopen' : 'Mark Done'}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {(summary?.chapters ?? []).length === 0 ? (
              <p style={{ color: 'var(--vx-text-muted)' }}>No chapters generated yet.</p>
            ) : (
              summary!.chapters.map((ch) => (
                <div key={ch.id} className="vx-segment">
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <strong>{ch.title}</strong>
                    <span className="vx-badge">
                      {formatDurationMs(ch.startMs)} – {formatDurationMs(ch.endMs)}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 13.5, color: 'var(--vx-text-secondary)' }}>{ch.summary}</p>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Compact Share, Export, AI & Meeting Controls */}
      {!isGuestMode && (
        <div className="vx-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="vx-input"
              style={{ flex: '1 1 220px' }}
              value={quickQuestion}
              onChange={(e) => setQuickQuestion(e.target.value)}
              placeholder="Ask EVIA about this meeting..."
            />
            <button
              type="button"
              className="vx-btn vx-btn-primary"
              onClick={() => {
                if (quickQuestion.trim()) {
                  onAskEviaAboutMeeting(meeting.id, quickQuestion.trim());
                }
              }}
            >
              Ask EVIA
            </button>
          </div>

          <div className="vx-tools-strip" style={{ paddingTop: 10, borderTop: '1px solid var(--vx-border-subtle)' }}>
            <div className="vx-tools-group">
              <button
                type="button"
                className="vx-btn vx-btn-primary"
                disabled={busyAction !== null}
                onClick={() => void handleShareSummaryNotes()}
              >
                Share Notes
              </button>
              <button
                type="button"
                className="vx-btn"
                disabled={busyAction !== null}
                onClick={() => void handleSharePdf()}
              >
                Share PDF
              </button>
              <button type="button" className="vx-btn" onClick={() => void handleShareLink()}>
                Share Read-Only Link
              </button>
              <button type="button" className="vx-btn" onClick={() => void handleExport('markdown')}>
                Export MD
              </button>
              <button type="button" className="vx-btn" onClick={() => void handleExport('pdf')}>
                Export PDF
              </button>
              <button type="button" className="vx-btn" onClick={() => void handleRedactMeeting()}>
                Redact PII
              </button>
            </div>
            <button type="button" className="vx-btn vx-btn-danger" onClick={() => void handleDeleteMeeting()}>
              Delete Meeting
            </button>
          </div>

          {exportedOutput && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid var(--vx-border-subtle)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 13 }}>{exportedOutput.filename}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="vx-btn" onClick={() => void handleExport('json')}>JSON</button>
                  <button type="button" className="vx-btn" onClick={() => void handleExport('txt')}>TXT</button>
                  <button type="button" className="vx-btn" onClick={() => setExportedOutput(null)}>Close</button>
                </div>
              </div>
              <pre style={{ margin: 0, maxHeight: 160, overflow: 'auto', fontSize: 12, background: 'var(--vx-bg-elevated)', padding: 10, borderRadius: 8 }}>
                {exportedOutput.content}
              </pre>
              <button
                type="button"
                className="vx-btn vx-btn-primary"
                onClick={() =>
                  triggerFileDownload(
                    exportedOutput.filename,
                    exportedOutput.contentBase64 ?? exportedOutput.content,
                    exportedOutput.contentType,
                    Boolean(exportedOutput.contentBase64)
                  )
                }
              >
                Download {exportedOutput.filename}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
