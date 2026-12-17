import {
  checkTheme,
  checkBlocks,
  bindSpec,
  parseSpec,
  type Spec,
} from "./manifest";
import type { Dataset } from "../v2types";

export type Layout = {
  format: "untl/layout-v1";
  blocks: Spec["blocks"];
  theme: Spec["theme"];
  roles: ("key" | "label" | "key-label" | "detail")[];
};

type Role = Layout["roles"][number];
const ROLES = ["key", "label", "key-label", "detail"] as const;
const LAYOUT_KEYS = ["format", "blocks", "theme", "roles"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isKeyRole(role: Role): boolean {
  return role === "key" || role === "key-label";
}

function isLabelRole(role: Role): boolean {
  return role === "label" || role === "key-label";
}

function checkRoles(value: unknown): Role[] {
  if (!Array.isArray(value)) throw new Error("roles must be an array");
  if (value.length < 1 || value.length > 8)
    throw new Error("roles must have 1 to 8 entries");
  const out: Role[] = [];
  let keys = 0;
  let labels = 0;
  for (let i = 0; i < value.length; i++) {
    const r = value[i];
    if (typeof r !== "string" || !(ROLES as readonly string[]).includes(r)) {
      throw new Error(`roles[${i}] must be one of ${ROLES.join(", ")}`);
    }
    const role = r as Role;
    if (isKeyRole(role)) keys++;
    if (isLabelRole(role)) labels++;
    out.push(role);
  }
  if (keys !== 1) throw new Error("roles must name exactly one key field");
  if (labels !== 1) throw new Error("roles must name exactly one label field");
  return out;
}

export function parseLayout(value: unknown): Layout {
  if (!isPlainObject(value)) throw new Error("layout must be a plain object");
  const keys = Object.keys(value);
  if (
    keys.length !== LAYOUT_KEYS.length ||
    !LAYOUT_KEYS.every((k) => Object.hasOwn(value, k))
  )
    throw Error(
      "Use a layout with only its format, blocks, theme and field roles.",
    );
  if (value.format !== "untl/layout-v1")
    throw new Error('format must be "untl/layout-v1"');
  const roles = checkRoles(value.roles);
  return {
    format: "untl/layout-v1",
    blocks: checkBlocks(value.blocks),
    theme: checkTheme(value.theme),
    roles,
  };
}
export function portable(spec: Spec): Layout {
  const s = parseSpec(spec);
  const roles: Role[] = s.fields.map((f) => {
    if (f === s.key && f === s.label) return "key-label";
    if (f === s.key) return "key";
    if (f === s.label) return "label";
    return "detail";
  });
  return {
    format: "untl/layout-v1",
    blocks: [...s.blocks],
    theme: s.theme,
    roles,
  };
}

export function bindLayout(
  layout: Layout,
  dataset: Dataset,
  fields: string[],
  title: string,
): Spec {
  const checked = parseLayout(layout);
  if (
    fields.length !== checked.roles.length ||
    new Set(fields).size !== fields.length ||
    fields.some((f) => !dataset.fields.includes(f))
  )
    throw Error("Choose a different field from your dataset for each role.");
  let keyField = "";
  let labelField = "";
  for (let i = 0; i < checked.roles.length; i++) {
    if (isKeyRole(checked.roles[i])) keyField = fields[i];
    if (isLabelRole(checked.roles[i])) labelField = fields[i];
  }
  const withReview = checked.blocks.includes("review");
  if (withReview) {
    if (typeof dataset.key !== "string" || dataset.key.length === 0)
      throw new Error("Select a dataset with a unique key to review records.");
    if (keyField !== dataset.key)
      throw new Error("Use the unique key from your dataset.");
  }
  const spec = parseSpec({
    version: "untl/ui-v1",
    title,
    subtitle: withReview
      ? "Approve or decline each record."
      : "Explore the selected records.",
    source: dataset.name,
    key: keyField,
    label: labelField,
    fields: [...fields],
    blocks: [...checked.blocks],
    theme: checked.theme,
  });
  bindSpec(spec, { data: { [dataset.name]: dataset.rows }, links: [] });
  return spec;
}
