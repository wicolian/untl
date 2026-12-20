import { useState } from "react";
import { toast } from "sonner";
import { Check, DoorOpen, UserPlus, Users } from "lucide-react";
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
import { text } from "@/lib/map";
import { DATA, FOCUS } from "@/map-config";

type CheckinRow = { id: string; guest: string; team: string; checked_in_at: string };
type DeskRow = { id: string; event: string; closed_on: string };

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function CheckinDesk() {
  const expected = DATA[FOCUS.source] ?? [];
  const { rows: checkins, ready, error, refresh } = useTable<CheckinRow>("checkins");
  const { rows: desks, refresh: refreshDesk } = useTable<DeskRow>("desk_state");
  const [guest, setGuest] = useState("");
  const [team, setTeam] = useState("");
  const [eventName, setEventName] = useState("");
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const closed = desks[0];
  const arrived = checkins.length;
  const pct = expected.length ? Math.min(100, Math.round((arrived / expected.length) * 100)) : 0;

  async function checkIn(name: string, group: string, key: string) {
    if (!name.trim()) {
      setFormError("Write the guest name first.");
      return;
    }
    setFormError("");
    setPending(key);
    try {
      await call("check_in", { guest: name.trim(), team: group.trim(), checked_in_at: nowLabel() });
      await refresh();
      toast.success(`${name.trim()} checked in`);
      return true;
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setPending("");
    }
  }

  async function walkIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await checkIn(guest, team, "walkin");
    if (ok) {
      setGuest("");
      setTeam("");
    }
  }

  async function closeDesk() {
    if (!eventName.trim()) {
      setFormError("Name the event before closing the desk.");
      return;
    }
    setFormError("");
    setPending("close");
    try {
      await call("close_desk", { event: eventName.trim(), closed_on: new Date().toISOString().slice(0, 10) });
      await refreshDesk();
      toast.success("Check-in desk closed");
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
          <CardTitle>At the door</CardTitle>
          <CardDescription>Check in guests from the list or add a walk-in.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {closed ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
              <Badge>Closed</Badge>
              <p className="text-sm">
                {closed.event} check-in closed on {closed.closed_on}. {arrived} arrived.
              </p>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {arrived} arrived{expected.length ? ` of ${expected.length} on the list` : ""}
                </span>
                {expected.length ? <span className="tabular-nums">{pct}%</span> : null}
              </div>
              {expected.length ? <Progress value={pct} aria-label="Arrivals progress" /> : null}
            </div>
          )}

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          {expected.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users />
                </EmptyMedia>
                <EmptyTitle>No guest list on the map</EmptyTitle>
                <EmptyDescription>Check in walk-ins below; they are saved as guests arrive.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {expected.map((row, index) => {
                const name = text(row, FOCUS.nameField);
                const here = checkins.some((item) => item.guest === name);
                return (
                  <li key={index} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{name}</p>
                      <p className="text-xs text-muted-foreground">
                        {[text(row, FOCUS.statusField), text(row, FOCUS.dateField)].filter(Boolean).join(" - ") || "Guest"}
                      </p>
                    </div>
                    {here ? (
                      <Badge variant="secondary">Checked in</Badge>
                    ) : (
                      <Button
                        size="sm"
                        disabled={Boolean(closed) || pending === name}
                        onClick={() => void checkIn(name, "", name)}
                      >
                        {pending === name ? <Spinner /> : <Check />}
                        Check in
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {!closed ? (
            <form onSubmit={walkIn} className="flex flex-col gap-3 border-t pt-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="walkin-name">Walk-in guest</FieldLabel>
                  <Input id="walkin-name" value={guest} onChange={(event) => setGuest(event.target.value)} placeholder="Full name" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="walkin-team">Team</FieldLabel>
                  <Input id="walkin-team" value={team} onChange={(event) => setTeam(event.target.value)} placeholder="Company or team" />
                </Field>
              </div>
              <Button type="submit" disabled={pending === "walkin"} className="self-start">
                {pending === "walkin" ? <Spinner /> : <UserPlus />}
                Check in walk-in
              </Button>
            </form>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex min-w-0 flex-col gap-4">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Arrivals</CardTitle>
            <CardDescription>Everyone who has checked in at the door.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-3">
            {!ready ? (
              <ListSkeleton rows={3} />
            ) : error ? (
              <ErrorState message={error} onRetry={() => void refresh()} />
            ) : checkins.length === 0 ? (
              <Empty className="p-4 md:p-6">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <DoorOpen />
                  </EmptyMedia>
                  <EmptyTitle>No arrivals yet</EmptyTitle>
                  <EmptyDescription>Check in the first guest to start the arrivals list.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className="flex flex-col gap-2">
                {checkins.map((row) => (
                  <li key={row.id} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{row.guest}</p>
                      <p className="text-xs text-muted-foreground">{row.team || "Walk-in"}</p>
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{row.checked_in_at}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Close the desk</CardTitle>
            <CardDescription>After the event, close the desk to lock the arrivals list.</CardDescription>
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-3">
            {closed ? (
              <p className="text-sm">
                {closed.event} closed on {closed.closed_on}. The arrivals list is final.
              </p>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="desk-event">Event</FieldLabel>
                  <Input
                    id="desk-event"
                    value={eventName}
                    onChange={(event) => setEventName(event.target.value)}
                    placeholder="Event name"
                  />
                </Field>
                <Button disabled={pending === "close" || !eventName.trim()} onClick={() => void closeDesk()} className="self-start">
                  {pending === "close" ? <Spinner /> : <DoorOpen />}
                  Close check-in desk
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
