import { useMemo, useState } from "react";
import { Check, Download, FileCode2, Layers3 } from "lucide-react";
import { api } from "../api";
import { ExportLayout } from "../LayoutTransfer";
import { portable } from "../ui/portable";
import { reviewAction, unpackSpec } from "../ui/manifest";
import { download, hasServer, skillFile, type SkillSource } from "./files";
import { Modal } from "./Modal";
import type { MenuItem } from "./MoreMenu";

// Save as skill, share as template and download skill JSON, as menu items.
export function useSkillActions(
  app: SkillSource | null,
  refresh?: () => Promise<void>,
) {
  const [sharing, share] = useState(false);
  const [last, remember] = useState("");
  const [saving, mark] = useState(false);
  const [error, fail] = useState("");
  const transfer = useMemo(() => {
    if (!app) return null;
    try {
      const spec = unpackSpec(app.html);
      return spec && reviewAction(spec) === (app.server ?? "").trim()
        ? portable(spec)
        : null;
    } catch {
      return null;
    }
  }, [app?.html, app?.server]);
  const fingerprint = app
    ? app.title + "\u0000" + app.html + "\u0000" + (app.server ?? "")
    : "";
  const saved = !!app && last === fingerprint;
  async function save() {
    if (!app) return;
    mark(true);
    fail("");
    try {
      await api("/api/skills", {
        title: app.title,
        html: app.html,
        ...(hasServer(app) ? { server: app.server } : {}),
        ...(app.steps?.length ? { steps: app.steps } : {}),
        ...(app.aiLimit ? { aiLimit: app.aiLimit } : {}),
      });
      remember(fingerprint);
      await refresh?.();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      mark(false);
    }
  }
  const items: MenuItem[] = app
    ? [
        {
          label: saved ? "Saved as skill" : saving ? "Saving skill…" : "Save as skill",
          icon: saved ? Check : FileCode2,
          disabled: saving || saved || !app.title.trim(),
          onSelect: () => void save(),
        },
        ...(transfer
          ? [
              {
                label: "Share as template",
                icon: Layers3,
                onSelect: () => share(true),
              },
            ]
          : []),
        {
          label: "Download skill file",
          icon: Download,
          onSelect: () => download("untl-skill", skillFile(app)),
        },
      ]
    : [];
  const modal =
    sharing && transfer ? (
      <Modal title="Share template" close={() => share(false)}>
        <ExportLayout
          layout={transfer}
          onCancel={() => share(false)}
          onDownload={() => {
            download("untl-layout", transfer);
            share(false);
          }}
        />
      </Modal>
    ) : null;
  return { items, modal, saved, error, clearError: () => fail("") };
}
