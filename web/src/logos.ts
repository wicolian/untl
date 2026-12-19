// Official source logos, bundled at build time (never hotlinked).
// simple-icons is CC0-1.0. The files in assets/logos are official vendor
// artwork, each naming its source URL in a comment inside the file.
import siAirtable from "simple-icons/icons/airtable.svg?raw";
import siClickhouse from "simple-icons/icons/clickhouse.svg?raw";
import siDatabricks from "simple-icons/icons/databricks.svg?raw";
import siGithub from "simple-icons/icons/github.svg?raw";
import siGmail from "simple-icons/icons/gmail.svg?raw";
import siGooglebigquery from "simple-icons/icons/googlebigquery.svg?raw";
import siGooglesheets from "simple-icons/icons/googlesheets.svg?raw";
import siHubspot from "simple-icons/icons/hubspot.svg?raw";
import siIntercom from "simple-icons/icons/intercom.svg?raw";
import siJira from "simple-icons/icons/jira.svg?raw";
import siJson from "simple-icons/icons/json.svg?raw";
import siLinear from "simple-icons/icons/linear.svg?raw";
import siMixpanel from "simple-icons/icons/mixpanel.svg?raw";
import siModelcontextprotocol from "simple-icons/icons/modelcontextprotocol.svg?raw";
import siMysql from "simple-icons/icons/mysql.svg?raw";
import siNotion from "simple-icons/icons/notion.svg?raw";
import siOpenapiinitiative from "simple-icons/icons/openapiinitiative.svg?raw";
import siPostgresql from "simple-icons/icons/postgresql.svg?raw";
import siPosthog from "simple-icons/icons/posthog.svg?raw";
import siSnowflake from "simple-icons/icons/snowflake.svg?raw";
import siStripe from "simple-icons/icons/stripe.svg?raw";
import siTrino from "simple-icons/icons/trino.svg?raw";
import siZendesk from "simple-icons/icons/zendesk.svg?raw";
import siZoho from "simple-icons/icons/zoho.svg?raw";

import amplitude from "./assets/logos/amplitude.svg?raw";
import chargebee from "./assets/logos/chargebee.svg?raw";
import fireflies from "./assets/logos/fireflies.svg?raw";
import gong from "./assets/logos/gong.svg?raw";
import motherduck from "./assets/logos/motherduck.svg?raw";
import oracle from "./assets/logos/oracle.svg?raw";
import pipedrive from "./assets/logos/pipedrive.svg?raw";
import redshift from "./assets/logos/redshift.svg?raw";
import salesforce from "./assets/logos/salesforce.svg?raw";
import slack from "./assets/logos/slack.svg?raw";
import sqlserver from "./assets/logos/sqlserver.svg?raw";
import freshworksIco from "./assets/logos/freshworks.ico?url";

export type Logo = {
  /** Inline SVG markup. */
  svg?: string;
  /** An image asset URL (for logos only available as a raster/ico). */
  img?: string;
  /** The brand colour as six hex digits. */
  color?: string;
  /** True when the SVG paths carry no fill and are painted by CSS. */
  mono?: boolean;
  /** A viewBox that crops a wordmark to the brand's own symbol, so every
   *  tile is the same square and carries the same weight. */
  box?: string;
  /** True when the symbol is wider than tall: the tile trims its side padding. */
  wide?: boolean;
};

const simple = (svg: string, color: string): Logo => ({
  svg,
  color,
  mono: true,
});

const asset = (svg: string, color: string, box?: string): Logo => ({
  svg,
  color,
  box,
});

export const LOGOS: Record<string, Logo> = {
  // CRM and support
  hubspot: simple(siHubspot, "FF7A59"),
  salesforce: asset(salesforce, "00A1E0"),
  pipedrive: { svg: pipedrive, color: "192435", mono: true, box: "-1.6 4.6 20.6 20.6" },
  zoho: { ...simple(siZoho, "E42527"), box: "0 6.4 24 11.2", wide: true },
  zendesk: simple(siZendesk, "03363D"),
  intercom: simple(siIntercom, "6AFDEF"),
  freshdesk: { img: freshworksIco },
  linear: simple(siLinear, "5E6AD2"),
  notion: simple(siNotion, "000000"),
  airtable: simple(siAirtable, "18BFFF"),
  // Databases and warehouses
  postgres: simple(siPostgresql, "4169E1"),
  postgresql: simple(siPostgresql, "4169E1"),
  mysql: simple(siMysql, "4479A1"),
  snowflake: simple(siSnowflake, "29B5E8"),
  genie: simple(siDatabricks, "FF3621"),
  databricks: simple(siDatabricks, "FF3621"),
  bigquery: simple(siGooglebigquery, "669DF6"),
  googlebigquery: simple(siGooglebigquery, "669DF6"),
  redshift: asset(redshift, "8C4FFF"),
  sqlserver: asset(sqlserver, "198AB3"),
  oracle: asset(oracle, "C74634", "-0.8 -4.2 35 35"),
  motherduck: asset(motherduck, "FF9538"),
  clickhouse: simple(siClickhouse, "FFCC01"),
  trino: simple(siTrino, "DD00A1"),
  // Files and analytics
  sheets: simple(siGooglesheets, "34A853"),
  json: simple(siJson, "000000"),
  amplitude: { svg: amplitude, color: "1E61F6", mono: true },
  mixpanel: simple(siMixpanel, "7856FF"),
  posthog: simple(siPosthog, "000000"),
  // Payments
  stripe: simple(siStripe, "635BFF"),
  chargebee: asset(chargebee, "FF3300"),
  // Communication
  slack: asset(slack, "4A154B"),
  fireflies: asset(fireflies, "E04A4A", "0 1 22 22"),
  gong: asset(gong, "8039DF"),
  gmail: simple(siGmail, "EA4335"),
  // Anything else
  openapi: simple(siOpenapiinitiative, "6BA539"),
  mcp: simple(siModelcontextprotocol, "000000"),
  // Existing connectors
  jira: simple(siJira, "0052CC"),
  github: simple(siGithub, "181717"),
};

/** WCAG relative luminance of a six-digit hex colour. */
function luminance(hex: string): number {
  const v = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const LIGHT_PANEL = "ffffff";
const DARK_PANEL = "16191f";

/** Contrast decisions for a logo on the light and dark panels. */
export function logoContrast(logo: Logo) {
  if (!logo.color || !logo.mono) return { lightMono: false, darkMono: false };
  const light = contrast(logo.color, LIGHT_PANEL);
  const dark = contrast(logo.color, DARK_PANEL);
  return { lightMono: light < 2.2, darkMono: dark < 2.2 };
}
