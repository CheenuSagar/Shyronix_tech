-- Migration 003: Live Video Call Invite Tokens

ALTER TABLE meetings ADD COLUMN invite_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_invite_token ON meetings(invite_token) WHERE invite_token IS NOT NULL;
