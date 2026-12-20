import type { ReactNode } from "react";
import { KitIcon } from "./hairline/icons";
import { NumberRoll } from "./hairline/number-roll";

// The canvas keeps pointer control everywhere except the pause button.
export function GameHUD({ score, lives, level, pause }: {
  score: number;
  lives?: number;
  level?: ReactNode;
  pause?: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-center gap-2">
      <div className="flex max-w-full flex-wrap items-center gap-3 rounded-xl border bg-card/95 px-4 py-2 text-sm font-medium shadow-sm">
        <span className="flex items-center gap-2 text-card-foreground">
          <KitIcon name="trophy" label="Score" /><NumberRoll value={score} />
        </span>
        {lives != null && <span className="flex items-center gap-1 text-card-foreground">
          <KitIcon name="heart" className="text-destructive" label="Lives left" />{lives}
        </span>}
        {level != null && <span className="break-words text-muted-foreground">{level}</span>}
      </div>
      {pause && <div className="pointer-events-auto ml-auto">{pause}</div>}
    </div>
  );
}
