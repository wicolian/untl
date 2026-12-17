import { useEffect, useState } from "react";
import { api } from "./api";
import "./people2.css";

// One quiet line after a finished job. Only aggregate views and starts are
// counted; the link opens an empty new workspace and copies nothing.
export function RunYourOwn({ token }: { token: string }) {
  const [ref, setRef] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ ref: string }>(
      `/api/guest/${encodeURIComponent(token)}/referral/view`,
      {},
    )
      .then((data) => {
        if (live) setRef(data.ref);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [token]);

  if (!ref) return null;
  return (
    <p className="ryo-line">
      <a href={`/?ref=${encodeURIComponent(ref)}`}>Run your own</a>
    </p>
  );
}
