import { useState } from "react";
import { toast } from "sonner";
import { Check, ClipboardList, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { call, useTable } from "@/lib/untl";
import { formatMoney, number, text } from "@/lib/map";
import { APPROVAL, DATA } from "@/map-config";

type ApprovalRow = {
  id: string;
  deal: string;
  account: string;
  discount: number;
  amount: number;
  status: string;
};

export function ApprovalQueue() {
  const rows = DATA[APPROVAL.source] ?? [];
  const { rows: requests, ready, error, refresh } = useTable<ApprovalRow>("approvals");
  const [pending, setPending] = useState("");
  const [formError, setFormError] = useState("");

  const candidates = APPROVAL.discountField
    ? rows.filter((row) => number(row, APPROVAL.discountField) > APPROVAL.threshold)
    : rows;

  async function requestApproval(row: (typeof rows)[number]) {
    setFormError("");
    setPending(text(row, APPROVAL.nameField));
    try {
      await call("request_approval", {
        deal: text(row, APPROVAL.nameField),
        account: text(row, APPROVAL.accountField),
        discount: number(row, APPROVAL.discountField),
        amount: number(row, APPROVAL.amountField),
      });
      await refresh();
      toast.success("Approval requested");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending("");
    }
  }

  async function decide(id: string, decision: "approve" | "reject") {
    setFormError("");
    setPending(id);
    try {
      await call("decide_approval", { id, decision });
      await refresh();
      toast.success(decision === "approve" ? "Approved" : "Rejected");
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
          <CardTitle>Needs approval</CardTitle>
          <CardDescription>
            Deals with a discount over {APPROVAL.threshold}% from the connected map.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          {candidates.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ClipboardList />
                </EmptyMedia>
                <EmptyTitle>No deals need approval</EmptyTitle>
                <EmptyDescription>Deals over the discount limit show here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {candidates.map((row, index) => {
                const name = text(row, APPROVAL.nameField);
                const discount = number(row, APPROVAL.discountField);
                const amount = number(row, APPROVAL.amountField);
                return (
                  <li key={index} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{name}</p>
                      <p className="text-xs text-muted-foreground">
                        {text(row, APPROVAL.accountField)} - {discount}% off {formatMoney(amount)}
                      </p>
                    </div>
                    <Button size="sm" disabled={pending === name} onClick={() => void requestApproval(row)}>
                      {pending === name ? <Spinner /> : null}
                      Request approval
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Approval requests</CardTitle>
          <CardDescription>Every request is a row in the app table, decided on the server.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          {!ready ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refresh()} />
          ) : requests.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ClipboardList />
                </EmptyMedia>
                <EmptyTitle>No approval requests yet</EmptyTitle>
                <EmptyDescription>Request approval on a deal to start the queue.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {requests.map((request) => (
                <li key={request.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{request.deal}</p>
                    <p className="text-xs text-muted-foreground">
                      {request.account} - {request.discount}% off {formatMoney(Number(request.amount) || 0)}
                    </p>
                  </div>
                  {request.status === "pending" ? (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        disabled={pending === request.id}
                        onClick={() => void decide(request.id, "approve")}
                      >
                        {pending === request.id ? <Spinner /> : <Check />}
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending === request.id}
                        onClick={() => void decide(request.id, "reject")}
                      >
                        <X />
                        Reject
                      </Button>
                    </div>
                  ) : (
                    <Badge variant={request.status === "approved" ? "default" : "destructive"}>{request.status}</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
