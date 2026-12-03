# Known Limitations — VINXA LIVE

1. **Local Acoustic Speech Engine**: When external STT provider keys (`OPENAI_API_KEY`, `DEEPGRAM_API_KEY`, `SARVAM_API_KEY`) are not configured, `SpeechPipeline` uses a deterministic local RIFF/WAVE PCM analyzer and zero-crossing-rate pitch-proxy diarizer rather than a neural ASR model. Configure `STT_PROVIDER=openai` and `OPENAI_API_KEY` for cloud neural transcription.
2. **Extractive Local Intelligence**: When `AI_PROVIDER=local`, summaries, decisions, action items, and EVIA answers are computed via cue-weighted extraction and BM25-style retrieval over verified transcript segments. Configure `AI_PROVIDER=openai` and `OPENAI_API_KEY` for generative synthesis.
3. **Desktop Native Binary Compilation**: The `apps/desktop/src-tauri` Tauri v2 project is complete and tested at the TypeScript/IPC/offline-sync boundary, but compiling `.exe`/`.msi`/`.dmg`/`.AppImage` installers requires Rust/Cargo and `tauri-cli` on the build machine.
4. **Integration Connectors**: Calendar/Slack/Jira connectors validate credential/webhook boundaries cleanly without faking OAuth tokens when external credentials are absent.
5. **Single-Node SQLite**: Default persistence uses SQLite (`node:sqlite` in WAL mode). Horizontal multi-instance backend scaling requires switching the database adapter to PostgreSQL.
