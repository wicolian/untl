import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarCheck, ShieldAlert } from "lucide-react";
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
import { formatMoney, number, text } from "@/lib/map";
import { DATA, FOCUS } from "@/map-config";

type PlanRow = { id: string; account: string; risk: string; play: string; owner: string; status: string };
type RenewalRow = { id: string; account: string; renewed_on: string };

const RISKS = ["high", "medium", "low"];

export function RenewalReview() {
  const accounts = DATA[FOCUS.source] ?? [];
  const { rows: plans, ready, error, refresh } = useTable<PlanRow>("save_plans");
  const { rows: renewals, refresh: refreshRenewals } = useTable<RenewalRow>("renewals");
  const [picked, setPicked] = useState("");
  const [risk, setRisk] = useState("high");
  const [play, setPlay] = useState("");
  const [owner, setOwner] = useState("");
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const selected = picked || (accounts.length ? text(accounts[0], FOCUS.nameField) : "");
  const plan = plans.find((row) => row.account === selected && row.status === "open");
  const renewal = renewals.find((row) => row.account === selected);

  useEffect(() => {
    if (plan) {
      setRisk(plan.risk);
      setPlay(plan.play);
      setOwner(plan.owner);
    } else {
      setRisk("high");
      setPlay("");
      setOwner("");
    }
  }, [plan?.id, plan?.risk, plan?.play, plan?.owner, selected]);

  async function savePlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) {
      setFormError("Pick an account first.");
      return;
    }
    if (!play.trim()) {
      setFormError("Write the save plan first.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("save_plan", { account: selected, risk, play: play.trim(), owner: owner.trim() });
      await refresh();
      toast.success("Renewal plan saved");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function markRenewed() {
    setFormError("");
    setPending("renewed");
    try {
      await call("mark_renewed", { account: selected, renewed_on: new Date().toISOString().slice(0, 10) });
      await refreshRenewals();
      toast.success("Renewal recorded");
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
            <ShieldAlert />
          </EmptyMedia>
          <EmptyTitle>No accounts on the map yet</EmptyTitle>
          <EmptyDescription>Connect an account list to review renewal risk.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Accounts up for renewal</CardTitle>
          <CardDescription>Pick an account to review its risk and save plan.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-2">
          {accounts.map((row, index) => {
            const name = text(row, FOCUS.nameField);
            const done = renewals.some((item) => item.account === name);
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
                    {[
                      text(row, FOCUS.statusField),
                      text(row, FOCUS.dateField),
                      FOCUS.valueField ? formatMoney(number(row, FOCUS.valueField)) : "",
                    ]
                      .filter(Boolean)
                      .join(" - ") || "Account"}
                  </span>
                </span>
                {done ? <Badge variant="secondary">Renewed</Badge> : null}
              </Button>
            );
          })}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{selected ? `${selected} review` : "Renewal review"}</CardTitle>
          <CardDescription>Save a plan for the risk, then mark the account renewed on its date.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-4">
          {renewal ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
              <Badge>Renewed</Badge>
              <p className="text-sm">
                {selected} renewed on {renewal.renewed_on}.
              </p>
            </div>
          ) : plan ? (
            <div className="min-w-0 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={plan.risk === "high" ? "destructive" : "secondary"}>{plan.risk} risk</Badge>
                {plan.owner ? <span className="text-xs text-muted-foreground">Owner: {plan.owner}</span> : null}
              </div>
              <p className="mt-2 break-words text-sm">{plan.play}</p>
            </div>
          ) : null}

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          {!ready ? (
            <ListSkeleton rows={2} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refresh()} />
          ) : null}

          {!renewal ? (
            <>
              <form onSubmit={savePlan} className="flex flex-col gap-3 border-t pt-4">
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-medium">Risk</p>
                  <div className="flex flex-wrap gap-2">
                    {RISKS.map((level) => (
                      <Button
                        key={level}
                        type="button"
                        size="sm"
                        variant={risk === level ? "default" : "outline"}
                        onClick={() => setRisk(level)}
                      >
                        {level.charAt(0).toUpperCase() + level.slice(1)}
                      </Button>
                    ))}
                  </div>
                </div>
                <Field>
                  <FieldLabel htmlFor="plan-play">Save plan</FieldLabel>
                  <Textarea
                    id="plan-play"
                    value={play}
                    onChange={(event) => setPlay(event.target.value)}
                    placeholder="What will turn this account around before renewal?"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="plan-owner">Owner</FieldLabel>
                  <Input id="plan-owner" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="CSM name" />
                </Field>
                <Button type="submit" disabled={saving} className="self-start">
                  {saving ? <Spinner /> : null}
                  Save renewal plan
                </Button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <p className="text-sm text-muted-foreground">The review ends when the account renews.</p>
                <Button disabled={pending === "renewed" || !plan} onClick={() => void markRenewed()}>
                  {pending === "renewed" ? <Spinner /> : <CalendarCheck />}
                  Mark renewed
                </Button>
              </div>
              {!plan ? (
                <p className="text-xs text-muted-foreground">Save a plan before marking this account renewed.</p>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
