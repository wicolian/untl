import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function Filters({
  urgentOnly,
  setUrgentOnly,
  hideDone,
  setHideDone,
}: {
  urgentOnly: boolean;
  setUrgentOnly: (v: boolean) => void;
  hideDone: boolean;
  setHideDone: (v: boolean) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="flex items-center gap-2">
        <Checkbox id="urgent" checked={urgentOnly} onCheckedChange={(v) => setUrgentOnly(v === true)} />
        <Label htmlFor="urgent">Urgent only</Label>
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="flex items-center gap-2">
            <Switch id="hide" checked={hideDone} onCheckedChange={setHideDone} />
            <Label htmlFor="hide">Hide done</Label>
          </div>
        </TooltipTrigger>
        <TooltipContent>Done requests stay saved.</TooltipContent>
      </Tooltip>
    </div>
  );
}
