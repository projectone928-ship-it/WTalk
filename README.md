# WTalk server

This is the standalone backend for the Android WTalk client. It uses Socket.IO and supports:

- password-protected in-memory channels
- one-speaker-at-a-time push-to-talk floor control
- low-latency PCM/base64 audio relay
- online/offline user lists
- notification registration and queued offline notifications
- `/health` endpoint for hosting health checks

## Run locally

```bash
npm install
npm start
```

The default port is `3000`; hosting providers set `PORT` automatically.

## Existing Android URL

The Android source continues to use `https://wtalk-n120.onrender.com`. It was deliberately not changed. Deploy this server to the service behind that hostname when replacing or repairing the backend.

## Production note

This implementation stores channels and pending notifications in memory, so a process restart clears them. For multi-instance production deployment, add a shared store/pub-sub layer before scaling horizontally.
