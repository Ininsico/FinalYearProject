"""Download the open voice model used by the assistant.

Piper voices are ~60 MB ONNX files, fetched once and then used entirely offline.
Run this after installing requirements, or let the assistant fall back to the
browser's own voice if you skip it.

    python -m voice_setup                 # default voice
    python -m voice_setup en_US-amy-medium en_GB-alba-medium
"""

import os
import sys
from pathlib import Path

DEFAULT_VOICES = ['en_US-amy-medium']


def voices_dir():
    configured = os.environ.get('PIPER_VOICES_DIR')
    if configured:
        return Path(configured)
    return Path(__file__).resolve().parent / 'data' / 'piper'


def main(argv):
    names = argv[1:] or DEFAULT_VOICES
    target = voices_dir()
    target.mkdir(parents=True, exist_ok=True)

    try:
        from piper.download_voices import download_voice
    except ImportError:
        print('piper-tts is not installed. Run: pip install -r requirements.txt')
        return 1

    failures = 0
    for name in names:
        model = target / f'{name}.onnx'
        if model.exists() and model.stat().st_size > 1024:
            print(f'{name}: already present')
            continue
        try:
            print(f'{name}: downloading…')
            download_voice(name, target)
            print(f'{name}: {model.stat().st_size // 1024} KB')
        except Exception as exc:  # noqa: BLE001
            failures += 1
            print(f'{name}: failed — {exc}')

    print(f'\nvoices in {target}:')
    for entry in sorted(target.glob('*.onnx')):
        print(f'  {entry.stem}')

    if failures:
        print('\nThe assistant still works: it falls back to the browser voice.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
