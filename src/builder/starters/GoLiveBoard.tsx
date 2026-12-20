import { useState } from "react";
import { toast } from "sonner";
import { Check, Rocket } from "lucide-react";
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

type StepRow = { id: string; account: string; step: string; owner: string; status: string };
type LiveRow = { id: string; account: string; live_on: string };

export function GoLiveBoard() {
  const accounts = DATA[FOCUS.source] ?? [];
  const { rows: steps, ready, error, refresh } = useTable<StepRow>("onboarding_steps");
  const { rows: lives, refresh: refreshLives } = useTable<LiveRow>("go_lives");
  const [picked, setPicked] = useState("");
  const [step, setStep] = useState("");
  const [owner, setOwner] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const selected = picked || (accounts.length ? text(accounts[0], FOCUS.nameField) : "");
  const mine = steps.filter((row) => row.account === selected);
  const done = mine.filter((row) => row.status === "done").length;
  const live = lives.find((row) => row.account === selected);
  const pct = mine.length ? Math.round((done / mine.length) * 100) : 0;

  async function addStep(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) {
      setFormError("Pick an account first.");
      return;
    }
    if (!step.trim()) {
      setFormError("Write the step to add.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("add_step", { account: selected, step: step.trim(), owner: owner.trim() });
      setStep("");
      setOwner("");
      await refresh();
      toast.success("Step added");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(row: StepRow) {
    setFormError("");
    setPending(row.id);
    try {
      await call("toggle_step", { id: row.id });
      await refresh();
      toast.success(row.status === "done" ? "Step reopened" : "Step ticked off");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  async function markLive() {
    setFormError("");
    setPending("live");
    try {
      await call("mark_go_live", { account: selected, live_on: new Date().toISOString().slice(0, 10) });
      await refreshLives();
      toast.success("Account marked live");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  if (!accounts.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Rocket />
          </EmptyMedia>
          <EmptyTitle>No accounts on the map yet</EmptyTitle>
          <EmptyDescription>Connect an account list to plan onboarding to go-live.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>New accounts</CardTitle>
          <CardDescription>Pick an account to work through its go-live checklist.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-2">
          {accounts.map((row, index) => {
            const name = text(row, FOCUS.nameField);
            const isLive = lives.some((item) => item.account === name);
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
                    {[text(row, FOCUS.statusField), text(row, FOCUS.dateField)].filter(Boolean).join(" - ") || "Onboarding"}
                  </span>
                </span>
                {isLive ? <Badge variant="secondary">Live</Badge> : null}
              </Button>
            );
          })}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{selected ? `${selected} checklist` : "Go-live checklist"}</CardTitle>
          <CardDescription>Every step must be ticked off before the account can go live.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {live ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
              <Badge>Live</Badge>
              <p className="text-sm">
                {selected} went live{live.live_on ? ` on ${live.live_on}` : ""}.
              </p>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {done} of {mine.length} steps done
                </span>
                <span className="tabular-nums">{pct}%</span>
              </div>
              <Progress value={pct} aria-label="Checklist progress" />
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
                  <Rocket />
                </EmptyMedia>
                <EmptyTitle>No steps yet</EmptyTitle>
                <EmptyDescription>Add the first step for this account below.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {mine.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{row.step}</p>
                    <p className="text-xs text-muted-foreground">
                      {row.owner ? `${row.owner} - ` : ""}
                      {row.status === "done" ? "Done" : "Open"}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" disabled={pending === row.id || Boolean(live)} onClick={() => void toggle(row)}>
                    {pending === row.id ? <Spinner /> : <Check />}
                    {row.status === "done" ? "Reopen" : "Mark done"}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {!live && mine.length > 0 && done === mine.length ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
              <p className="text-sm">All steps are done. This account is ready to go live.</p>
              <Button size="sm" disabled={pending === "live"} onClick={() => void markLive()}>
                {pending === "live" ? <Spinner /> : <Rocket />}
                Mark go-live
              </Button>
            </div>
          ) : null}

          {!live ? (
            <form onSubmit={addStep} className="flex flex-col gap-3 border-t pt-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="step-name">Step</FieldLabel>
                  <Input id="step-name" value={step} onChange={(event) => setStep(event.target.value)} placeholder="Connect SSO" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="step-owner">Owner</FieldLabel>
                  <Input id="step-owner" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="CSM name" />
                </Field>
              </div>
              <Button type="submit" disabled={saving} className="self-start">
                {saving ? <Spinner /> : null}
                Add step
              </Button>
            </form>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
