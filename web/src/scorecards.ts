// Pure suppression rule for cross-company scorecard cohorts (design only).
// A cohort is published only when it has at least minGroupSize companies and
// no single company contributes more than maxShare of the cohort.
export type Cohort = { key: string; companies: number; largestShare: number; value: number };

export function publishCohorts(
  cohorts: Cohort[],
  minGroupSize = 10,
  maxShare = 0.4,
): { published: Cohort[]; suppressed: number } {
  if (!Number.isInteger(minGroupSize) || minGroupSize < 2) throw new Error("minGroupSize must be an integer of at least 2");
  if (!(maxShare > 0 && maxShare < 1)) throw new Error("maxShare must be between 0 and 1");
  const published = cohorts.filter(
    (c) =>
      Number.isInteger(c.companies) &&
      c.companies >= minGroupSize &&
      Number.isFinite(c.largestShare) &&
      c.largestShare >= 0 &&
      c.largestShare <= maxShare,
  );
  return { published, suppressed: cohorts.length - published.length };
}
