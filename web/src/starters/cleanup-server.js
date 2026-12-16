// The reviewer selects a record. Only the frozen source can supply its values.
function handle(input, state, data) {
  const reject = (error) => ({ state, output: { ok: false, error } });
  const sources = Object.values(data).filter(
    (rows) =>
      rows.length &&
      ["id", "field", "current", "proposed"].every((k) =>
        Object.hasOwn(rows[0], k),
      ),
  );
  if (sources.length !== 1) return reject("Attach one set of corrections.");
  if (
    typeof input.id !== "string" ||
    !["approve", "keep"].includes(input.decision)
  )
    return reject("Choose a record and a decision.");
  const matches = sources[0].filter((row) => String(row.id) === input.id);
  if (matches.length !== 1 || matches[0].id == null)
    return reject("Choose an assigned record with a unique ID.");
  const existing = state.decisions || [];
  if (existing.some((d) => d.id === input.id))
    return reject(
      "This record was already reviewed. Reload to see the latest decision.",
    );
  const { field, current, proposed } = matches[0];
  const entry = {
    id: input.id,
    field,
    current,
    proposed,
    decision: input.decision,
  };
  return { state: { decisions: [...existing, entry] }, output: { ok: true } };
}
