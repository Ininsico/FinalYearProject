"""End-to-end voice loop: Piper speaks → Whisper listens → text comes back.

This is the real acceptance test. It proves the two halves of the conversation
work against each other, not just that each endpoint responds.
"""

import os
import time

os.environ.setdefault("PIPER_VOICES_DIR", os.path.join(os.environ["TEMP"], "piper-voices"))

import speech

print("=== 1. models ===")
state = speech.status()
print(f"stt: {state['stt']}")
print(f"tts: {state['tts']}")
assert state["stt"]["configured"], "Whisper is not configured"
assert state["tts"]["configured"], "Piper has no voice installed"

print("\n=== 2. Piper speaks (open-source TTS) ===")
question = "What is the difference between a deterministic and a nondeterministic finite automaton?"
start = time.time()
wav = speech.synthesize(question)
tts_seconds = time.time() - start
info = speech.wav_bytes_to_pcm(wav)
print(f"rendered {len(wav)} bytes in {tts_seconds:.2f}s → {info}")
assert info["seconds"] > 1.5, "audio is too short to contain the sentence"

print("\n=== 3. Whisper listens (open-source STT) ===")
start = time.time()
result = speech.transcribe(wav, filename="question.wav", mimetype="audio/wav")
stt_seconds = time.time() - start
print(f"transcribed in {stt_seconds:.2f}s via {result['model']}")
print(f"  heard: {result['text']!r}")
print(f"  language: {result['language']}, duration: {result['duration']}")

heard = result["text"].lower()
assert heard.strip(), "Whisper returned nothing"

# The round-trip must actually carry meaning, not just bytes.
keywords = ["deterministic", "nondeterministic", "finite", "automaton", "difference"]
hits = [word for word in keywords if word in heard]
print(f"  keywords recovered: {hits}")
assert len(hits) >= 2, f"transcript lost the question: {heard!r}"

print("\n=== 4. round-trip ===")
print(f"  said : {question}")
print(f"  heard: {result['text']}")
print(f"\nVOICE LOOP WORKS (tts {tts_seconds:.2f}s, stt {stt_seconds:.2f}s)")
