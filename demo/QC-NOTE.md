# VeilCard demo video — QC note

- File: `veilcard-demo.mp4` (GitHub release `demo-v1`)
- Duration: 158.6 s (under the 3-minute limit), 1920×1080, 30 fps, H.264 + AAC, 39.3 MB
- Genuine screen recording of the live site (ajfaysal.github.io/confidential-agent-allowance):
  fresh demo wallet → vault setup with two registered agents → Research Autopilot
  (4 paid calls + on-chain over-cap refusal) → "Chain vs you" comparison with the real
  BscScan transaction → Scout Autopilot (own refusal, isolated budget) → developer
  quick-start → mainnet readiness → roadmap → end card
- Every payment shown is a real BNB Chain testnet transaction from the recording session
- Voiceover (v2, re-voiced 2026-12-17): natural male voice, one continuous narration
  track written per visual beat; clips re-timed so speech flows across the full runtime
  with only short breaths between beats
- QC measurements (ffmpeg):
  - Frozen segments ≥ 2 s: **0** (freezedetect n=0.003)
  - Longest silence gap: **1.61 s** (silencedetect −40 dB; v1 had a 12.3 s pause)
  - Loudness: −16.55 LUFS integrated
  - Sync spot-checks: refusal line at 50 s, BscScan comparison at 82 s, Scout run at 110 s
- No subtitles burned in; no event/prize/deadline wording anywhere in the video
