/** The Until line: a thin timeline from created, through today, to an end condition. */
export function UntilLine({
  created,
  ends,
  done = false,
  className,
}: {
  created: string;
  ends: string;
  done?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="until" aria-hidden="true">
        <span className="font-mono text-[11px] text-quiet">{created}</span>
        <span className="until-track" />
        <span className={done ? "until-diamond is-done" : "until-diamond"} />
        <span className="until-label">{ends}</span>
      </div>
    </div>
  );
}
