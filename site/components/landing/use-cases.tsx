import { ArrowUpRight } from "@/components/icons";
import { DEMO } from "@/lib/links";

const tiles = [
  {
    key: "sales-poc",
    title: "Sales POC",
    line: "A working proof of concept by the next call, scoped to the prospect and ended when the deal closes.",
    img: "/shots/starter-sales-poc.webp",
    alt: "Sales POC starter app on sample account data",
    feature: true,
  },
  {
    key: "approval",
    title: "Approval flow",
    line: "Submit, review and decide in one place.",
    img: "/shots/starter-poc-approval.webp",
    alt: "Approval flow starter app showing a request and its decision",
  },
  {
    key: "integration",
    title: "Integration preview",
    line: "Show a live read before the integration is built.",
    img: "/shots/starter-poc-integration.webp",
    alt: "Integration preview starter app showing connected records",
  },
  {
    key: "buildathon",
    title: "Buildathon portal",
    line: "Applications, submissions and judging for the event.",
    img: "/shots/starter-buildathon.webp",
    alt: "Buildathon portal starter app showing the organizer view",
  },
  {
    key: "partner",
    title: "Partner portal",
    line: "Each partner signs in and sees only their own rows.",
    table: true,
  },
  {
    key: "ops",
    title: "Ops console",
    line: "One place for the team to run the job while it lasts.",
    img: "/shots/starter-admin-console.webp",
    alt: "Ops console starter app showing a table of records",
  },
];

function PartnerTable() {
  const rows = [
    ["Kestrel Labs", "Live", "Jan 30"],
    ["Harbor & Co", "Review", "Feb 6"],
    ["Quill", "Live", "Feb 13"],
  ];
  return (
    <div className="uc-table" aria-hidden="true">
      <div className="uc-table-row t-mono">
        <span>Partner</span>
        <span>Stage</span>
        <span>Ends</span>
      </div>
      {rows.map((r) => (
        <div key={r[0]} className="uc-table-row">
          <span className="font-medium text-ink">{r[0]}</span>
          <span className="text-body">{r[1]}</span>
          <span className="font-mono text-until">{r[2]}</span>
        </div>
      ))}
    </div>
  );
}

export function UseCases() {
  return (
    <div className="bento">
      {tiles.map((t) => (
        <a key={t.key} href={DEMO} className={`uc-tile${t.feature ? " uc-tile-feature" : ""}`}>
          {t.table ? (
            <PartnerTable />
          ) : (
            <div className="uc-media">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={t.img} alt={t.alt} width={560} height={350} loading="lazy" decoding="async" />
            </div>
          )}
          <div className="uc-body">
            <div>
              <h3 className="t-title text-ink">{t.title}</h3>
              <p className="t-small mt-1 text-body">{t.line}</p>
            </div>
            <ArrowUpRight className="uc-arrow size-4" />
          </div>
        </a>
      ))}
    </div>
  );
}
