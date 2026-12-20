import { useState } from "react";
import { toast } from "sonner";
import { Check, Presentation, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { call, useTable } from "@/lib/untl";
import { formatMoney, number, text } from "@/lib/map";
import { DATA, FOCUS } from "@/map-config";

type PackRow = { id: string; section: string; item: string; owner: string; status: string; note: string };
type MeetingRow = { id: string; title: string; held_on: string; note: string };

export function BoardPack() {
  const rows = DATA[FOCUS.source] ?? [];
  const { rows: items, ready, error, refresh } = useTable<PackRow>("pack_items");
  const { rows: meetings, refresh: refreshMeetings } = useTable<MeetingRow>("board_meetings");
  const [section, setSection] = useState("");
  const [item, setItem] = useState("");
  const [owner, setOwner] = useState("");
  const [title, setTitle] = useState("Quarterly board meeting");
  const [heldOn, setHeldOn] = useState(new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const approved = items.filter((row) => row.status === "approved").length;
  const pct = items.length ? Math.round((approved / items.length) * 100) : 0;
  const held = meetings[0];
  const top = [...rows]
    .sort((a, b) => number(b, FOCUS.valueField) - number(a, FOCUS.valueField))
    .slice(0, 3);

  async function addItem(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!section.trim() || !item.trim()) {
      setFormError("Name the section and the item.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("add_pack_item", { section: section.trim(), item: item.trim(), owner: owner.trim() });
      setItem("");
      setOwner("");
      await refresh();
      toast.success("Pack item added");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function decide(row: PackRow, decision: "approve" | "changes") {
    setFormError("");
    setPending(row.id);
    try {
      await call("set_item_status", { id: row.id, decision, note: decision === "changes" ? "Sent back for changes" : "" });
      await refresh();
      toast.success(decision === "approve" ? "Item approved" : "Sent back for changes");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  async function recordMeeting() {
    setFormError("");
    setPending("meeting");
    try {
      await call("record_meeting", { title: title.trim(), held_on: heldOn, note: "" });
      await refreshMeetings();
      toast.success("Board meeting recorded");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Pack items</CardTitle>
          <CardDescription>Every section is approved before the pack goes to the board.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {held ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
              <Badge>Held</Badge>
              <p className="text-sm">
                {held.title} on {held.held_on}. The pack is closed.
              </p>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {approved} of {items.length} items approved
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <Progress value={pct} aria-label="Pack approval progress" />
            </div>
          )}

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          {!ready ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refresh()} />
          ) : items.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Presentation />
                </EmptyMedia>
                <EmptyTitle>No pack items yet</EmptyTitle>
                <EmptyDescription>Add the first section for this board pack below.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {items.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">{row.section}</p>
                    <p className="break-words text-sm font-medium">{row.item}</p>
                    <p className="text-xs text-muted-foreground">
                      {[row.owner, row.status === "approved" ? "Approved" : row.status === "changes" ? "Needs changes" : "Draft"]
                        .filter(Boolean)
                        .join(" - ")}
                    </p>
                  </div>
                  {row.status === "approved" ? (
                    <Badge variant="secondary">Approved</Badge>
                  ) : held ? null : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" disabled={pending === row.id} onClick={() => void decide(row, "approve")}>
                        {pending === row.id ? <Spinner /> : <Check />}
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending === row.id}
                        onClick={() => void decide(row, "changes")}
                      >
                        <Undo2 />
                        Send back
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!held ? (
            <form onSubmit={addItem} className="flex flex-col gap-3 border-t pt-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="pack-section">Section</FieldLabel>
                  <Input id="pack-section" value={section} onChange={(event) => setSection(event.target.value)} placeholder="Revenue" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="pack-owner">Owner</FieldLabel>
                  <Input id="pack-owner" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="Finance lead" />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="pack-item">Item</FieldLabel>
                <Input id="pack-item" value={item} onChange={(event) => setItem(event.target.value)} placeholder="Net retention by segment" />
              </Field>
              <Button type="submit" disabled={saving} className="self-start">
                {saving ? <Spinner /> : null}
                Add pack item
              </Button>
            </form>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex min-w-0 flex-col gap-4">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Numbers in this pack</CardTitle>
            <CardDescription>Top rows from {FOCUS.source} by {FOCUS.valueField || "value"}.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-2">
            {top.length === 0 ? (
              <Empty className="p-4 md:p-6">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Presentation />
                  </EmptyMedia>
                  <EmptyTitle>No map rows yet</EmptyTitle>
                  <EmptyDescription>Connect a map object to bring numbers into the pack.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              top.map((row, index) => (
                <div key={index} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border p-3">
                  <span className="truncate text-sm font-medium">{text(row, FOCUS.nameField)}</span>
                  <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                    {formatMoney(number(row, FOCUS.valueField))}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Board meeting</CardTitle>
            <CardDescription>The review ends when the board meets.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-3">
            {held ? (
              <p className="text-sm">
                {held.title} held on {held.held_on}. Nothing else is needed for this pack.
              </p>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="meeting-title">Meeting</FieldLabel>
                  <Input id="meeting-title" value={title} onChange={(event) => setTitle(event.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="meeting-date">Date</FieldLabel>
                  <Input id="meeting-date" type="date" value={heldOn} onChange={(event) => setHeldOn(event.target.value)} />
                </Field>
                <Button
                  disabled={pending === "meeting" || items.length === 0 || approved !== items.length}
                  onClick={() => void recordMeeting()}
                  className="self-start"
                >
                  {pending === "meeting" ? <Spinner /> : <Presentation />}
                  Record board meeting
                </Button>
                {items.length > 0 && approved !== items.length ? (
                  <p className="text-xs text-muted-foreground">Approve every pack item to record the meeting.</p>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
