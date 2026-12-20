import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square, X } from "lucide-react";
import "./voice.css";

export type VoiceReply = { text: string; language: string };

const MAX_SECONDS = 60;
const MAX_BYTES = 1_500_000;
const TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"];
const NOTE = "Your voice goes to ElevenLabs to become text. Untl does not keep the sound.";

function pickType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      /* keep trying */
    }
  }
  return "";
}

async function postVoice(
  endpoint: string,
  blob: Blob,
  type: string,
): Promise<VoiceReply> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": type || blob.type || "audio/webm" },
      body: blob,
    });
  } catch {
    throw new Error(
      navigator.onLine === false
        ? "You are offline. Connect and try again."
        : "Could not send the recording. Check your connection and try again.",
    );
  }
  let data: { text?: string; language?: string; error?: string } = {};
  try {
    data = await response.json();
  } catch {
    /* plain error below */
  }
  if (!response.ok) {
    if (response.status === 413)
      throw new Error("That recording is too long. Try a shorter clip.");
    throw new Error(
      data.error || "Voice could not turn that into text. Try again in a moment.",
    );
  }
  if (!data.text) throw new Error("I could not hear any words. Try again.");
  return { text: data.text, language: data.language || "" };
}

function micError(error: unknown): string {
  const name = (error as { name?: string })?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError")
    return "Microphone access was blocked. Allow the microphone in your browser and try again.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError")
    return "No microphone was found on this device.";
  if (name === "NotReadableError")
    return "The microphone is being used by another app. Close it and try again.";
  return "Could not start the microphone. Try again.";
}

type VoiceState = "idle" | "starting" | "recording" | "sending" | "error";

