# Odia Voice Bot (ESP32 + Sarvam AI)

Node.js backend server for ESP32 Odia voice assistant using Sarvam AI (`saaras:v4`, `sarvam-105b-conversations`, `bulbul:v4-flash`).

## Endpoints
- `GET /health` (or `HEAD /health`, `GET /`) — Health check / keep-alive endpoint
- `POST /voice` — Accepts raw 16kHz 16-bit mono PCM or WAV and returns `audio/wav` Odia reply

## Local Setup
1. Copy `.env.example` to `.env` and set `SARVAM_API_KEY`.
2. Run `npm install && npm start`.

## Render Deployment
- Set `SARVAM_API_KEY` in Render Environment Variables.
- Health check path: `/health`
