import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Mic, X } from "lucide-react";
import { useVoice } from "./Voice";

// Hold to talk in the Studio prompt box and the build chat. The transcript is
// put in the box for editing; it is never sent on its own.
//
// When the server has a voice service configured, audio goes to that one path
// (/api/voice). Otherwise the browser's own speech recognition is used, with a
// note that says so. Audio never goes anywhere the owner did not configure.

const SERVER_NOTE =
  "Audio goes to the voice service this server is set up with. Untl does not keep the sound.";
const BROWSER_NOTE =
  "Uses this browser's speech recognition. Audio is not sent to Untl.";

type SpeechResult = { isFinal: boolean; 0?: { transcript?: string } };
type SpeechEvent = {
  results: ArrayLike<SpeechResult>;
};
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function speechCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function speechError(code: string): string {
  if (code === "not-allowed" || code === "service-not-allowed")
    return "Microphone access was blocked. Allow the microphone in your browser and try again.";
  if (code === "no-speech") return "I could not hear any words. Try again.";
  if (code === "audio-capture")
    return "No microphone was found on this device.";
  if (code === "network")
    return "Speech recognition needs a network connection. Type instead.";
  return "Speech recognition stopped. Try again, or type instead.";
}

function clock(total: number) {
  const s = Math.max(0, total);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function VoiceInput({
  endpoint,
  serverVoice,
  onText,
  label = "Hold to talk",
  disabled = false,
  iconOnly = false,
}: {
  endpoint: string;
  serverVoice: boolean;
  onText: (text: string, language: string) => void;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const browser = speechCtor();
  if (!serverVoice && !browser) return null;
  return (
    <HoldToTalk
      endpoint={endpoint}
      serverVoice={serverVoice}
      browser={browser}
      onText={onText}
      label={label}
      disabled={disabled}
      iconOnly={iconOnly}
    />
  );
}

function HoldToTalk({
  endpoint,
  serverVoice,
  browser,
  onText,
  label,
  disabled,
  iconOnly,
}: {
  endpoint: string;
  serverVoice: boolean;
  browser: (new () => SpeechRecognitionLike) | null;
  onText: (text: string, language: string) => void;
  label: string;
  disabled: boolean;
  iconOnly: boolean;
}) {
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  type Hold = { pointer: number; x: number; y: number } | { key: string };
  const hold = useRef<Hold | null>(null);
  const [held, setHeld] = useState<Hold | null>(null);

  // Server voice path (existing /api/voice transcription).
  const server = useVoice(endpoint, (text, language) => {
    onTextRef.current(text, language);
  });

  // Browser speech recognition fallback.
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [browserError, setBrowserError] = useState("");
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const spoken = useRef("");
  const failed = useRef("");

  const stopBrowser = useCallback(() => {
    const rec = recognition.current;
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      recognition.current = null;
      setListening(false);
    }
  }, []);

  const startBrowser = useCallback(() => {
    if (!browser) return;
    setBrowserError("");
    setInterim("");
    spoken.current = "";
    failed.current = "";
    let rec: SpeechRecognitionLike;
    try {
      rec = new browser();
    } catch {
      setBrowserError("Could not start speech recognition. Type instead.");
      return;
    }
    rec.lang = document.documentElement.lang || navigator.language || "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event) => {
      if (recognition.current !== rec) return;
      // Results contain the full transcript. Rebuild it when the browser
      // revises a segment instead of appending the same words twice.
      let live = "";
      spoken.current = "";
      for (const result of Array.from(event.results)) {
        const text = result[0]?.transcript || "";
        if (result.isFinal) spoken.current += text + " ";
        else live += text;
      }
      setInterim(live.trim());
    };
    rec.onerror = (event) => {
      if (recognition.current !== rec) return;
      const code = event.error || "";
      if (code === "aborted") return;
      failed.current = speechError(code);
      setBrowserError(failed.current);
    };
    rec.onend = () => {
      if (recognition.current !== rec) return;
      recognition.current = null;
      setListening(false);
      setInterim("");
      const text = spoken.current.trim();
      if (failed.current) {
        setBrowserError(failed.current);
        return;
      }
      if (text) {
        onTextRef.current(text, rec.lang);
        setBrowserError("");
      } else {
        setBrowserError("I could not hear any words. Try again.");
      }
    };
    recognition.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      recognition.current = null;
      setBrowserError("Could not start speech recognition. Type instead.");
    }
  }, [browser]);

  useEffect(
    () => () => {
      const rec = recognition.current;
      recognition.current = null;
      if (rec) {
        try {
          rec.abort();
        } catch {
          /* closing */
        }
      }
    },
    [],
  );

  const error = serverVoice ? server.error : browserError;
  const recording = serverVoice ? server.state === "recording" : listening;
  const starting = serverVoice && server.state === "starting";
  const sending = serverVoice ? server.state === "sending" : listening && !held;
  const note = serverVoice ? SERVER_NOTE : BROWSER_NOTE;

  const finish = useCallback(
    (cancel: boolean) => {
      hold.current = null;
      setHeld(null);
      if (serverVoice) {
        // Releasing during the permission prompt must not start a late clip.
        if (cancel || starting) server.cancel();
        else server.stop();
      } else if (cancel) {
        const rec = recognition.current;
        recognition.current = null;
        setListening(false);
        setInterim("");
        setBrowserError("");
        rec?.abort();
      } else {
        stopBrowser();
      }
    },
    [serverVoice, starting, server.cancel, server.stop, stopBrowser],
  );

  useEffect(() => {
    if (!held && !error && !sending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        finish(true);
      }
    };
    const blur = () => {
      if (hold.current) finish(true);
    };
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [held, error, sending, finish]);

  // The device can stop on its own (permission denied, silence or time limit).
  useEffect(() => {
    if (!recording && !starting) {
      hold.current = null;
      setHeld(null);
    }
  }, [recording, starting, error, held]);

  function press(input: Hold) {
    if (disabled || hold.current || sending || recording || starting) return;
    hold.current = input;
    setHeld(input);
    if (serverVoice) void server.start();
    else startBrowser();
  }

  function pointer(event: ReactPointerEvent<HTMLButtonElement>) {
    const input = hold.current;
    if (!input || !("pointer" in input) || input.pointer !== event.pointerId)
      return;
    const away =
      Math.hypot(event.clientX - input.x, event.clientY - input.y) >= 64;
    if (away || event.type !== "pointermove")
      finish(away || event.type !== "pointerup");
  }

  return (
    <div className="voice-wrap voice-hold">
      <button
        type="button"
        className={iconOnly ? "voice-mic" : "voice-mic is-text"}
        aria-label={label}
        aria-pressed={!!held}
        title={label + " or hold Space. " + note}
        disabled={disabled || sending}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || hold.current) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          press({
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onPointerMove={pointer}
        onPointerUp={pointer}
        onPointerCancel={pointer}
        onLostPointerCapture={pointer}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat) press({ key: event.key });
        }}
        onKeyUp={(event) => {
          const input = hold.current;
          if (input && "key" in input && event.key === input.key) finish(false);
        }}
        onBlur={() => {
          if (hold.current && "key" in hold.current) finish(true);
        }}
      >
        <span className="voice-face">
          <Mic size={16} aria-hidden="true" />
          {!iconOnly && <span>{label}</span>}
        </span>
      </button>
      {(held || sending || error) && (
        <div className="voice-rec" role="group" aria-label="Voice input">
          <div className="voice-row">
            {recording && held && (
              <div className="voice-bars" aria-hidden="true">
                {[0.45, 0.75, 1, 0.65, 0.4].map((weight, index) => (
                  <span
                    key={index}
                    style={{
                      transform: `scaleY(${Math.min(1, 0.2 + weight * (serverVoice ? server.level * 1.8 : interim ? 0.9 : 0.25))})`,
                    }}
                  />
                ))}
              </div>
            )}
            {error ? (
              <p className="voice-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="voice-time" role="status">
                {starting
                  ? "Starting microphone…"
                  : sending
                    ? "Turning sound into text…"
                    : serverVoice
                      ? "Listening " + clock(server.seconds)
                      : interim || "Listening…"}
              </span>
            )}
            <button
              type="button"
              className="voice-cancel"
              onClick={() => finish(true)}
              aria-label={error ? "Close voice input" : "Cancel recording"}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          {held && !error && !sending && (
            <strong role="status">
              Release to {serverVoice ? "send for transcription" : "add text"}.{" "}
              {"key" in held ? "Esc" : "Slide away"} to cancel.
            </strong>
          )}
          <p className="voice-note">{note}</p>
        </div>
      )}
    </div>
  );
}
