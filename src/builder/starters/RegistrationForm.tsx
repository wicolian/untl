import { useState } from "react";
import { toast } from "sonner";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { call, useTable } from "@/lib/untl";

type RegistrationRow = { id: string; company: string; contact: string; email: string; seats: number };

export function RegistrationForm() {
  const { rows, ready, error, refresh } = useTable<RegistrationRow>("registrations");
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [seats, setSeats] = useState("2");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!company.trim() || !contact.trim() || !email.trim()) {
      setFormError("Fill in company, contact and email.");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      await call("register_partner", {
        company: company.trim(),
        contact: contact.trim(),
        email: email.trim(),
        seats: Number(seats) || 1,
      });
      setCompany("");
      setContact("");
      setEmail("");
      setSeats("2");
      await refresh();
      toast.success("Registration saved");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Register your team</CardTitle>
          <CardDescription>Tell us who is joining and how many seats you need.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={save} className="flex flex-col gap-3">
            <Field>
              <FieldLabel htmlFor="reg-company">Company</FieldLabel>
              <Input id="reg-company" value={company} onChange={(event) => setCompany(event.target.value)} placeholder="Company name" />
            </Field>
            <Field>
              <FieldLabel htmlFor="reg-contact">Contact</FieldLabel>
              <Input id="reg-contact" value={contact} onChange={(event) => setContact(event.target.value)} placeholder="Full name" />
            </Field>
            <Field>
              <FieldLabel htmlFor="reg-email">Email</FieldLabel>
              <Input id="reg-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@company.com" />
            </Field>
            <Field>
              <FieldLabel htmlFor="reg-seats">Seats</FieldLabel>
              <Input id="reg-seats" type="number" min="1" value={seats} onChange={(event) => setSeats(event.target.value)} />
            </Field>
            {formError ? (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            ) : null}
            <Button type="submit" disabled={saving} className="self-start">
              {saving ? <Spinner /> : null}
              Register
            </Button>
          </form>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Registered partners</CardTitle>
          <CardDescription>Every registration is saved in the app table.</CardDescription>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          {!ready ? (
            <ListSkeleton rows={3} />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void refresh()} />
          ) : rows.length === 0 ? (
            <Empty className="p-4 md:p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users />
                </EmptyMedia>
                <EmptyTitle>No registrations yet</EmptyTitle>
                <EmptyDescription>Register a team to see it listed here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2">
              {rows.map((row) => (
                <li key={row.id} className="min-w-0 rounded-lg border p-3">
                  <p className="truncate text-sm font-medium">{row.company}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {row.contact} - {row.email} - {row.seats} seats
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
