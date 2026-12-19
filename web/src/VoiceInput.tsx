import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Mic, Square, X } from "lucide-react";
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
  resultIndex: number;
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
  if (code === "audio-capture") return "No microphone was found on this device.";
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
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);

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
  const cancelled = useRef(false);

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
    cancelled.current = false;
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
      let live = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0]?.transcript || "";
        if (result.isFinal) spoken.current += text + " ";
        else live += text;
      }
      setInterim(live.trim());
    };
    rec.onerror = (event) => {
      const code = event.error || "";
      if (code === "aborted") return;
      failed.current = speechError(code);
      setBrowserError(failed.current);
    };
    rec.onend = () => {
      if (recognition.current === rec) recognition.current = null;
      setListening(false);
      setInterim("");
      const text = spoken.current.trim();
      if (cancelled.current) return;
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
      cancelled.current = true;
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

  // Releasing the button while the server is still starting stops the clip as
  // soon as recording actually begins.
  useEffect(() => {
    if (serverVoice && !held && server.state === "recording") server.stop();
  }, [held, server.state, server.stop, serverVoice]);

  const press = () => {
    if (disabled || heldRef.current) return;
    if (server.state === "error") server.dismiss();
    heldRef.current = true;
    setHeld(true);
    if (serverVoice) void server.start();
    else startBrowser();
  };

  const release = () => {
    if (!heldRef.current) return;
    heldRef.current = false;
    setHeld(false);
    if (serverVoice) server.stop();
    else stopBrowser();
  };

  // The hold button is replaced by the status panel while active, so the
  // release is caught on the window instead of on the button itself.
  useEffect(() => {
    if (!held) return;
    const up = () => release();
    const key = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") release();
    };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    window.addEventListener("keyup", key, true);
    return () => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
      window.removeEventListener("keyup", key, true);
    };
  }, [held, serverVoice, server.stop, stopBrowser]);

  const cancelAll = () => {
    heldRef.current = false;
    setHeld(false);
    if (serverVoice) {
      server.cancel();
    } else {
      cancelled.current = true;
      stopBrowser();
      recognition.current = null;
      setListening(false);
      setInterim("");
      setBrowserError("");
    }
  };

  const dismissError = () => {
    if (serverVoice) server.dismiss();
    else {
      failed.current = "";
      setBrowserError("");
    }
  };

  const serverActive = serverVoice && server.state !== "idle";
  const browserActive = !serverVoice && (listening || !!browserError);
  const active = serverActive || browserActive;
  const note = serverVoice ? SERVER_NOTE : BROWSER_NOTE;

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancelAll();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, serverVoice, server.cancel, stopBrowser]);

  const keyHold = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (event.type === "keydown") {
      if (!event.repeat) press();
    } else {
      release();
    }
  };

  return (
    <div className={active ? "voice-wrap is-open" : "voice-wrap"}>
      {!active && (
        <button
          type="button"
          className={iconOnly ? "voice-mic" : "voice-mic is-text"}
          aria-label={label}
          title={`${label}. ${note}`}
          disabled={disabled}
          style={{ touchAction: "none", userSelect: "none" }}
          onPointerDown={(event) => {
            if (event.button !== 0 && event.pointerType === "mouse") return;
            event.preventDefault();
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              /* capture is a nice to have */
            }
            press();
          }}
          onPointerUp={(event) => {
            event.preventDefault();
            release();
          }}
          onPointerCancel={release}
          onLostPointerCapture={() => release()}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={keyHold}
          onKeyUp={keyHold}
          onBlur={() => release()}
        >
          <Mic size={16} aria-hidden="true" />
          {!iconOnly && <span>{held ? "Listening…" : label}</span>}
        </button>
      )}
      {active && serverVoice && (
        <div className="voice-rec" role="group" aria-label="Voice input">
          <div className="voice-row">
            {server.state === "recording" && (
              <div className="voice-bars" aria-hidden="true">
                {[0.55, 0.85, 1, 0.75, 0.5].map((weight, index) => (
                  <span
                    key={index}
                    style={{
                      transform: `scaleY(${Math.max(0.18, Math.min(1, server.level * weight * 1.6))})`,
                    }}
                  />
                ))}
              </div>
            )}
            {server.state === "starting" && (
              <span className="voice-time">Starting microphone…</span>
            )}
            {server.state === "recording" && (
              <span className="voice-time" role="timer">
                Recording {clock(server.seconds)}. Release to stop.
              </span>
            )}
            {server.state === "sending" && (
              <span className="voice-time" role="status" aria-live="polite">
                Turning sound into text…
              </span>
            )}
            {server.state === "recording" && (
              <button
                type="button"
                className="voice-stop"
                onClick={cancelAll}
                aria-label="Cancel recording"
              >
                <Square size={12} aria-hidden="true" />
                Cancel
              </button>
            )}
            {server.state === "starting" && (
              <button
                type="button"
                className="voice-cancel"
                onClick={cancelAll}
                aria-label="Cancel recording"
              >
                <X size={13} aria-hidden="true" />
                Cancel
              </button>
            )}
            {server.state === "error" && (
              <button
                type="button"
                className="voice-cancel"
                onClick={dismissError}
                aria-label="Close voice input"
              >
                <X size={13} aria-hidden="true" />
                Close
              </button>
            )}
          </div>
          {server.state === "error" && (
            <p className="voice-error" role="alert">
              {server.error}
            </p>
          )}
          <p className="voice-note">{note}</p>
        </div>
      )}
      {active && !serverVoice && (
        <div className="voice-rec" role="group" aria-label="Voice input">
          <div className="voice-row">
            {listening && (
              <span className="voice-time" role="status" aria-live="polite">
                {interim ? interim : "Listening… release to stop."}
              </span>
            )}
            {listening && (
              <button
                type="button"
                className="voice-stop"
                onClick={cancelAll}
                aria-label="Cancel recording"
              >
                <Square size={12} aria-hidden="true" />
                Cancel
              </button>
            )}
            {!listening && browserError && (
              <button
                type="button"
                className="voice-cancel"
                onClick={dismissError}
                aria-label="Close voice input"
              >
                <X size={13} aria-hidden="true" />
                Close
              </button>
            )}
          </div>
          {browserError && (
            <p className="voice-error" role="alert">
              {browserError}
            </p>
          )}
          <p className="voice-note">{note}</p>
        </div>
      )}
    </div>
  );
}
