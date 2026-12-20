import { useState } from "react";
import { toast } from "sonner";
import { StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { call, useTable } from "@/lib/untl";

type NoteRow = { id: string; author: string; note: string; at: string };

export function NotesPanel() {
  const { rows, ready, error, refresh } = useTable<NoteRow>("notes");
  const [author, setAuthor] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note.trim()) {
      setFormError("Write a note first.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("add_note", { author: author.trim() || "Team", note: note.trim() });
      setNote("");
      await refresh();
      toast.success("Note saved");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Notes</CardTitle>
        <CardDescription>Shared notes kept with the app, one row each.</CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <form onSubmit={save} className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor="note-author">Your name</FieldLabel>
            <Input id="note-author" value={author} onChange={(event) => setAuthor(event.target.value)} placeholder="Name" />
          </Field>
          <Field>
            <FieldLabel htmlFor="note-text">Note</FieldLabel>
            <Textarea
              id="note-text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="What should the team know?"
            />
          </Field>
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <Button type="submit" disabled={saving} className="self-start">
            {saving ? <Spinner /> : null}
            Add note
          </Button>
        </form>
        {!ready ? (
          <ListSkeleton rows={2} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void refresh()} />
        ) : rows.length === 0 ? (
          <Empty className="p-4 md:p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <StickyNote />
              </EmptyMedia>
              <EmptyTitle>No notes yet</EmptyTitle>
              <EmptyDescription>Add the first note for this account.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="flex flex-col gap-2">
            {rows.map((row) => (
              <li key={row.id} className="min-w-0 rounded-lg border p-3">
                <p className="break-words text-sm">{row.note}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {row.author}
                  {row.at ? ` - ${row.at}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
