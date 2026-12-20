import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { call, useTable } from "@/lib/untl";
import { text } from "@/lib/map";
import { DATA, FOCUS } from "@/map-config";

type LogRow = { id: string; incident: string; kind: string; note: string; author: string };

const KIND_LABEL: Record<string, string> = {
  update: "Update",
  resolved: "Resolved",
  reopened: "Reopened",
};

export function IncidentRoom() {
  const incidents = DATA[FOCUS.source] ?? [];
  const { rows: logs, ready, error, refresh } = useTable<LogRow>("incident_log");
  const [picked, setPicked] = useState("");
  const [author, setAuthor] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const selected = picked || (incidents.length ? text(incidents[0], FOCUS.nameField) : "");
  const mine = logs.filter((row) => row.incident === selected);
  const last = mine.length ? mine[mine.length - 1] : null;
  const resolved = last?.kind === "resolved";

  async function run(fn: string, input: Record<string, unknown>, done: string, clear: boolean) {
    setFormError("");
    setPending(fn);
    try {
      await call(fn, input);
      if (clear) setNote("");
      await refresh();
      toast.success(done);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  function postUpdate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note.trim()) {
      setFormError("Write the update first.");
      return;
    }
    void run("log_update", { incident: selected, note: note.trim(), author: author.trim() }, "Update posted", true);
  }

  function resolve() {
    if (!note.trim()) {
      setFormError("Write what fixed it before resolving.");
      return;
    }
    void run("resolve_incident", { incident: selected, note: note.trim(), author: author.trim() }, "Incident resolved", true);
  }

  if (!incidents.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertTriangle />
          </EmptyMedia>
          <EmptyTitle>No incidents on the map yet</EmptyTitle>
          <EmptyDescription>Connect a ticket or incident list to open the war room.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Open incidents</CardTitle>
          <CardDescription>Pick an incident to run its war room.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-2">
          {incidents.map((row, index) => {
            const name = text(row, FOCUS.nameField);
            const isResolved = (() => {
              const rows = logs.filter((item) => item.incident === name);
              return rows.length ? rows[rows.length - 1].kind === "resolved" : false;
            })();
            return (
              <Button
                key={index}
                variant={name === selected ? "default" : "outline"}
                className="h-auto w-full justify-between gap-3 p-3 text-left"
                onClick={() => setPicked(name)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{name}</span>
                  <span className="block truncate text-xs opacity-80">
                    {[text(row, FOCUS.statusField), text(row, FOCUS.dateField)].filter(Boolean).join(" - ") || "Incident"}
                  </span>
                </span>
                {isResolved ? <Badge variant="secondary">Resolved</Badge> : null}
              </Button>
            );
          })}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{selected ? selected : "War room"}</CardTitle>
          <CardDescription>Every update is kept on the incident until it is resolved.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {resolved ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2 className="size-4 shrink-0" />
                <p className="text-sm">Resolved. Capture the follow-up below while it is fresh.</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={pending === "reopen_incident"}
                onClick={() => void run("reopen_incident", { incident: selected, author: author.trim() }, "Incident reopened", false)}
              >
                {pending === "reopen_incident" ? <Spinner /> : <RotateCcw />}
                Reopen
              </Button>
            </div>
          ) : null}

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          {!ready ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refresh()} />
          ) : mine.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <AlertTriangle />
                </EmptyMedia>
                <EmptyTitle>No updates yet</EmptyTitle>
                <EmptyDescription>Post the first status update so everyone sees the same picture.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ol className="flex flex-col gap-2">
              {mine.map((row) => (
                <li key={row.id} className="min-w-0 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant={row.kind === "resolved" ? "default" : "secondary"}>
                      {KIND_LABEL[row.kind] ?? row.kind}
                    </Badge>
                    <span className="text-xs text-muted-foreground">{row.author}</span>
                  </div>
                  <p className="mt-2 break-words text-sm">{row.note}</p>
                </li>
              ))}
            </ol>
          )}

          {!resolved ? (
            <form onSubmit={postUpdate} className="flex flex-col gap-3 border-t pt-4">
              <Field>
                <FieldLabel htmlFor="incident-note">Update</FieldLabel>
                <Textarea
                  id="incident-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="What changed, who is on it, and what is next"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="incident-author">Your name</FieldLabel>
                <Input
                  id="incident-author"
                  value={author}
                  onChange={(event) => setAuthor(event.target.value)}
                  placeholder="Incident commander"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="outline" disabled={saving}>
                  {saving && pending === "log_update" ? <Spinner /> : null}
                  Post update
                </Button>
                <Button type="button" disabled={pending === "resolve_incident"} onClick={() => resolve()}>
                  {pending === "resolve_incident" ? <Spinner /> : <CheckCircle2 />}
                  Mark resolved
                </Button>
              </div>
            </form>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