export function useVoice(
  endpoint: string,
  onText: (text: string, language: string) => void,
  onCancel?: () => void,
) {
  const [state, setState] = useState<VoiceState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState("");
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const raf = useRef<number | undefined>(undefined);
  const audio = useRef<AudioContext | null>(null);
  const startedAt = useRef(0);
  const busy = useRef(false);
  const stopRef = useRef<() => void>(() => {});
  const run = useRef(0);
  const cancelledRun = useRef(0);
  const textRef = useRef(onText);
  textRef.current = onText;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  const release = useCallback(() => {
    if (timer.current !== undefined) {
      window.clearInterval(timer.current);
      timer.current = undefined;
    }
    if (raf.current !== undefined) {
      window.cancelAnimationFrame(raf.current);
      raf.current = undefined;
    }
    if (audio.current) {
      const ctx = audio.current;
      audio.current = null;
      void ctx.close().catch(() => {});
    }
    if (stream.current) {
      for (const track of stream.current.getTracks()) track.stop();
      stream.current = null;
    }
    recorder.current = null;
    setLevel(0);
  }, []);

  useEffect(
    () => () => {
      // Unmount always releases the microphone and drops any clip in flight.
      cancelledRun.current = Math.max(cancelledRun.current, run.current);
      run.current += 1;
      const active = recorder.current;
      if (active && active.state !== "inactive") {
        try {
          active.stop();
        } catch {
          /* release below */
        }
      }
      release();
      busy.current = false;
    },
    [release],
  );

  const finish = useCallback(
    async (blob: Blob, type: string, mine: number) => {
      if (cancelledRun.current >= mine || run.current !== mine) return;
      release();
      if (!blob.size) {
        busy.current = false;
        setError("I could not hear any words. Try again.");
        setState("error");
        return;
      }
      if (blob.size > MAX_BYTES) {
        busy.current = false;
        setError("That recording is too long. Try a shorter clip.");
        setState("error");
        return;
      }
      setState("sending");
      try {
        const reply = await postVoice(endpoint, blob, type);
        if (cancelledRun.current >= mine || run.current !== mine) return;
        busy.current = false;
        setState("idle");
        setSeconds(0);
        textRef.current(reply.text, reply.language);
      } catch (err) {
        if (cancelledRun.current >= mine || run.current !== mine) return;
        busy.current = false;
        setError((err as Error).message);
        setState("error");
      }
    },
    [endpoint, release],
  );

  const stop = useCallback(() => {
    const active = recorder.current;
    if (!active || active.state === "inactive") return;
    try {
      active.stop();
    } catch {
      release();
      busy.current = false;
      setState("idle");
    }
  }, [release]);
  stopRef.current = stop;

  const start = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const mine = ++run.current;
    setError("");
    setSeconds(0);
    setLevel(0);
    const type = pickType();
    if (
      !type ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      busy.current = false;
      setError("This browser cannot record sound. Type instead.");
      setState("error");
      return;
    }
    setState("starting");
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (cancelledRun.current >= mine || run.current !== mine) return;
      busy.current = false;
      setError(micError(err));
      setState("error");
      return;
    }
    if (cancelledRun.current >= mine || run.current !== mine) {
      for (const track of media.getTracks()) track.stop();
      return;
    }
    stream.current = media;
    chunks.current = [];
    let active: MediaRecorder;
    try {
      active = new MediaRecorder(media, { mimeType: type });
    } catch {
      try {
        active = new MediaRecorder(media);
      } catch {
        release();
        busy.current = false;
        setError("This browser cannot record sound. Type instead.");
        setState("error");
        return;
      }
    }
    recorder.current = active;
    active.ondataavailable = (event) => {
      if (cancelledRun.current >= mine || run.current !== mine) return;
      if (event.data && event.data.size > 0) chunks.current.push(event.data);
    };
    active.onerror = () => {
      if (cancelledRun.current >= mine || run.current !== mine) return;
      release();
      busy.current = false;
      setError("The recording stopped. Try again.");
      setState("error");
    };
    active.onstop = () => {
      if (cancelledRun.current >= mine || run.current !== mine) {
        if (run.current === mine) {
          release();
          busy.current = false;
          setState("idle");
        }
        return;
      }
      const blob = new Blob(chunks.current, { type: active.mimeType || type });
      void finish(blob, active.mimeType || type, mine);
    };
    try {
      active.start();
    } catch {
      release();
      busy.current = false;
      setError("Could not start the microphone. Try again.");
      setState("error");
      return;
    }
    startedAt.current = Date.now();
    setState("recording");
    timer.current = window.setInterval(() => {
      const elapsed = (Date.now() - startedAt.current) / 1000;
      setSeconds(Math.min(MAX_SECONDS, Math.floor(elapsed)));
      if (elapsed >= MAX_SECONDS) stopRef.current();
    }, 200);
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (Ctor) {
        const ctx = new Ctor();
        const source = ctx.createMediaStreamSource(media);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        audio.current = ctx;
        const buffer = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(buffer);
          let sum = 0;
          for (let i = 0; i < buffer.length; i++) {
            const v = (buffer[i] - 128) / 128;
            sum += v * v;
          }
          setLevel(Math.min(1, Math.sqrt(sum / buffer.length) * 4));
          raf.current = window.requestAnimationFrame(tick);
        };
        raf.current = window.requestAnimationFrame(tick);
      }
    } catch {
      /* the bars still pulse without a level reading */
    }
  }, [finish, release]);

  const cancel = useCallback(() => {
    cancelledRun.current = Math.max(cancelledRun.current, run.current);
    const active = recorder.current;
    if (active && active.state !== "inactive") {
      try {
        active.stop();
      } catch {
        /* release below */
      }
    }
    release();
    busy.current = false;
    setError("");
    setSeconds(0);
    setState("idle");
    cancelRef.current?.();
  }, [release]);

  const dismiss = useCallback(() => {
    cancelledRun.current = Math.max(cancelledRun.current, run.current);
    release();
    busy.current = false;
    setError("");
    setState("idle");
    cancelRef.current?.();
  }, [release]);

  return { state, seconds, level, error, start, stop, cancel, dismiss };
}

