# Video Prompt Compile Eval

Run:

```bash
cd backend && npx tsx eval/video-prompt/run.ts
```

Output:

```text
backend/eval/video-prompt/results/*.jsonl
```

Purpose: baseline `video_prompt` skill output before future prompt changes.

The runner creates a temporary eval SQLite database, copies the active text AI config from the current project database, seeds 10 synthetic targets, calls the compiler service, and writes one JSONL row per fixture. Result files are intentionally ignored by git.
