function handle(input, state, data) {
  const bad = (msg) => ({ state, output: { ok: false, error: msg } });

  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return bad("Input must be a plain object");
  }
  const inKeys = Object.keys(input).sort();
  if (inKeys.length !== 3 || inKeys.join(",") !== "id,quantity,round") {
    return bad("Input must contain exactly id, round and quantity");
  }
  if (typeof input.id !== "string" || input.id.length === 0) {
    return bad("id must be a non-empty string");
  }
  if (input.round !== 1 && input.round !== 2) {
    return bad("round must be 1 or 2");
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 99999999) {
    return bad("quantity must be an integer between 0 and 99999999");
  }

  if (state === null || typeof state !== "object" || Array.isArray(state)) {
    return bad("State must be a plain object");
  }
  const stKeys = Object.keys(state);
  if (stKeys.length > 1 || (stKeys.length === 1 && stKeys[0] !== "counts")) {
    return bad("State contains unknown fields");
  }
  let counts = state.counts === undefined ? [] : state.counts;
  if (!Array.isArray(counts)) return bad("State counts must be an array");

  const validEntry = (e) =>
    e !== null && typeof e === "object" && !Array.isArray(e) &&
    Object.keys(e).length === 4 &&
    typeof e.id === "string" &&
    Number.isInteger(e.count) && e.count >= 0 && e.count <= 99999999 &&
    typeof e.mismatch === "boolean" &&
    (e.recount === null || (Number.isInteger(e.recount) && e.recount >= 0 && e.recount <= 99999999));

  const seen = new Set();
  for (const e of counts) {
    if (!validEntry(e)) return bad("State counts contains an invalid entry");
    if (seen.has(e.id)) return bad("State counts contains a duplicate id");
    seen.add(e.id);
  }

  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return bad("Data must be a plain object");
  }
  if (Object.keys(data).length !== 1 || !Array.isArray(data.Inventory)) {
    return bad("Data must contain only the Inventory array");
  }
  const inventory = data.Inventory;
  const row = inventory.find((r) =>
    r !== null && typeof r === "object" && !Array.isArray(r) &&
    Object.keys(r).length === 4 &&
    r.id === input.id &&
    typeof r.item === "string" &&
    typeof r.site === "string" &&
    Number.isInteger(r.expected)
  );
  if (!row) return bad("Unknown id");

  let newCounts;
  let recountNeeded;

  if (input.round === 1) {
    if (seen.has(input.id)) return bad("Duplicate first count for this id");
    recountNeeded = input.quantity !== row.expected;
    newCounts = counts.concat([
      { id: input.id, count: input.quantity, mismatch: recountNeeded, recount: null },
    ]);
  } else {
    const idx = counts.findIndex((e) => e.id === input.id);
    if (idx === -1) return bad("No first count for this id");
    const entry = counts[idx];
    if (!entry.mismatch) return bad("Recount not needed for this id");
    if (entry.recount !== null) return bad("Recount already recorded for this id");
    recountNeeded = false;
    newCounts = counts.slice();
    newCounts[idx] = { id: entry.id, count: entry.count, mismatch: entry.mismatch, recount: input.quantity };
  }

  const counted = new Set(newCounts.map((e) => e.id));
  const missingFirst = inventory.filter((r) => !counted.has(r.id)).length;
  const awaitingRecount = newCounts.filter((e) => e.mismatch && e.recount === null).length;

  return {
    state: { counts: newCounts },
    output: { ok: true, recountNeeded, remaining: missingFirst + awaitingRecount },
  };
}
