# HYROX result import contract

This authenticated Edge Function reads existing data. It never starts an Apify
Actor run, creates a paid collection, or writes a race result to the database.
The frontend receives an editable draft and retains the existing save flow.

## Providers and routing

`POST { "action": "status" }` reports:

```json
{
  "providers": [
    {
      "id": "hyresult",
      "label": "Nome ou link · HYRESULT",
      "configured": true,
      "supports": ["name", "url"]
    },
    {
      "id": "apify",
      "label": "Apify · HYROX",
      "configured": true,
      "supports": ["name", "url"]
    }
  ],
  "canStartApify": false
}
```

`configured` reflects server configuration, not a health check or a claim that
an Apify dataset already exists. HYRESULT requires a stable reference-signing
secret: optional `HYROX_REFERENCE_SECRET`, falling back to `APIFY_TOKEN`.
The Apify provider requires `APIFY_TOKEN`. Public/anonymous Supabase keys are
never used as signing secrets. Rotating the selected secret expires outstanding
selections. Existing Supabase session validation and origin restrictions apply
to every provider, including `status`.

| Input | Source |
| --- | --- |
| `search`, `provider: "auto"` or omitted, valid `url` | HYRESULT public result page |
| `search`, `provider: "hyresult"`, valid `url` | HYRESULT public result page |
| `search`, `provider: "auto"` or omitted, `name` | HYRESULT public search and athlete profiles |
| `search`, `provider: "hyresult"`, `name` | HYRESULT public search and athlete profiles |
| `search`, `provider: "apify"`, `url` or `name` | Existing Apify dataset |
| `detail`, `reference` | Provider authenticated inside the signed reference |

An explicit `detail.provider` must match the signed provider or be `"auto"`.
The UI can use each provider's `supports` list to explain which input is useful.
A missing Apify collection returns a message directing the user to paste their
individual official result link. It does not initiate collection or silently
fall back to a different athlete.

## Search and detail

```json
{
  "action": "search",
  "provider": "auto",
  "url": "https://results.hyrox.com/season-8/?content=detail&event=HD_MEETING_TEST&idp=RESULT_TEST"
}
```

HYRESULT URL search returns one reviewed selection in the existing `items` shape,
including `provider`, `reference`, `name`, `event`, `division`, `category`,
`total`, `sourceId`, `sourceUrl`, `dataSourceUrl`, and `eligible`.

`detail` accepts only the signed reference. URL references are bound to the user,
provider, validated official URL and a SHA-256 digest of the returned draft;
they expire after one hour. `detail` fetches the same public page again and
rejects material changes with HTTP 409 so the user can review a new selection.
No per-instance cache or untrusted client draft is used as the saved source.

### Public name search

```json
{ "action": "search", "provider": "auto", "name": "Runner Example" }
```

The function reads the public `https://www.hyresult.com/search?q={name}` route
declared by the site's own `SearchAction`. It parses only the matching
`WebPage`/`ItemList` JSON-LD. Every profile URL comes from that published list;
the function never constructs a slug from a name, executes page scripts, uses
the browser's external search-service credential, or assumes the first hit is
the intended athlete. Matching tolerates accents, token order and prefixes;
exact names are ordered first, and the user still chooses the race.

Up to five listed athlete profiles are fetched. A profile must confirm its
name and slug, and every race must identify that athlete in its literal public
`team` list. Up to thirty result summaries are flattened into the existing
`items` array. Homonymous profiles remain distinguishable by `profileName` and
`profileUrl`; a name match does not prove account ownership. No save occurs.

Name-list items include `id: "hyresult:{idp}"`, `resultId`, `sourceSeason`,
`name`, `event`, `date`, `total`, `division`, `category`, `eligible`,
`dataSourceUrl`, `profileName`, `profileUrl` and the signed `reference`.
`sourceId` and `sourceUrl` remain empty until detail verifies the official
identity. The UI may compare `dataSourceUrl`, or season plus result ID, with an
existing history record; it must not deduplicate by athlete name alone.

Name references use `kind: "name"` and bind the authenticated user to the
public profile, result ID, season and displayed summary. On detail, the function
fetches only that fixed-origin result URL, confirms membership in the published
athlete list, and derives the canonical official detail URL from the published
official identity link. Season, result ID, participants, division, date, total
and rank must agree with the selection. Mismatches return HTTP 409. Splits and
penalties are read fresh from the result's timing cards and badges; auxiliary
profile splits and Roxzone are never imported. Existing URL references continue
using their full-draft digest and remain backward compatible.

