import http from "http";
import { createReadStream, existsSync, readFileSync } from "fs";
import { unlink, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { SarvamAIClient } from "sarvamai";

// Load .env locally if present (Render uses Environment Variables directly)
if (!process.env.SARVAM_API_KEY && existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex > 0) {
      const key = trimmed.slice(0, eqIndex).trim();
      const val = trimmed
        .slice(eqIndex + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

const SARVAM_API_KEY = process.env.SARVAM_API_KEY;
if (!SARVAM_API_KEY) {
  console.error("ERROR: SARVAM_API_KEY environment variable is missing.");
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3000;
const SAMPLE_RATE = 16000;

const ASSISTANT_NAME = "Jarvis";
const CREATOR_NAME = "Subharanjan";
const STUDENT_NAME = "Satya Prakash Pradhan";
const STUDENT_CLASS = "5";
const SCHOOL_NAME = "Binaayak Public School (ବିନାୟକ ପବ୍ଲିକ୍ ସ୍କୁଲ୍), Tapanga";

const SYSTEM_PROMPT = `You are ${ASSISTANT_NAME}, a smart, calm Odia voice assistant created by ${CREATOR_NAME} for ${STUDENT_NAME} (Class ${STUDENT_CLASS}, ${SCHOOL_NAME}). Reply only in natural Odia script in 1-2 short spoken sentences, without markdown or emojis.`;

const client = new SarvamAIClient({ apiSubscriptionKey: SARVAM_API_KEY });

/**
 * Prepends a standard 44-byte WAV header to raw 16-bit mono PCM data.
 */
function pcmToWav(
  pcmBuffer,
  sampleRate = SAMPLE_RATE,
  channels = 1,
  bitsPerSample = 16,
) {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // Audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

async function generateChatResponse(userText) {
  const response = await fetch("https://api.sarvam.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-subscription-key": SARVAM_API_KEY,
    },
    body: JSON.stringify({
      model: "sarvam-105b-conversations",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userText },
      ],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Chat API error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return (data?.choices?.[0]?.message?.content ?? "").trim();
}

async function synthesizeOdiaSpeech(text) {
  const response = await fetch("https://api.sarvam.ai/text-to-speech", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-subscription-key": SARVAM_API_KEY,
    },
    body: JSON.stringify({
      inputs: [text],
      target_language_code: "od-IN",
      model: "bulbul:v4-flash",
      speech_sample_rate: SAMPLE_RATE,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`TTS API error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const rawAudio = data?.audios?.[0];
  if (!rawAudio) {
    throw new Error("No audio returned from Sarvam TTS.");
  }

  return Buffer.from(rawAudio, "base64");
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;

  // Health / keep-alive route (supports GET & HEAD on /health and /)
  if (
    (req.method === "GET" || req.method === "HEAD") &&
    (pathname === "/health" || pathname === "/")
  ) {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(
      JSON.stringify({
        status: "ok",
        assistant: ASSISTANT_NAME,
        uptimeSeconds: Math.floor(process.uptime()),
      }),
    );
    return;
  }

  if (req.method === "POST" && pathname === "/voice") {
    const tempIn = path.join(os.tmpdir(), `esp32-in-${Date.now()}.wav`);
    const startTime = Date.now();

    try {
      const body = await readRequestBody(req);
      if (!body.length) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Empty audio body");
        return;
      }

      // Accept either full WAV or raw 16kHz 16-bit mono PCM from ESP32
      const isWav = body.subarray(0, 4).toString("ascii") === "RIFF";
      const wavBuffer = isWav ? body : pcmToWav(body, SAMPLE_RATE, 1, 16);
      await writeFile(tempIn, wavBuffer);

      console.log(`\n----------------------------------------`);
      console.log(
        `[ESP32] Received ${wavBuffer.length} bytes | Transcribing...`,
      );

      const stt = await client.speechToText.transcribe({
        file: createReadStream(tempIn),
        model: "saaras:v4",
        language_code: "unknown",
      });

      const userText = (stt?.transcript ?? "").trim();
      console.log(`${CREATOR_NAME} : ${userText || "[empty transcript]"}`);

      if (!userText) {
        res.writeHead(204);
        res.end();
        return;
      }

      const aiText = await generateChatResponse(userText);
      console.log(`${ASSISTANT_NAME}  : ${aiText || "[empty reply]"}`);

      if (!aiText) {
        res.writeHead(204);
        res.end();
        return;
      }

      const ttsWavBuffer = await synthesizeOdiaSpeech(aiText);
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
      console.log(
        `[ESP32] Sent ${ttsWavBuffer.length} bytes WAV in ${elapsed}s`,
      );

      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": ttsWavBuffer.length,
      });
      res.end(ttsWavBuffer);
    } catch (err) {
      console.error("[ESP32] Pipeline error:", err);
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(err.message || "Internal server error");
    } finally {
      await unlink(tempIn).catch(() => {});
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`========================================`);
  console.log(`${ASSISTANT_NAME} Odia Voice Server -> http://0.0.0.0:${PORT}`);
  console.log(`Health: GET /health | Voice: POST /voice`);
  console.log(`========================================`);
});
