# Recall: voice input and search over calls and Slack

Recall has two parts:

1. **Voice input** in the Studio prompt box and the build chat. Hold the button, speak, and the transcript appears in the box so you can edit it before sending. Nothing is sent on your behalf.
2. **Recall**, a local lexical index over the workspace's call recordings (Fireflies) and Slack message lists. The builder uses it to pull the three most relevant passages into a build, and Studio can query it directly.

## Voice input

The button says "Hold to talk". Press and hold it (mouse, touch, or Space/Enter on the keyboard), speak, then release. While you hold it, the panel shows the recording time. When you release, the text lands at the end of the prompt box and stays there for editing.

Two paths, picked by what the owner configured:

- **Server voice (configured).** When this server has a voice service set up (`UNTL_VOICE_KEY`, or `UNTL_VOICE_AVAILABLE=1` on a hosted deployment), the clip goes to the existing `/api/voice` route. That route is signed in, rate limited and checks the clip type and size. The existing ElevenLabs scribe_v3 transcription turns it into text. The sound is never stored or logged.
- **Browser fallback (not configured).** When the server has no voice service, the button uses the browser's own speech recognition (`SpeechRecognition` / `webkitSpeechRecognition`). The panel says: "Uses this browser's speech recognition. Audio is not sent to Untl." If the browser has no speech recognition either, the button is not shown.

Audio is never sent anywhere the owner has not configured: no server call is made unless the server voice path is on, and the browser path is the browser's own feature.

## What is indexed

Recall reads only saved lists whose provider is `fireflies` (call recordings) or `slack` (channel messages), and only the fields the owner approved when saving the list.

| Source | Fields indexed | Passage parts |
|---|---|---|
| Fireflies calls | `title`, `date`, `summary`, `action_items`, `transcript_excerpt`, `participants`, `keywords`, `url` | summary, action items, transcript, keywords |
| Slack messages | `channel`, `author`, `date`, `text`, `permalink` | message |

Each record is split into passages of at most 1,000 characters on line or word boundaries. Every passage keeps:

- `label` (for example `Call: Acme renewal` or `Slack #sales: Ana`)
- `date` and `dateLabel` (for example `12 Dec 2026`)
- `source` (`call` or `message`), `part`
- `link`: the record's own link (`url` for calls, `permalink` for messages), HTTPS only
- `dataset`: `{id, name}` of the list it came from
- `recordKey`: the list's unique key value for that record

### What is never indexed

- **Source credentials.** The Fireflies API key and Slack bot token stay in the encrypted connections table and are never read by the index. Any field whose name looks like a credential (`key`, `token`, `api_key`, `secret`, `password`, `authorization`, `credential`, `cookie`, `*_token`, `*_secret`, `*_key`) is skipped when passages are built, even if a list contains such a field.
- **Unapproved fields.** Rows only hold the fields the owner chose at save time.

## How it ranks

A small in-house BM25 implementation in Rust (`src/recall.rs`), with k1 = 1.2 and b = 0.75. Text is lowercased and split into alphanumeric terms. Per-passage term counts are stored in SQLite (`recall_docs`, `recall_terms`), and a query scores only the passages that share a term with the query. A passage's searchable text includes its label, date label and body, so a search for a call title, a person or a channel finds its passages.

## Workspace scope and roles

- Every index row carries the workspace id, and every query reads only rows for the workspace the session acts on (`api::owner`, which resolves a member to the shared workspace).
- Owners, builders and viewers may call `POST /api/recall`. Viewers can search, and results come only from the lists in the workspace they are acting on. Another workspace's calls and Slack messages never appear. A viewer who switches to their own workspace sees only that workspace's lists.
- The route is read only. It changes nothing in the workspace.

## API

`POST /api/recall`

Request:

```json
{"q": "pricing discount", "limit": 5}
```

`q` is required and trimmed; up to 500 characters and 32 distinct terms. `limit` is optional, 1 to 20, default 5. Unknown fields are refused.

Response:

```json
{
  "passages": [
    {
      "id": "list-id:m1:summary:0",
      "source": "call",
      "label": "Call: Acme renewal",
      "title": "Acme renewal",
      "date": "2026-12-12T10:00:00Z",
      "dateLabel": "12 Dec 2026",
      "part": "summary",
      "link": "https://app.fireflies.ai/view/m1",
      "text": "Bo asked for a 2 year term and an annual pricing discount.",
      "dataset": {"id": "list-id", "name": "calls"},
      "recordKey": "m1",
      "score": 4.3125
    }
  ],
  "count": 1
}
```

Plain errors:

| Case | Status | Message |
|---|---|---|
| Empty or whitespace query | 400 | `Type something to search for.` |
| Query over 500 characters | 400 | `Keep the search under 500 characters.` |
| Unknown field or wrong shape | 422 | `Invalid request. Check the fields and try again.` |
| Query with no alphanumeric terms | 200 | `{"passages": [], "count": 0}` |

## Re-indexing and limits

- The index is rebuilt for a workspace when a list is saved, refreshed or removed.
- On query, a cheap signature of the workspace's lists (ids and body sizes) is checked; if it differs from the last build, the workspace is re-indexed first. This also covers lists saved before Recall existed.
- Each workspace's index is capped at 1,500 passages and 80,000 (passage, term) rows. Passages past the cap are not indexed; the cap is recorded in `recall_meta`.

## In the builder

When a build starts, the builder searches the workspace's index with the request text and pulls up to 3 passages into the prompt under `RELEVANT PASSAGES FROM THIS WORKSPACE'S CALLS AND SLACK`, marked as data and not instructions. Each passage carries its label, date, part, text and source link, so the builder can say for example "the prospect asked for X on the 12 Dec call".

The same passages appear as cited steps in the build chat ("Cited Call: Acme renewal (12 Dec 2026): ..."), with the source record link on each step. The builder only reads the workspace's own index, so a build never sees another workspace's calls or Slack messages.
