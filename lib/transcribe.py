import sys, json, os

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

def main():
    src = sys.argv[1]
    out = sys.argv[2]
    lang = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "auto" else None
    model_size = os.environ.get("WHISPER_MODEL", "small")

    from faster_whisper import WhisperModel
    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        src,
        language=lang,
        vad_filter=True,
        beam_size=1,
        condition_on_previous_text=False,
    )
    data = {
        "language": info.language,
        "duration": info.duration,
        "segments": [
            {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
            for s in segments if s.text.strip()
        ],
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    print(json.dumps({"ok": True, "segments": len(data["segments"]), "language": data["language"]}))

if __name__ == "__main__":
    main()
