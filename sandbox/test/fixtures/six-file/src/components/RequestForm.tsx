import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PRIORITIES, type Priority, type Request, newId } from "@/lib/requests";

export function RequestForm({ onAdd, places }: { onAdd: (r: Request) => Promise<unknown>; places: string[] }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [place, setPlace] = useState(places[0] ?? "Main office");
  const [priority, setPriority] = useState<Priority>("normal");

  async function submit() {
    if (!title.trim()) return;
    await onAdd({ id: newId(), title: title.trim(), detail, place, priority, status: "open", at: Date.now() });
    setTitle("");
    setDetail("");
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> New request
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New request</DialogTitle>
          <DialogDescription>Say what needs fixing and where.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Label htmlFor="title">What is wrong</Label>
          <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Label htmlFor="detail">Details</Label>
          <Textarea id="detail" value={detail} onChange={(e) => setDetail(e.target.value)} />
          <Label>Where</Label>
          <Select value={place} onValueChange={setPlace}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(places.length ? places : ["Main office"]).map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Label>Priority</Label>
          <Select value={priority} onValueChange={(v) => setPriority(v as Priority)}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={!title.trim()}>
            Save request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
