import assert from "node:assert/strict";
import test from "node:test";
import { buildMessageContent } from "../src/messages.mjs";

test("builds a PTT voice-note payload with the inbound mimetype and voice flag", () => {
  const bytes = Buffer.from("OggS");
  const content = buildMessageContent(
    { type: "audio", voice: true },
    bytes,
    "audio/ogg; codecs=opus",
  );
  assert.deepEqual(content, {
    audio: bytes,
    mimetype: "audio/ogg; codecs=opus",
    ptt: true,
  });
});

test("audio defaults to a non-PTT attachment when voice is not requested", () => {
  const bytes = Buffer.from("OggS");
  const content = buildMessageContent({ type: "audio" }, bytes, "audio/mpeg");
  assert.equal(content.ptt, false);
  assert.equal(content.mimetype, "audio/mpeg");
});

test("image payload carries caption and mimetype", () => {
  const bytes = Buffer.from("PNG");
  const content = buildMessageContent(
    { type: "image", caption: "olá" },
    bytes,
    "image/png",
  );
  assert.deepEqual(content, { image: bytes, caption: "olá", mimetype: "image/png" });
});

// WhatsApp rejects/undelivers PTT voice notes that carry no waveform. Baileys
// only emits a waveform when the optional `audio-decode` peer is installed, so
// its presence is a hard requirement for outbound audio.
test("audio-decode is installed so Baileys can synthesize voice-note waveforms", () => {
  assert.doesNotThrow(() => import("audio-decode"));
});
