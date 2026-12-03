-- Migration 002: Shareable read-only meeting links and live transcript highlights

ALTER TABLE meetings ADD COLUMN share_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_share_token ON meetings(share_token) WHERE share_token IS NOT NULL;

ALTER TABLE transcript_segments ADD COLUMN is_highlighted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transcript_segments ADD COLUMN highlight_note TEXT;
