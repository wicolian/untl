/**
 * Site analytics, off unless the build sets NEXT_PUBLIC_POSTHOG_KEY. A build
 * without the key loads nothing and sends nothing.
 *
 * Same privacy rules as Studio (web/src/analytics.ts): memory persistence, no
 * cookies kept, no autocapture, no session recording, no surveys, no remote
 * config scripts, nobody identified. Every address property is cut to the
 * path before an event leaves the browser.
 *
 * Events: docs_viewed { path } and cta_clicked { cta }.
 */
type Props = Record<string, string | number | boolean>;
type Client = { capture: (event: string, props?: Props) => void };

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";

let client: Promise<Client | null> | null = null;

/** The path only: no origin, query or hash, with long ids replaced. */
export function cleanPath(href: string): string {
  try {
    const u = new URL(href, "https://untl.fyi");
    return u.pathname
      .split("/")
      .map((part) => (/^[a-f0-9]{16,}$/i.test(part) || part.length > 40 ? ":id" : part))
      .join("/");
  } catch {
    return "";
  }
}

function load(): Promise<Client | null> {
  if (!key || typeof window === "undefined") return Promise.resolve(null);
  client ??= import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(key, {
        api_host: host,
        person_profiles: "identified_only",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        mask_all_text: true,
        mask_all_element_attributes: true,
        save_referrer: false,
        persistence: "memory",
        // Cut every address-bearing property to the path, wherever PostHog
        // puts it (event, $set, $set_once). Host names are dropped.
        before_send: (event) => {
          if (!event) return null;
          const scrub = (o: unknown) => {
            if (!o || typeof o !== "object") return;
            const r = o as Record<string, unknown>;
            for (const k of Object.keys(r)) {
              const v = r[k];
              if (typeof v !== "string") continue;
              if (/host/i.test(k)) delete r[k];
              else if (/url|referr/i.test(k)) r[k] = cleanPath(v);
              else if (/search|hash/i.test(k)) delete r[k];
            }
          };
          const e = event as unknown as Record<string, unknown>;
          scrub(e.properties);
          scrub(e.$set);
          scrub(e.$set_once);
          const p = e.properties as Record<string, unknown> | undefined;
          scrub(p?.$set);
          scrub(p?.$set_once);
          return event;
        },
      });
      return posthog as unknown as Client;
    })
    .catch(() => null);
  return client;
}

/** Records one named event. A no-op when analytics is off. */
export function track(event: "docs_viewed" | "cta_clicked", props?: Props) {
  if (!key) return;
  void load().then((c) => c?.capture(event, props));
}

export const analyticsOn = Boolean(key);
