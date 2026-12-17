// Parse a datetime-local input value in local time. Safari has treated some
// ISO strings without an offset as UTC, so read the parts ourselves.
export function parseLocalInput(value: string): number {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(
      value.trim(),
    );
  if (!match) {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  const [, year, month, day, hour, minute, second, ms] = match;
  return new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second || 0),
    Number((ms || "0").padEnd(3, "0")),
  ).getTime();
}
