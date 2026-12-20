// Made by Untl from src/untl.json and the app's code. Edits here are replaced on the next save.
import { call, type ActionOptions } from "@/lib/untl";

/** Break block on Auroral Basin. Runs on the server. Writes: block_edits. Who: anyone. */
export function breakBlock<O = unknown>(input: Record<string, unknown> = {}, options?: ActionOptions): Promise<O> {
  return call<O>("break_block", input, options);
}

/** Place block on Auroral Basin. Runs on the server. Writes: block_edits. Who: anyone. */
export function placeBlock<O = unknown>(input: Record<string, unknown> = {}, options?: ActionOptions): Promise<O> {
  return call<O>("place_block", input, options);
}
