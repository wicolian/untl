import { useState } from "react";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { act, connect, useConnections, useRecords } from "@/lib/untl";

type FollowUp = { summary: string; detail: string };

export function FollowUps() {
  const { records, ready, add } = useRecords<FollowUp>();
  const connections = useConnections();
  const [summary, setSummary] = useState("");
  const [detail, setDetail] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");
  const [actionError, setActionError] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary.trim()) {
      setFormError("Write a short summary first.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await add({ summary: summary.trim(), detail: detail.trim() });
      setSummary("");
      setDetail("");
      toast.success("Saved");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function sendToJira(id: string) {
    setActionError("");
    setPending(id);
    try {
      await act("create_jira", id);
      toast.success("Sent for owner confirmation");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  const jiraMissing = connections.jira.status === "missing";

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Follow-ups</CardTitle>
        <CardDescription>Saved as live records; each one can go to Jira after the owner confirms.</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {jiraMissing ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
            <p className="text-sm text-muted-foreground">Connect Jira to create issues from these follow-ups.</p>
            <Button variant="outline" size="sm" onClick={() => connect("jira")}>
              Connect Jira
            </Button>
          </div>
        ) : null}
        <form onSubmit={save} className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor="followup-summary">Summary</FieldLabel>
            <Input
              id="followup-summary"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="What needs following up?"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="followup-detail">Detail</FieldLabel>
            <Textarea
              id="followup-detail"
              value={detail}
              onChange={(event) => setDetail(event.target.value)}
              placeholder="Context for the ticket"
            />
          </Field>
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <Button type="submit" disabled={saving} className="self-start">
            {saving ? <Spinner /> : null}
            Save follow-up
          </Button>
        </form>
        {actionError ? <ErrorState title="Could not send" message={actionError} /> : null}
        {!ready ? (
          <ListSkeleton rows={2} />
        ) : records.length === 0 ? (
          <Empty className="p-4 md:p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Send />
              </EmptyMedia>
              <EmptyTitle>No follow-ups yet</EmptyTitle>
              <EmptyDescription>Add one above, then create the Jira ticket when ready.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col gap-2">
            {records.map((record) => {
              const done = record.done?.create_jira;
              return (
                <li key={record.id} className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{record.fields.summary}</p>
                    {record.fields.detail ? (
                      <p className="break-words text-xs text-muted-foreground">{record.fields.detail}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" disabled={pending === record.id} onClick={() => void sendToJira(record.id)}>
                      {pending === record.id ? <Spinner /> : null}
                      Create Jira ticket
                    </Button>
                    {done?.status === "done" && done.url ? (
                      <a className="text-xs text-primary underline" href={done.url} target="_blank" rel="noreferrer">
                        Open issue
                      </a>
                    ) : null}
                    {done?.status === "failed" && done.error ? (
                      <span className="text-xs text-destructive">{done.error}</span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
