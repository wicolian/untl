// Made by Untl from src/untl.json and the app's code. Edits here are replaced on the next save.
import { readTable, useTable, type TableRow } from "@/lib/untl";

/** One row of the app table block_edits. */
export type BlockEditsRow = TableRow & {
  readonly "block": string;
  readonly "change": string;
  readonly "saved_at": string;
  readonly "x": number;
  readonly "y": number;
  readonly "z": number;
};
export const readBlockEdits = () => readTable<BlockEditsRow>("block_edits");
export const useBlockEdits = () => useTable<BlockEditsRow>("block_edits");
