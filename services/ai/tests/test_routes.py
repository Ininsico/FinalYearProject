"""Verify the Flask app boots with the voice routes mounted."""

import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("PIPER_VOICES_DIR", os.path.join(os.environ["TEMP"], "piper-voices"))

import app as flask_app

rules = sorted(
    (rule.rule, ",".join(sorted(rule.methods - {"HEAD", "OPTIONS"})))
    for rule in flask_app.app.url_map.iter_rules()
)

print("=== registered routes ===")
for path, methods in rules:
    print(f"  {methods:12} {path}")

expected = {
    "/speech/status",
    "/speech/transcribe",
    "/speech/synthesize",
    "/assistant/chat",
}
registered = {path for path, _ in rules}
missing = expected - registered
assert not missing, f"missing routes: {missing}"

print("\n=== speech module status ===")
print(flask_app.speech.status())

print("\n=== voice synthesis through the app ===")
wav = flask_app.speech.synthesize("The assistant is ready.")
print(f"  {len(wav)} bytes")

with flask_app.app.test_client() as client:
    res = client.get("/speech/status")
    print(f"\n  GET /speech/status -> {res.status_code} {res.get_json()}")

    res = client.post(
        "/speech/synthesize",
        json={"text": "Synthesis through the HTTP route works."},
    )
    print(f"  POST /speech/synthesize -> {res.status_code}, {len(res.data)} bytes, {res.content_type}")
    assert res.status_code == 200 and len(res.data) > 20000
    assert res.content_type == "audio/wav"

print("\nFLASK ROUTES OK")
