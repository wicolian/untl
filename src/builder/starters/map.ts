// Small helpers over the connected map rows. Kept plain so every screen reads
// the real rows from dataset() instead of keeping its own copy.
import type { Row } from "@/lib/untl";

export function text(row: Row, field: string): string {
  if (!field) return "";
  const value = row[field];
  return value === null || value === undefined ? "" : String(value);
}

export function number(row: Row, field: string): number {
  if (!field) return 0;
  const value = row[field];
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function sum(rows: readonly Row[], field: string): number {
  return rows.reduce((total, row) => total + number(row, field), 0);
}

export function average(rows: readonly Row[], field: string): number {
  if (!rows.length) return 0;
  return sum(rows, field) / rows.length;
}

export function groupSum(rows: readonly Row[], by: string, value: string): { label: string; value: number }[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = text(row, by) || "Other";
    totals.set(key, (totals.get(key) ?? 0) + number(row, value));
  }
  return [...totals.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

export function groupCount(rows: readonly Row[], by: string): { label: string; value: number }[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = text(row, by) || "Other";
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  return [...totals.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

export function formatMoney(value: number): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
}

export function matches(row: Row, fields: string[], query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((field) => text(row, field).toLowerCase().includes(q));
}

export function humanize(field: string): string {
  const words = field.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : field;
}