Every name response has `partial: true`: the public source is not an exhaustive
official-results index. Limits, skipped/unreadable profiles and the observed
twenty-candidate search cap set `scanTruncated`. An empty search currently omits
`ItemList`, so missing JSON-LD returns an explicit uncertain-coverage message,
not a claim that the athlete has no official results. A source failure does not
silently switch to Apify; Apify is used only when selected explicitly.

The existing draft shape is preserved, with these additional fields:

| Field | Meaning |
| --- | --- |
| `provider: "hyresult"` | Provider actually read |
| `sourceUrl` | Validated user-supplied official URL, or a canonical detail URL derived from verified published official identity after name selection |
| `dataSourceUrl` | Fixed HYRESULT URL actually fetched |
| `sourceId` | `hyrox:{season}:{raceCode}:{resultId}` |
| `officialTotalSeconds` | Published total, without modification |
| `penalties` | Published penalty text, if present |
| `penaltySeconds` | Verified duration or `null` when not ascertainable |
| `penaltyItems` | Labels and seconds parsed from the complete known format |
| `analysisTotalSeconds` | Official total minus verified penalties, or `null` |
| `provenance` | Provider, observed format version and identity verification; name detail also records discovery, profile URL and URL origin |
| `importedAt` | Time the authenticated detail request completed |

The official `total` and all `legs` remain exactly the published values. No
penalty is additionally removed from a split. No adjustment is made for fatigue
or recent training. Missing penalty metadata is not interpreted as a verified
zero penalty. Missing splits remain empty and `canSaveFinal` remains false.
An analytical total never changes the official ranking.

## Public data contract and failure behavior

`hyresult.mjs` recognizes the public serialized prop shapes observed on
2026-12-04. It extracts only JSON arguments from `self.__next_f.push(...)`,
then JSON RSC records. It does not execute scripts, evaluate JavaScript or
resolve RSC component references.

Identity requires both the embedded public result ID and the published HYROX
link. The observed official link includes season, result ID, event prefix and
meeting. `event + "_" + meeting` must equal the user's validated race code.
That link is identity evidence only; the function never requests the dispute
form and never replaces the user's original source URL with it.

Times come only from recognized timing-card props. Histogram bins, cumulative
checkpoint times and auxiliary simulator times are ignored. Conflicting known
cards or identities cause failure. The published total must agree with the
embedded result total and have a positive rank; nonfinisher badges are rejected.
Individual split sums can differ by a few seconds from the published aggregate.
The draft preserves both rather than inventing a reconciliation.

The date currently comes from HYRESULT's `date_start`. It can represent the
start of a multi-day event, so the editable draft asks the athlete to check the
date; it is not a confirmed individual start timestamp.

The public GET uses only `Accept: text/html` and the app's identifying
`User-Agent`. It sends no user JWT, Supabase API key or Apify token. Host and
path are fixed; redirects are rejected. Timeout is 12 seconds, decoded body
limit is 2 MB, and parsing has record, node and depth limits. Format changes,
identity mismatches, unavailable pages and limits return sanitized messages
directing the user to retry or import the official page text.

Name search has one shared 24-second upstream budget and at most six public
GETs: one search page plus five profiles. Each request receives the smaller of
12 seconds and the remaining shared budget. Detail performs one public GET.
Profiles are bounded at 500 literal race rows; the response exposes at most
30 selections. Public requests contain only the app's identifying User-Agent
and HTML Accept header, with no Supabase JWT, API key, Apify token or cookie.

## Verification

```sh
node --test tests/hyrox-hyresult-name.test.mjs tests/hyrox-hyresult.test.mjs tests/hyrox-handler.test.mjs tests/hyrox-normalize.test.mjs
```

Fixtures are reduced anonymous examples of observed public JSON shapes. They
do not contain full copied HTML, account credentials or private athlete data.

The actual public adapter was also exercised on 2026-12-04 against the supplied
São Paulo result `LR3MS4JI4F4DAB` and Rio result `LR3MS4JI420A62`: both returned
all sixteen stages, Roxzone and the published total. Rio returned a verified
180-second penalty and an analytical total of 4,067 seconds while preserving
the official 4,247 seconds and all splits. This is an external format check,
not evidence of an authenticated production deployment or a saved import.

Public name search was also exercised against `Leone William`: the adapter
returned the São Paulo individual and mixed-doubles results and the Rio
pro-doubles result without an Apify request. Opening the Rio selection verified
the profile membership and returned its official identity, published 4,247
seconds, verified 180-second penalty and 4,067-second analytical total. This
was a read-only external-format check, not a production deployment or DB write.
