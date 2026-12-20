# Stand-ins

A stand-in is an app kind for covering a broken or missing tool. You say what
gap it fills, where it plugs in, when it ends, and how to judge whether it was
good enough. Then it runs like any other app on your workspace data.

A stand-in has four parts:

| Part | What it answers |
|---|---|
| Gap | What it covers. The broken or missing tool, and the work that is waiting on it. |
| Slot | Where it plugs in: a GitHub check, a Slack channel, a webhook URL. |
| Until | When it ends: a date, or until the tool is back (for example until a status page returns healthy, or a URL returns 200). |
| Scorecard | What it did, what it cost, whether it was good enough. |

## The Code review stand-in

The built-in example template is the Code review stand-in. It appears in the
Gallery for every workspace, ready to open as a draft.

- Gap: the paid code reviewer is down and pull requests are waiting for a
  review comment.
- Slot: a GitHub check, for example `github:<owner>/<repo>:review`.
- Until: a date, or until GitHub reports the tool is back.
- Scorecard: runs, matched, cost and verdict.

It uses only the GitHub tools that already exist:

- The `github.pulls` feed fills open pull requests into the app.
- The review step reads one pull request with `github.pull` (plus your notes)
  and returns a verdict (`approve` or `request_changes`), a one-line summary
  and a comment.
- The `post_review` action posts the review comment on the pull request with
  `github.review`. It always waits for your confirm.

No new GitHub permission is added. If the workspace has not connected GitHub,
the app says so and the feed stays empty until it does.

## Opening and running it

1. Open the Gallery and pick the Code review stand-in.
2. Click Open as draft. It opens in Studio with the feed, the step and the
   action already declared.
3. Publish the app from Studio and connect GitHub. The feed fills every two
   minutes.
4. Review a pull request, check the verdict, then post the review comment.
5. When the tool is back or the date passes, close the app and keep its
   reviews table as the scorecard.

The stand-in runtime in `src/standins.rs` tracks the same shape for stand-ins
that report runs through the event API: an active stand-in per slot, a score
(runs, matched, compared, cost, tokens), a deadline and a goal, recovery
checks for GitHub slots, and a handback receipt when it retires. The template
gallery and that runtime share the vocabulary: gap, slot, until, scorecard.
