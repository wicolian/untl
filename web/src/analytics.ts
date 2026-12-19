/**
 * Product analytics, off unless the build sets VITE_POSTHOG_KEY. Self-hosted
 * builds and tests set nothing, so they load nothing and send nothing.
 *
 * What is sent: page views with ids and link tokens removed from the address,
 * and a few named steps of the happy path with counts, durations and model
 * names. Never prompt text, app content, record values, emails or names.
 * Nobody is identified; session replay and autocapture stay off.
 */
type Props = Record<string, string | number | boolean>;
type Client = { capture: (event: string, props?: Props) => void };

const key = import.meta.env?.VITE_POSTHOG_KEY as string | undefined;
const host =
  (import.meta.env?.VITE_POSTHOG_HOST as string | undefined) || "https://us.i.posthog.com";

let client: Promise<Client | null> | null = null;

/** The address without hash ids, link tokens or query strings. */
export function cleanUrl(href: string): string {
  try {
    const u = new URL(href);
    const path = u.pathname
      .split("/")
      .map((part) => (/^[a-f0-9]{16,}$/i.test(part) || part.length > 40 ? ":id" : part))
      .join("/");
    const first = u.hash.slice(1).split("/")[0];
    const page = /^[a-z-]{1,24}$/.test(first) ? first : first ? ":id" : "";
    return u.origin + path + (page ? "#" + page : "");
  } catch {
    return "";
  }
}

function load(): Promise<Client | null> {
  if (!key) return Promise.resolve(null);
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
        mask_all_text: true,
        mask_all_element_attributes: true,
        save_referrer: false,
        persistence: "memory",
        // Scrub every address- or path-bearing property, wherever PostHog
        // puts it (event, $set, $set_once, session entry properties).
        before_send: (event) => {
          if (!event) return null;
          const scrub = (o: unknown) => {
            if (!o || typeof o !== "object") return;
            const r = o as Record<string, unknown>;
            for (const k of Object.keys(r)) {
              const v = r[k];
              if (typeof v !== "string") continue;
              if (/url|referr|host/i.test(k)) r[k] = cleanUrl(v);
              else if (/pathname|search|hash/i.test(k)) delete r[k];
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
      return posthog as Client;
    })
    .catch(() => null);
  return client;
}

/** Records one named step. A no-op when analytics is off. */
export function track(event: string, props?: Props) {
  if (!key) return;
  void load().then((c) => c?.capture(event, props));
}

/** Page views for the hash routes Studio uses. */
export function trackPages() {
  if (!key) return;
  let last = "";
  const view = () => {
    const url = cleanUrl(location.href);
    if (url === last) return;
    last = url;
    void load().then((c) => c?.capture("$pageview", { $current_url: url }));
  };
  view();
  window.addEventListener("hashchange", view);
}
