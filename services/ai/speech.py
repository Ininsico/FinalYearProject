"""Speech for the Fablet assistant: Whisper for listening, Piper for speaking.

Both are open models. Whisper runs through Groq's hosted endpoint (the same key
the rest of the service already uses, so there is no new account or cost surface);
Piper runs locally as ONNX and needs no network at all after the first download.

The service never proxies raw browser audio to a third party without a reason:
transcription is the only step that leaves the machine, and the transcript — not
the audio — is what reaches the chat model.
"""

import io
import os
import struct
import threading
import time
import wave

import requests

WHISPER_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
WHISPER_DEFAULT = 'whisper-large-v3-turbo'
WHISPER_FALLBACK = 'whisper-large-v3'

# Whisper accepts up to 25 MB. Cap lower so a stuck mic cannot stream forever.
MAX_AUDIO_BYTES = 20 * 1024 * 1024


class SpeechError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def whisper_model():
    return os.environ.get('WHISPER_MODEL', WHISPER_DEFAULT)


def _pcm_to_wav(pcm, rate=16000, channels=1, width=2):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(width)
        handle.setframerate(rate)
        handle.writeframes(pcm)
    return buffer.getvalue()


def transcribe(data, filename='speech.webm', mimetype=None, language=None):
    """Transcribe one recording with Whisper.

    Accepts whatever the browser recorded (webm/opus from MediaRecorder, or a wav
    when the client can encode one) — the provider decodes container formats
    itself, so no local ffmpeg dependency is required.
    """
    api_key = os.environ.get('GROQ_API_KEY', '').strip()
    if not api_key:
        raise SpeechError('Speech recognition is not configured (GROQ_API_KEY)', 503)

    if not data:
        raise SpeechError('No audio was received', 400)
    if len(data) > MAX_AUDIO_BYTES:
        raise SpeechError('That recording is too long — keep it under 20MB', 413)

    models = [whisper_model()]
    fallback = os.environ.get('WHISPER_FALLBACK_MODEL', WHISPER_FALLBACK)
    if fallback and fallback not in models:
        models.append(fallback)

    last_error = 'Speech recognition failed'
    for model in models:
        for attempt in range(3):
            try:
                response = requests.post(
                    WHISPER_URL,
                    headers={'Authorization': f'Bearer {api_key}'},
                    files={
                        'file': (
                            filename or 'speech.webm',
                            data,
                            mimetype or 'application/octet-stream',
                        )
                    },
                    data={
                        'model': model,
                        'response_format': 'verbose_json',
                        **({'language': language} if language else {}),
                        'temperature': '0',
                    },
                    timeout=90,
                )
            except requests.RequestException as exc:
                raise SpeechError(f'Could not reach speech recognition: {exc}', 502)

            if response.status_code == 200:
                body = response.json()
                text = (body.get('text') or '').strip()
                return {
                    'text': text,
                    'language': body.get('language') or language or None,
                    'duration': body.get('duration'),
                    'model': model,
                    # Groq reports how long it actually listened; useful for the UI.
                    'segments': [
                        {
                            'start': segment.get('start'),
                            'end': segment.get('end'),
                            'text': (segment.get('text') or '').strip(),
                        }
                        for segment in (body.get('segments') or [])
                    ][:40],
                }

            if response.status_code == 429:
                last_error = 'Speech recognition is rate limited'
                time.sleep(min(2 ** attempt, 8))
                continue

            detail = response.text[:300] if response.text else ''
            raise SpeechError(f'Speech recognition failed ({response.status_code}): {detail}', 502)

        last_error = f'{last_error} ({model})'

    raise SpeechError(last_error, 502)


# --- Piper (local text-to-speech) -------------------------------------------

_voices = {}
_voice_lock = threading.Lock()


def tts_voice_name():
    return os.environ.get('PIPER_VOICE', 'en_US-amy-medium')


def voices_dir():
    configured = os.environ.get('PIPER_VOICES_DIR')
    if configured:
        return configured
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'piper')


def piper_available():
    try:
        import piper  # noqa: F401
    except ImportError:
        return False

    name = tts_voice_name()
    base = os.path.join(voices_dir(), name)
    return os.path.exists(f'{base}.onnx') and os.path.exists(f'{base}.onnx.json')


def load_voice(name=None):
    """Load (and cache) a Piper voice. Model load is ~1s, so cache it hard."""
    key = name or tts_voice_name()
    with _voice_lock:
        if key in _voices:
            return _voices[key]

        try:
            from piper import PiperVoice
        except ImportError:
            raise SpeechError(
                'Text-to-speech is not installed — pip install piper-tts', 503
            )

        base = os.path.join(voices_dir(), key)
        model_path = f'{base}.onnx'
        config_path = f'{base}.onnx.json'

        if not os.path.exists(model_path):
            raise SpeechError(
                f'The Piper voice "{key}" is not downloaded. Run '
                f'`python -m piper.download_voices {key} --data-dir {voices_dir()}`',
                503,
            )

        _voices[key] = PiperVoice.load(model_path, config_path=config_path)
        return _voices[key]


def available_voices():
    directory = voices_dir()
    if not os.path.isdir(directory):
        return []
    return sorted(
        name[:-5] for name in os.listdir(directory) if name.endswith('.onnx')
    )


def resolve_voice(requested=None):
    """A caller may pick any voice that is actually present locally."""
    if requested and requested in available_voices():
        return requested
    return tts_voice_name()


def synthesize(text, voice=None):
    """Render text to a WAV byte string with Piper.

    Piper is local and CPU-only, so this must never be called with unbounded
    input: the assistant's own reply is capped by the chat layer, and replies are
    trimmed here as a second guard.
    """
    if not text or not str(text).strip():
        raise SpeechError('There is nothing to speak', 400)

    spoken = str(text).strip()[:1200]
    loaded = load_voice(resolve_voice(voice))

    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as handle:
        first = True
        for chunk in loaded.synthesize(spoken):
            if first:
                handle.setnchannels(chunk.sample_channels)
                handle.setsampwidth(chunk.sample_width)
                handle.setframerate(chunk.sample_rate)
                first = False
            handle.writeframes(chunk.audio_int16_bytes)

    data = buffer.getvalue()
    if len(data) <= 44:  # header only — nothing was rendered
        raise SpeechError('Text-to-speech produced no audio', 502)

    return data


def wav_bytes_to_pcm(data):
    """Introspection helper used by the tests and the diagnostics route."""
    with wave.open(io.BytesIO(data)) as handle:
        return {
            'rate': handle.getframerate(),
            'channels': handle.getnchannels(),
            'frames': handle.getnframes(),
            'seconds': round(handle.getnframes() / handle.getframerate(), 2),
        }


def status():
    return {
        'stt': {
            'provider': 'groq-whisper' if os.environ.get('GROQ_API_KEY') else None,
            'model': whisper_model(),
            'configured': bool(os.environ.get('GROQ_API_KEY')),
        },
        'tts': {
            'provider': 'piper' if piper_available() else None,
            'voice': tts_voice_name(),
            'configured': piper_available(),
        },
    }
