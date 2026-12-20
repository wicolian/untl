import { useState } from "react";
import { toast } from "sonner";
import { BadgeCheck, UserCheck } from "lucide-react";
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

type ScoreRow = { id: string; candidate: string; interviewer: string; competency: string; score: number; note: string };
type OfferRow = { id: string; candidate: string; role: string; status: string; sent_on: string };

export function HiringLoop() {
  const candidates = DATA[FOCUS.source] ?? [];
  const { rows: cards, ready, error, refresh } = useTable<ScoreRow>("scorecards");
  const { rows: offers, refresh: refreshOffers } = useTable<OfferRow>("offers");
  const [picked, setPicked] = useState("");
  const [interviewer, setInterviewer] = useState("");
  const [competency, setCompetency] = useState("");
  const [score, setScore] = useState("4");
  const [note, setNote] = useState("");
  const [role, setRole] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const selected = picked || (candidates.length ? text(candidates[0], FOCUS.nameField) : "");
  const mine = cards.filter((row) => row.candidate === selected);
  const offer = offers.find((row) => row.candidate === selected);
  const average = mine.length
    ? mine.reduce((total, row) => total + (Number(row.score) || 0), 0) / mine.length
    : 0;
  const readyForOffer = mine.length > 0 && average >= 4;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) {
      setFormError("Pick a candidate first.");
      return;
    }
    if (!interviewer.trim() || !competency.trim()) {
      setFormError("Name the interviewer and the competency.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("submit_scorecard", {
        candidate: selected,
        interviewer: interviewer.trim(),
        competency: competency.trim(),
        score: Number(score) || 0,
        note: note.trim(),
      });
      setCompetency("");
      setNote("");
      await refresh();
      toast.success("Scorecard saved");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function sendOffer() {
    setFormError("");
    setPending("offer");
    try {
      await call("send_offer", {
        candidate: selected,
        role: role.trim(),
        sent_on: new Date().toISOString().slice(0, 10),
      });
      await refreshOffers();
      toast.success("Offer sent");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  if (!candidates.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <UserCheck />
          </EmptyMedia>
          <EmptyTitle>No candidates on the map yet</EmptyTitle>
          <EmptyDescription>Connect a candidate or people list to open the hiring loop.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Candidates</CardTitle>
          <CardDescription>Pick a candidate to see the panel scorecards.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-2">
          {candidates.map((row, index) => {
            const name = text(row, FOCUS.nameField);
            const offered = offers.some((item) => item.candidate === name);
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
                    {[text(row, FOCUS.statusField), text(row, FOCUS.dateField)].filter(Boolean).join(" - ") || "In loop"}
                  </span>
                </span>
                {offered ? <Badge variant="secondary">Offer sent</Badge> : null}
              </Button>
            );
          })}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{selected ? `${selected} scorecards` : "Scorecards"}</CardTitle>
          <CardDescription>Score each competency from 1 to 5. The offer goes out from here.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {offer ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
              <Badge>Offer sent</Badge>
              <p className="text-sm">
                {offer.candidate}{offer.role ? ` for ${offer.role}` : ""} received an offer
                {offer.sent_on ? ` on ${offer.sent_on}` : ""}.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-2 rounded-lg border p-3">
              <span className="text-2xl font-semibold tabular-nums">{average ? average.toFixed(1) : "-"}</span>
              <span className="text-sm text-muted-foreground">
                panel average from {mine.length} {mine.length === 1 ? "scorecard" : "scorecards"}; bar is 4.0
              </span>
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
          ) : mine.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <UserCheck />
                </EmptyMedia>
                <EmptyTitle>No scorecards yet</EmptyTitle>
                <EmptyDescription>Submit the first scorecard for this candidate below.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {mine.map((row) => (
                <li key={row.id} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{row.competency}</p>
                    <p className="text-xs text-muted-foreground">{row.interviewer}</p>
                    {row.note ? <p className="mt-1 break-words text-xs text-muted-foreground">{row.note}</p> : null}
                  </div>
                  <Badge variant="secondary">{Number(row.score) || 0} / 5</Badge>
                </li>
              ))}
            </ul>
          )}

          {!offer ? (
            <>
              <form onSubmit={submit} className="flex flex-col gap-3 border-t pt-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="score-interviewer">Interviewer</FieldLabel>
                    <Input
                      id="score-interviewer"
                      value={interviewer}
                      onChange={(event) => setInterviewer(event.target.value)}
                      placeholder="Panel member"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="score-competency">Competency</FieldLabel>
                    <Input
                      id="score-competency"
                      value={competency}
                      onChange={(event) => setCompetency(event.target.value)}
                      placeholder="Systems design"
                    />
                  </Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
                  <Field>
                    <FieldLabel htmlFor="score-value">Score</FieldLabel>
                    <Input
                      id="score-value"
                      type="number"
                      min="1"
                      max="5"
                      value={score}
                      onChange={(event) => setScore(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="score-note">Note</FieldLabel>
                    <Textarea
                      id="score-note"
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="Evidence for the score"
                    />
                  </Field>
                </div>
                <Button type="submit" disabled={saving} className="self-start">
                  {saving ? <Spinner /> : null}
                  Submit scorecard
                </Button>
              </form>

              <div className="flex flex-col gap-3 border-t pt-4">
                <div className="flex flex-wrap items-end gap-3">
                  <Field className="min-w-40 flex-1">
                    <FieldLabel htmlFor="offer-role">Role</FieldLabel>
                    <Input id="offer-role" value={role} onChange={(event) => setRole(event.target.value)} placeholder="Senior engineer" />
                  </Field>
                  <Button disabled={pending === "offer" || !readyForOffer} onClick={() => void sendOffer()}>
                    {pending === "offer" ? <Spinner /> : <BadgeCheck />}
                    Send offer
                  </Button>
                </div>
                {!readyForOffer ? (
                  <p className="text-xs text-muted-foreground">The panel average must reach 4.0 before an offer is sent.</p>
                ) : null}
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
