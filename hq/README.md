# HQ app

A small static phone app (no build step) at `/hq/`. It ships with **no personal data**.
The real content lives in the private data repository, in `data/hq.json`.
`/hq/?demo=1` loads fake sample data and never syncs.

- Offline-first: data is cached in `localStorage` (`hq.data.v1`) and synced through the GitHub contents API.
- GitHub key: HQ uses its own key if one was pasted in More → Sync (`hq.sync.v1`), otherwise the key already saved by the Nutrition app (`nutrition.sync.v1`) or the Clients app (`crm.sync.v1`) on the same origin.
- Sync: GET the file, merge **per record** (newest `updatedAt` wins), PUT with the file's `sha`, retry on 409/422.

## Updating `hq.json` from another Claude session (via git)

1. Pull the data repository first.
2. Edit records in place, or add new ones. **Set `updatedAt` to the current time (ISO 8601, UTC) on every record you add or change**, otherwise the phone's copy wins the merge.
3. Never remove a record to delete it: set `"deleted": true` and a new `updatedAt`. Removed records come back from the phone.
4. Keep `id`s stable. Never reuse an id for something else.
5. Text fields support `**bold**` only. No HTML.
6. Commit and push. The app picks the change up on its next sync (on open, or when it comes back to the foreground).

## Schema (version 1)

```jsonc
{
  "app": "hq",
  "schema": 1,
  "updatedAt": "ISO time",

  // single records (whole record, newest updatedAt wins)
  "money": { "rule": "text", "saved": 0, "currency": "MAD", "updatedAt": "" },
  "settings": {
    "homeCounters": [ { "kind": "pitch", "label": "Pitches sent", "target": 30, "area": "growth" } ],
    "monthLeadDays": 3,          // in the last N days of a month, Today counts toward next month
    "updatedAt": ""
  },

  // collections: arrays of records, each with a unique "id", "updatedAt", optional "deleted": true
  "areas":      [ { "id": "study", "title": "", "sub": "", "status": "chip text", "tone": "ok|warn|idea|risk", "facts": ["text"], "order": 1 } ],
  "milestones": [ { "id": "ex1", "area": "study", "title": "", "done": false, "doneAt": "", "order": 1 } ],
  "counters":   [ { "id": "c-pitch-2027-01", "area": "growth", "label": "", "target": 30, "n": 0, "kind": "pitch", "month": "2027-01", "order": 1 } ],
  "plan":       [ { "id": "2027-01-04", "date": "2027-01-04", "tag": "theme of the day",
                    "items": [ { "time": "7:30", "text": "Gym", "done": false } ] } ],
  "deadlines":  [ { "id": "dl-x", "date": "2027-01-14", "time": "", "kind": "exam|masters|money|admin|client|other", "title": "", "note": "", "done": false } ],
  "owed":       [ { "id": "ow-x", "who": "", "amount": 0, "due": "", "note": "", "settled": false, "order": 1 } ],   // owed to me
  "owe":        [ { "id": "oe-x", "who": "", "amount": 0, "due": "", "note": "", "settled": false, "order": 1 } ],   // I owe
  "purchases":  [ { "id": "pp-x", "title": "", "target": 0, "when": "", "ms": "milestone id (optional)", "done": false, "order": 1 } ],
  "waiting":    [ { "id": "wt-1", "text": "**Who**: what", "done": false, "order": 1 } ],
  "first":      [ { "id": "fi-1", "text": "", "done": false, "order": 1 } ]
}
```

Notes:

- **Home counters**: Today shows, for each `settings.homeCounters` entry, the counter with id `c-<kind>-<YYYY-MM>` for the home month. It is created the first time it is tapped.
- **Purchase path**: `money.saved` fills the goals in `order`. A goal with `ms` is done when that milestone is done; otherwise its own `done` is used.
- **Week plan** (for the Sunday planner): one `plan` record per day, `id` = the date. Write the 7 days of the coming week; to replace a day, rewrite its `items` and bump `updatedAt`. Old days can stay or be marked `deleted`.
- **Deadlines**: Today shows the next 5 that are not done, from 14 days ago onwards (late ones first).

## Reading the other apps (read only)

HQ never writes to another app's file. When it syncs (at most every 2 minutes) it also GETs, from the same private repo with the same key:

| File | Used for |
|---|---|
| `data/training.json` | `sessions[].date` (minus `deleted` ids): the "Training sessions" home counter and Today's training line |
| `data/crm.json` | `pitches[].date` (not `deleted`): the "Pitches sent" counter; open `leads[].nextFollowUp`: follow-ups due |
| `data/nutrition.json` | `food[]` (`d`, `kcal`, `p`): today's calories and protein |

It also reads the same-origin localStorage keys `training.v1`, `crm.data.v1` and `fuelweek.v1` when they exist, and uses whichever copy is newer. A trimmed copy is cached in `hq.apps.v1`. Home counter shown = what the app logged that month + what was added by hand in HQ (`counters[].n` stays the hand-added part).

`settings.countFrom` (optional) maps a month to the day its app counts start, e.g. `{"2027-01":"2026-12-28"}`. Without it, a month counts from its first lead day (`monthLeadDays`).
