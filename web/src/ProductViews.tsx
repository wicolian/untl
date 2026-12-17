import { useEffect, useRef, useState } from "react";
import { clipUnits } from "./text";
import type { FormEvent, ReactNode } from "react";
import {
  AppWindow,
  Check,
  Copy,
  Eye,
  EyeOff,
  Plug,
  RefreshCw,
} from "lucide-react";
import { api } from "./api";
import { plural } from "./plural";
import type { Dataset, ProductView } from "./v2types";
import "./product-views.css";

type Action =
  { type: "create" } | { type: "rotate" | "disconnect"; product: ProductView };
type Grant = { product: ProductView; token: string };
type Source = { description: string; revision: string };
const descriptionLimit = 2000;

function date(value: number) {
  return new Date(value < 1e12 ? value * 1000 : value);
}

export default function ProductViews({
  products,
  datasets,
  onRefresh,
  onUse,
  onPreview,
  preview,
}: {
  products: ProductView[];
  datasets: Map<string, Dataset>;
  onRefresh: () => Promise<void>;
  onUse: (id: string) => void;
  onPreview?: (id: string) => void;
  preview: (dataset: Dataset) => ReactNode;
}) {
  const [action, setAction] = useState<Action>();
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
      setStale(false);
    } catch {
      // The workspace shows the error and retry. Never discard a new token.
      setStale(true);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="cx-section pv" aria-labelledby="pv-title">
      <div className="pv-head">
        <div>
          <h2 id="pv-title">Product views</h2>
          <p className="cx-desc">
            Your server sends fresh rows on a schedule you set in the SDK.
          </p>
        </div>
        <div className="pv-actions">
          {(products.length > 0 || stale) && (
            <button className="cx-btn" disabled={refreshing} onClick={refresh}>
              <RefreshCw size={15} />
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          )}
          <button
            className="u-primary"
            disabled={refreshing}
            onClick={() => setAction({ type: "create" })}
          >
            <Plug size={16} /> Connect product
          </button>
        </div>
      </div>
      {products.length > 0 && (
        <ul className="cx-sets" aria-live="polite">
          {products.map((p) => {
            const dataset = p.datasetId ? datasets.get(p.datasetId) : undefined;
            const hasRows = dataset && dataset.rows.length > 0;
            const expires = date(p.expiresAt);
            const expired = expires.getTime() <= Date.now();
            return (
              <li className="cx-set pv-row" key={p.id}>
                <div className="pv-head">
                  <div>
                    <div className="cx-set-name">
                      <strong>{p.name}</strong>
                    </div>
                    <p className="cx-meta">
                      {p.updatedAt != null
                        ? `${plural(dataset?.rows.length ?? 0, "record")}, synced ${date(p.updatedAt).toLocaleString()}`
                        : "Waiting for the first sync. Run the SDK, then refresh."}
                      {p.revision && (
                        <>
                          , revision{" "}
                          <code title={p.revision}>
                            {p.revision.slice(0, 12)}
                          </code>
                        </>
                      )}
                    </p>
                    {!hasRows && p.updatedAt != null && (
                      <p className="cx-meta">
                        The last sync was empty. Send rows from your product to
                        start an app.
                      </p>
                    )}
                    <p className="cx-meta">
                      {p.feedback
                        ? `${plural(p.pending, "approved result")} pending, ${p.delivered} delivered`
                        : "Sending results back is off"}
                    </p>
                    {expired && (
                      <p className="cx-hint-warn">
                        Token expired. Rotate it to resume syncing.
                      </p>
                    )}
                  </div>
                  {hasRows && (
                    <div className="pv-actions">
                      <button
                        className="cx-btn"
                        onClick={() => onUse(dataset.id)}
                      >
                        <AppWindow size={15} /> Use in new app
                      </button>
                      {onPreview && (
                        <button
                          className="cx-btn"
                          onClick={() => onPreview(dataset.id)}
                        >
                          Build a sales preview
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <details>
                  <summary>Inspect {plural(p.fields.length, "field")}</summary>
                  <p className="cx-desc">{p.description}</p>
                  {p.key && (
                    <p className="cx-meta">
                      Unique key <code>{p.key}</code>
                    </p>
                  )}
                  {p.revision.length > 12 && (
                    <p className="cx-meta">
                      Revision <code>{p.revision}</code>
                    </p>
                  )}
                  {hasRows ? (
                    preview(dataset)
                  ) : (
                    <code>{p.fields.join(", ")}</code>
                  )}
                </details>
                <details>
                  <summary>SDK setup and connection settings</summary>
                  <Setup product={p} />
                  <div className="pv-actions">
                    {!expired && (
                      <span className="cx-meta">
                        Token expires {expires.toLocaleString()}
                      </span>
                    )}
                    <button
                      className="cx-btn"
                      onClick={() => setAction({ type: "rotate", product: p })}
                    >
                      Rotate token
                    </button>
                    <button
                      className="cx-btn pv-remove"
                      onClick={() =>
                        setAction({ type: "disconnect", product: p })
                      }
                    >
                      Disconnect
                    </button>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      {action && (
        <ProductDialog
          action={action}
          close={() => setAction(undefined)}
          refresh={refresh}
        />
      )}
    </section>
  );
}

function Setup({ product }: { product: ProductView }) {
  return (
    <div className="pv-guide">
      <p>
        Save <code>UNTL_PRODUCT_TOKEN</code> in your server’s secret manager.
        Set <code>UNTL_OPERATOR_URL</code> to{" "}
        <code>{window.location.origin}</code>.
      </p>
      <p>
        Follow the{" "}
        <a
          className="u-link"
          target="_blank"
          rel="noreferrer"
          href="https://github.com/wicolian/untl/tree/main/sdk"
        >
          Untl SDK guide ↗
        </a>{" "}
        to connect PostgreSQL, then replace the example view and fields with
        yours.
      </p>
      <pre>
        <code>
          UNTL_VIEW=sales.opportunities UNTL_FIELDS=id,company,stage node
          sdk/untl.mjs watch
        </code>
      </pre>
      <p>
        For {product.name}, use <code>{product.fields.join(", ")}</code>. The
        SDK syncs every 30 seconds by default. Set{" "}
        <code>UNTL_INTERVAL_SECONDS</code> to change it.
      </p>
    </div>
  );
}

function ProductDialog({
  action,
  close,
  refresh,
}: {
  action: Action;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [grant, setGrant] = useState<Grant>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
    return () => d.close();
  }, []);

  async function submit(body: unknown) {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    try {
      if (action.type === "create") {
        setGrant(await api<Grant>("/api/products", body));
      } else {
        const path = `/api/products/${encodeURIComponent(action.product.id)}/${action.type}`;
        if (action.type === "rotate") setGrant(await api<Grant>(path, {}));
        else {
          await api(path, {});
          close();
        }
      }
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const creating = action.type === "create";
  const disconnecting = action.type === "disconnect";
  const label = creating
    ? "Create product view"
    : disconnecting
      ? "Disconnect"
      : "Rotate token";
  return (
    <dialog
      className="cx-dialog pv"
      ref={dialog}
      aria-labelledby="pv-title-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      {grant ? (
        <Token grant={grant} close={close} />
      ) : (
        <div className="cx-step">
          <header className="cx-dialog-head">
            <h2 id="pv-title-dialog" className="cx-dialog-title">
              {creating
                ? "Connect product"
                : disconnecting
                  ? `Disconnect ${action.product.name}?`
                  : `Rotate token for ${action.product.name}?`}
            </h2>
            <p className="cx-sub">
              {creating
                ? "Choose which fields to sync. Next, get a 90-day token for your SDK."
                : disconnecting
                  ? `This revokes the token and stops syncing. ${action.product.datasetId ? "The last snapshot stays in Connections. " : ""}Untl discards any pending results (currently ${action.product.pending}).`
                  : "The current token stops working immediately. Update the SDK with the new 90-day token to resume syncing."}
            </p>
          </header>
          {creating && (
            <CreateView
              submit={submit}
              disabled={busy}
              loading={loading}
              setLoading={setLoading}
            />
          )}
          {error && (
            <p className="cx-error" role="alert">
              {error}
            </p>
          )}
          <footer className="cx-dialog-foot">
            <button className="cx-btn" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className={creating ? "u-primary" : "cx-danger"}
              disabled={busy || loading}
              type={creating ? "submit" : "button"}
              form={creating ? "pv-form" : undefined}
              onClick={creating ? undefined : () => submit({})}
            >
              {busy ? "Saving…" : label}
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}

function Token({ grant, close }: { grant: Grant; close: () => void }) {
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    copyButton.current?.focus();
  }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(grant.token);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true);
      setCopied(false);
    }
  }
  return (
    <div className="cx-step">
      <header className="cx-dialog-head">
        <h2 id="pv-title-dialog" className="cx-dialog-title">
          Save your token for {grant.product.name}
        </h2>
        <p>
          Copy it before closing. You won’t see it again. This token expires on{" "}
          {date(grant.product.expiresAt).toLocaleDateString()}.
        </p>
      </header>
      <div className="cx-secret">
        <input
          readOnly
          type={visible ? "text" : "password"}
          className="cx-input cx-secret-input"
          aria-label="Product token"
          value={grant.token}
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          onFocus={(e) => e.target.select()}
        />
        <button
          className="u-icon"
          aria-label={visible ? "Hide token" : "Show token"}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        <button
          className="cx-btn"
          ref={copyButton}
          onClick={copy}
          aria-live="polite"
        >
          {copied ? (
            <>
              <Check size={15} />
              Copied
            </>
          ) : (
            <>
              <Copy size={15} />
              Copy token
            </>
          )}
        </button>
      </div>
      {failed && (
        <p className="cx-error" role="alert">
          Clipboard unavailable. Show the token and copy it manually.
        </p>
      )}
      <Setup product={grant.product} />
      <footer className="cx-dialog-foot">
        <span className="cx-quiet">
          Run the SDK, then refresh Connections to see your rows.
        </span>
        <button className="u-primary" onClick={close}>
          Done
        </button>
      </footer>
    </div>
  );
}

function CreateView({
  submit,
  disabled,
  loading,
  setLoading,
}: {
  submit: (body: unknown) => Promise<void>;
  disabled: boolean;
  loading: boolean;
  setLoading: (loading: boolean) => void;
}) {
  const [raw, setRaw] = useState("");
  const [description, setDescription] = useState("");
  const [revision, setRevision] = useState("");
  const [sourceError, setSourceError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const github = useRef<HTMLDetailsElement>(null);
  const fields = [
    ...new Set(
      raw
        .split(/[,\n]/)
        .map((f) => f.trim())
        .filter(Boolean),
    ),
  ];
  const fieldError =
    raw && !fields.length
      ? "Enter at least one field name."
      : fields.length > 40
        ? `Choose up to 40 fields. You entered ${fields.length}.`
        : "";

  async function load(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || loading) return;
    const values = new FormData(e.currentTarget);
    const repo = String(values.get("repo"))
      .trim()
      .replace(/^https?:\/\/github\.com\//i, "")
      .replace(/\/$/, "")
      .replace(/\.git$/, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      setSourceError("Enter a public GitHub repository as owner/repo.");
      return;
    }
    setLoading(true);
    setSourceError("");
    try {
      const result = await api<Source>("/api/products/github", {
        repo,
        path: String(values.get("path")).trim(),
        ref: String(values.get("ref")).trim(),
      });
      setDescription(clipUnits(result.description, descriptionLimit));
      setRevision(result.revision);
      if (github.current) github.current.open = false;
      editor.current?.focus();
    } catch (e) {
      setSourceError(
        e instanceof Error
          ? e.message
          : "Check the public file path and try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || loading) return;
    if (fieldError) {
      e.currentTarget.querySelector<HTMLTextAreaElement>(".pv-fields")?.focus();
      return;
    }
    const values = new FormData(e.currentTarget);
    void submit({
      name: String(values.get("name")).trim(),
      description: description.trim(),
      fields,
      key: String(values.get("key")),
      feedback: values.has("feedback"),
    });
  }

  return (
    <>
      <details ref={github}>
        <summary>Start with a description from GitHub</summary>
        <form className="pv-form" onSubmit={load}>
          <label className="cx-field">
            <span className="cx-label">Public repository</span>
            <input
              className="cx-input"
              name="repo"
              placeholder="owner/repo"
              autoComplete="off"
              required
            />
          </label>
          <div className="cx-two">
            <label className="cx-field">
              <span className="cx-label">File path</span>
              <input
                className="cx-input"
                name="path"
                defaultValue="README.md"
                required
              />
            </label>
            <label className="cx-field">
              <span className="cx-label">Branch or revision</span>
              <input
                className="cx-input"
                name="ref"
                defaultValue="main"
                required
              />
            </label>
          </div>
          {sourceError && (
            <p className="cx-error" role="alert">
              {sourceError}
            </p>
          )}
          <div className="pv-actions">
            <button className="cx-btn" disabled={disabled || loading}>
              {loading
                ? "Reading file…"
                : description
                  ? "Replace description"
                  : "Load description"}
            </button>
            <span className="cx-quiet">
              Public text only. Review it before saving.
            </span>
          </div>
        </form>
      </details>
      <form className="pv-form" id="pv-form" onSubmit={save}>
        <label className="cx-field">
          <span className="cx-label">View name</span>
          <input
            className="cx-input"
            name="name"
            placeholder="Sales opportunities"
            required
            maxLength={256}
            pattern=".*\S.*"
          />
        </label>
        <div className="cx-field">
          <label htmlFor="pv-description" className="cx-label">
            Product description
          </label>
          <textarea
            className="cx-input cx-textarea cx-textarea-short"
            rows={3}
            id="pv-description"
            aria-describedby="pv-description-hint"
            ref={editor}
            required
            maxLength={descriptionLimit}
            placeholder="One row per active deal. Stage tracks the last milestone the buyer reached."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            readOnly={loading || disabled}
          />
          <span className="cx-hint" id="pv-description-hint">
            The model uses this to understand your product.{" "}
            {description.length.toLocaleString()} / 2,000
          </span>
          {revision && (
            <span className="cx-hint" role="status">
              From GitHub revision {revision}. Edit the text above as needed.
            </span>
          )}
        </div>
        <div className="pv-columns">
          <div className="cx-field">
            <label className="cx-label" htmlFor="pv-fields">
              Approved fields
            </label>
            <textarea
              className="cx-input pv-fields"
              id="pv-fields"
              aria-describedby="pv-field-hint"
              aria-invalid={!!fieldError}
              rows={1}
              required
              value={raw}
              placeholder="id, company, stage"
              onChange={(e) => setRaw(e.target.value)}
            />
            <span
              className={fieldError ? "cx-hint-warn" : "cx-hint"}
              id="pv-field-hint"
              aria-live="polite"
            >
              {fieldError ||
                "Separate up to 40 field names with commas or line breaks."}
            </span>
          </div>
          <label className="cx-field">
            <span className="cx-label">Unique key (optional)</span>
            <select name="key" className="cx-input">
              <option value="">No key</option>
              {fields.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="pv-feedback">
          <input type="checkbox" name="feedback" />
          Send approved app results back to my product through the SDK
        </label>
      </form>
    </>
  );
}