function clock(total: number) {
  const s = Math.max(0, total);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function RecorderPanel({
  state,
  seconds,
  level,
  error,
  onStop,
  onCancel,
  onRetry,
  onDismiss,
}: {
  state: VoiceState;
  seconds: number;
  level: number;
  error: string;
  onStop: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  if (state === "idle") return null;
  return (
    <div className="voice-rec" role="group" aria-label="Voice recorder">
      <div className="voice-row">
        {state === "recording" && (
          <div className="voice-bars" aria-hidden="true">
            {[0.55, 0.85, 1, 0.75, 0.5].map((weight, index) => (
              <span
                key={index}
                style={{
                  transform: `scaleY(${Math.max(0.18, Math.min(1, level * weight * 1.6))})`,
                }}
              />
            ))}
          </div>
        )}
        {state === "starting" && <span className="voice-time">Starting microphone…</span>}
        {state === "recording" && (
          <span className="voice-time" role="timer">
            Recording {clock(seconds)}
          </span>
        )}
        {state === "sending" && (
          <span className="voice-time" role="status" aria-live="polite">
            Turning sound into text…
          </span>
        )}
        {state === "recording" && (
          <>
            <button
              type="button"
              className="voice-stop"
              onClick={onStop}
              aria-label="Stop recording"
            >
              <Square size={12} aria-hidden="true" />
              Stop
            </button>
            <button
              type="button"
              className="voice-cancel"
              onClick={onCancel}
              aria-label="Cancel recording"
            >
              <X size={13} aria-hidden="true" />
              Cancel
            </button>
          </>
        )}
        {state === "starting" && (
          <button
            type="button"
            className="voice-cancel"
            onClick={onCancel}
            aria-label="Cancel recording"
          >
            <X size={13} aria-hidden="true" />
            Cancel
          </button>
        )}
        {state === "error" && (
          <>
            <button type="button" className="voice-stop" onClick={onRetry}>
              Try again
            </button>
            <button
              type="button"
              className="voice-cancel"
              onClick={onDismiss}
              aria-label="Close voice recorder"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      {state === "error" && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}
      <p className="voice-note">{NOTE}</p>
    </div>
  );
}

export function VoiceMic({
  endpoint,
  onText,
  label = "Speak",
  disabled = false,
  iconOnly = true,
}: {
  endpoint: string;
  onText: (text: string, language: string) => void;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const voice = useVoice(endpoint, onText);
  const active = voice.state !== "idle";
  const cancel = voice.cancel;
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, cancel]);
  return (
    <div className={active ? "voice-wrap is-open" : "voice-wrap"}>
      {!active && (
        <button
          type="button"
          className={iconOnly ? "voice-mic" : "voice-mic is-text"}
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => void voice.start()}
        >
          <Mic size={16} aria-hidden="true" />
          {!iconOnly && <span>{label}</span>}
        </button>
      )}
      <RecorderPanel
        state={voice.state}
        seconds={voice.seconds}
        level={voice.level}
        error={voice.error}
        onStop={voice.stop}
        onCancel={voice.cancel}
        onRetry={() => void voice.start()}
        onDismiss={voice.dismiss}
      />
    </div>
  );
}

export function useListen(endpoint: string) {
  const [open, setOpen] = useState(false);
  const pending = useRef<{
    resolve: (reply: VoiceReply) => void;
    reject: (error: Error) => void;
  } | null>(null);
  const listen = useCallback(() => {
    if (!endpoint) return Promise.reject(new Error("Voice is not on in this app."));
    if (pending.current)
      return Promise.reject(new Error("The voice recorder is already open."));
    return new Promise<VoiceReply>((resolve, reject) => {
      pending.current = { resolve, reject };
      setOpen(true);
    });
  }, [endpoint]);
  const settle = useCallback((error: string | null, reply?: VoiceReply) => {
    const current = pending.current;
    pending.current = null;
    setOpen(false);
    if (error !== null) current?.reject(new Error(error));
    else if (reply) current?.resolve(reply);
  }, []);
  const sheet = open ? (
    <ListenSheet
      endpoint={endpoint}
      onDone={(reply) => settle(null, reply)}
      onCancel={() => settle("Cancelled")}
    />
  ) : null;
  return { listen, sheet };
}

function ListenSheet({
  endpoint,
  onDone,
  onCancel,
}: {
  endpoint: string;
  onDone: (reply: VoiceReply) => void;
  onCancel: () => void;
}) {
  const voice = useVoice(endpoint, (text, language) => onDone({ text, language }));
  const started = useRef(false);
  const start = voice.start;
  const cancel = voice.cancel;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // An app may ask at any time, but the microphone opens only after a real
    // press. A press inside the app frame counts for this page too.
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    void start();
  }, [start]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, cancel]);
  return (
    <div
      className="voice-sheet-back"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          voice.cancel();
          onCancel();
        }
      }}
    >
      <div
        className="voice-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Speak"
      >
        <div className="voice-sheet-head">
          <strong>Speak</strong>
          <span className="voice-time">Up to 60 seconds</span>
        </div>
        {voice.state === "idle" && (
          <div className="voice-row">
            <span className="voice-time">This app asks to hear you.</span>
            <button
              type="button"
              className="voice-stop"
              onClick={() => void voice.start()}
            >
              <Mic size={13} aria-hidden="true" />
              Start
            </button>
            <button
              type="button"
              className="voice-cancel"
              onClick={() => {
                voice.cancel();
                onCancel();
              }}
            >
              Cancel
            </button>
          </div>
        )}
        <RecorderPanel
          state={voice.state}
          seconds={voice.seconds}
          level={voice.level}
          error={voice.error}
          onStop={voice.stop}
          onCancel={() => {
            voice.cancel();
            onCancel();
          }}
          onRetry={() => void voice.start()}
          onDismiss={() => {
            voice.dismiss();
            onCancel();
          }}
        />
      </div>
    </div>
  );
}
