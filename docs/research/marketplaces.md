# GPU rental price sources: what you can reach without an API key

Researched and tested live with `curl --max-time 30` on **2026-12-07** from a proxied sandbox. Sample responses are in `docs/research/fixtures/<provider>.json`. Each fixture's `_note` says whether its content is live data or copied from the docs.

"CORS" below is what a browser on an arbitrary origin would see. We tested with `Origin: http://localhost:3000` and `Origin: https://example.com`.

## Summary table

| Provider | Endpoint | Auth | CORS (arbitrary origin) | Works without key? | Key fields | Forward / term data? |
|---|---|---|---|---|---|---|
| **Vast.ai** | `GET https://console.vast.ai/api/v0/bundles/?q=<urlencoded JSON>` | None | Partial: `localhost:3000` was reflected (with credentials); `example.com` got no ACAO. Allowlist behaviour is unverified, so plan on a server-side fetch | **Yes** (verified) | `gpu_name`, `num_gpus`, `dph_total`, `min_bid`, `geolocation`, `end_date`, `verification` | No real term prices. `end_date` is the host's maximum rental end date. `discount_rate` / `discounted_dph_total` exist but were 0/None in our samples |
| **RunPod** | `POST https://api.runpod.io/graphql` (`gpuTypes`) | None for `gpuTypes` | No. ACAO only for `*.runpod.io` origins. Use server-side | **Yes** (verified) | `securePrice`, `communityPrice`, `lowestPrice{uninterruptablePrice,minimumBidPrice,stockStatus}`, `threeMonthPrice`, `sixMonthPrice`, `oneYearPrice`, `clusterPrice` | Term fields exist, but without auth they just echo `securePrice` (or null), so they look like placeholders. Spot fields are all `null` |
| **TensorDock** | v0 `marketplace.tensordock.com/api/v0/client/deploy/hostnodes`, v2 `dashboard.tensordock.com/api/v2/*` | n/a | n/a | **No. API shut down.** v2 returns 410 "TensorDock is now Lightning AI"; v0 returns 307 to `/lightning` | none | No |
| **SF Compute** | `GET https://api.sfcompute.com/preview/v2/orderbook/{windows,quote,depth,fills,orders}` | **Bearer token required** (`sk_live_…`, created with the `sf` CLI after signing up) | No. OPTIONS preflight returns 405. Use server-side | **No.** 401 `missing authentication token` (verified) | `instance_sku`, `start_at`, `end_at`, `duration_hours`, `best_bid/best_ask.dollars_per_node_hour`, `allocation_schedule_delta[].node_count`, fills `filled_at` | **Yes, the best source for real forward prices.** A public anonymized order book for future delivery windows (up to 365 days), plus executed fills |
| **Lambda** | `GET https://cloud.lambda.ai/api/v1/instance-types` (legacy host `cloud.lambdalabs.com` also works) | API key required | Preflight returned 200 but with no ACAO header | **No.** 401 `global/invalid-api-key` (verified) | (documented, not verified) `price_cents_per_hour`, `specs.gpus`, `regions_with_capacity_available` | No (on-demand only; reserved is sales-led). The `lambda.ai/pricing` page redirects to `lambda.com`, which this sandbox cannot reach |
| **Prime Intellect** | `GET https://api.primeintellect.ai/api/v1/availability/gpus` and `/gpu-summary` | API key with "Availability → Read" required | No. Preflight returns 405 | **No.** 403 `Not authenticated` (verified). The OpenAPI spec at `/openapi.json` is public | `gpuType`, `gpuCount`, `provider`, `region`, `prices.onDemand`, `isSpot`, `prepaidTime`, `stockStatus` | Maybe: `prepaidTime` hints at prepaid terms. Unverified |
| **Silicon Data** | No public API. We scrape server-rendered HTML: `https://www.silicondata.com/products/silicon-index/<gpu>` and `https://www.silicondata.com/products/forward-curve?gpu=<gpu>` | None for the HTML. The official API is a paid institutional license | No (`cache-control: private`, no ACAO). Use server-side | **Yes, by HTML scraping** (verified). This is fragile, and you should check the ToS | Daily index (`rawValue`, 30-day `points[]`, neo-cloud and hyperscaler segments). Forward table: `term_months`, term rate, implied forward rate | **Yes.** Term-structure and implied-forward rates for H100/A100/B200, neo-cloud only, 0–6 months, daily |

**Bottom line:**
- **Without a key:**
  - Vast.ai gives live marketplace spot and interruptible prices.
  - RunPod gives list prices for secure, community and cluster.
  - Silicon Data's website gives a daily index plus a 0–6 month term/forward curve.
- **Real forward order-book prices** come only from SF Compute, which needs a free-signup bearer token.
- **No browser-direct (CORS) option is reliable.** Fetch every source server-side, for example from a cron job or serverless function, and cache the results.

---

## Normalized record

```
provider               string   "vast" | "runpod" | "sfcompute" | "lambda" | "primeintellect" | "silicondata"
gpu_model              string   canonical: H100 | H200 | B200 | B300 | A100 | L40S | MI300X | ...
gpu_variant            string?  SXM | PCIe | NVL (keep separately; H100 NVL/PCIe price differently from SXM)
gpu_count              int      GPUs in the offer/order
price_per_gpu_hour_usd number
contract_type          enum     spot | interruptible | on_demand | reserved | term | forward | index
term_start             ts?      forwards: delivery start
term_end               ts?      forwards: delivery end
term_duration_hours    number?
region                 string?
observed_at            ts
source_ref             string   offer id / sku / ticker
```

### GPU name normalization (regex, case-insensitive, in this order)

| Pattern | gpu_model | gpu_variant |
|---|---|---|
| `H100.*NVL` | H100 | NVL |
| `H100.*PCIe` | H100 | PCIe |
| `H100` (incl. `H100 SXM`, `H100 80GB HBM3`, `H100 (80 GB SXM5)`, `h100`, `H100_80GB`) | H100 | SXM (default; for PI use the `socket` field) |
| `H200.*NVL` | H200 | NVL |
| `H200` | H200 | SXM |
| `B300` | B300 | |
| `B200` | B200 | |
| `A100.*(PCIe|PCIE)` | A100 | PCIe |
| `A100` (`A100 SXM4`, `A100-SXM4-80GB`) | A100 | SXM (memory: 40 vs 80 GB from `memoryInGb` / `gpu_ram`) |
| `MI300X` | MI300X | |
| `L40S` before `L40` | L40S / L40 | |

---

## Vast.ai (works without a key)

**Endpoint:** `GET https://console.vast.ai/api/v0/bundles/?q=<url-encoded JSON>`

```bash
Q=$(python3 -c 'import urllib.parse,json;print(urllib.parse.quote(json.dumps({"rentable":{"eq":True},"gpu_name":{"eq":"H100 SXM"},"num_gpus":{"eq":8},"type":"on-demand","order":[["dph_total","asc"]],"limit":5})))')
curl -sS --max-time 30 "https://console.vast.ai/api/v0/bundles/?q=$Q"
```

**Query syntax (verified):**
- Each field filter uses one of the operators `{"eq":…}`, `{"gte":…}`, `{"lte":…}`.
- The `gpu_name` values are Vast's own strings: `"H100 SXM"`, `"H100 NVL"`, `"H200"`, `"H200 NVL"`, `"B200"`, `"A100 SXM4"`, `"RTX 4090"`, …
- `"order":[["dph_total","asc"]]` sorts the results.
- `"limit":N` caps the number of offers. Without a `gpu_name` filter, `limit:3000` still returned only 64 offers, so the server appears to cap results; query per GPU.
- `"type":"on-demand"` gives the normal price in `dph_total`.
- `"type":"bid"` gives interruptible offers: `dph_total` is then about equal to `min_bid` (verified: for 8×H100 the cheapest was 16.00 vs 26.67 on-demand).
- `"type":"reserved"` returned the same as on-demand in our test.

**Rate limit:** the response headers show `x-ratelimit-limit: 30`. The time window is not documented (unverified).

**CORS:** a GET with `Origin: http://localhost:3000` got `access-control-allow-origin: http://localhost:3000` with credentials. `Origin: https://example.com` got no ACAO. Treat browser access as unreliable.

**Fields:**
- `id`
- `gpu_name`
- `num_gpus`
- `gpu_ram` (MB)
- `dph_total`: $/hr for the **whole offer**, including storage; this is the number to use.
- `dph_base`
- `min_bid`
- `is_bid`
- `geolocation`: e.g. `"Washington, US"`
- `verification`
- `reliability`
- `end_date`: unix seconds; the host's listing expiry, meaning the maximum rental end.
- `gpu_frac`
- `discount_rate`, `discounted_dph_total`: 0/None in our samples.

**Normalize:**
- `gpu_count = num_gpus`
- `price_per_gpu_hour_usd = dph_total / num_gpus`
- `contract_type = "on_demand"`, or `"interruptible"` when querying `type:"bid"` (use `min_bid / num_gpus` as the floor bid).
- `region` = the country code after the last comma in `geolocation`.
- Ignore `end_date` for forward purposes. It is availability, not a priced term.
- Aggregate per model: take the min, median and p25 of the per-GPU price, filtered to `verification == "verified"` if you want to drop outliers. The per-GPU price differs a lot across hosts; in our samples H100 SXM ranged from $1.73 to $4.44 per GPU-hour.

## RunPod (works without a key for `gpuTypes`)

```bash
curl -sS --max-time 30 https://api.runpod.io/graphql -H 'Content-Type: application/json' \
  -d '{"query":"query { gpuTypes { id displayName memoryInGb securePrice communityPrice secureSpotPrice communitySpotPrice oneMonthPrice threeMonthPrice sixMonthPrice oneYearPrice clusterPrice lowestPrice(input:{gpuCount:1}){minimumBidPrice uninterruptablePrice stockStatus} } }"}'
```

**What we verified:**
- The query works with no `api_key`.
- You can filter to one GPU with `gpuTypes(input:{id:"NVIDIA H100 80GB HBM3"})`.
- `lowestPrice(input:{gpuCount:1, secureCloud:true})` works.
- Introspection is disabled. The field names above were confirmed by trial: valid fields return data, invalid ones return `Cannot query field`.

**Observed values without auth (2026-12-07, H100 SXM):**
- `securePrice` 4.39 and `communityPrice` 2.69
- `secureSpotPrice` and `communitySpotPrice` were `null` for **every** GPU, and so was `minimumBidPrice`.
- `threeMonthPrice` = `sixMonthPrice` = `oneYearPrice` = 4.39, which equals `securePrice`.
- `clusterPrice` 5.268
- `oneWeekPrice` and `oneMonthPrice` were null.

The term fields look like they fall back to the on-demand price when unauthenticated, so do **not** treat them as reserved prices. Whether an authenticated query returns real savings-plan prices is unverified.

**CORS:** ACAO is returned only for `https://www.runpod.io` and `https://console.runpod.io`. The `localhost` origin got none. Use server-side.

**Rate limit:** not documented, and no rate-limit headers were seen.

**Normalize:** one row per `gpuTypes` entry and price kind:
- `securePrice` → `on_demand` (`region = null`, `gpu_count = 1`)
- `communityPrice` → `on_demand` (community cloud)
- spot fields, if non-null → `spot`
- `gpu_model` from `id` / `displayName` using the table above. `"NVIDIA H100 80GB HBM3"` / `"H100 SXM"` → H100 SXM.
- Skip rows where the price is 0 or null.

## TensorDock: dead

```bash
curl -sS --max-time 30 https://dashboard.tensordock.com/api/v2/hostnodes
# 410 {"error":"gone","message":"The TensorDock API has been shut down. TensorDock is now Lightning AI.","url":"https://lightning.ai"}
curl -sS --max-time 30 -D - -o /dev/null https://marketplace.tensordock.com/api/v0/client/deploy/hostnodes
# 307 location: /lightning
```

Drop TensorDock from the dashboard. Lightning AI was not investigated because its host is not allowed from this sandbox.

## SF Compute: forward order book (needs a token)

**Docs:** https://docs.sfcompute.com/preview/orderbook.md

The order book is described as "public, anonymized", but the endpoints **require a Bearer token**. We verified that every orderbook route returns `401 {"error":{"type":"authentication_error","message":"missing authentication token"}}`. All the endpoints are in "public preview" under `/preview/v2/`; `/v2/orderbook/*` returns 404.

**Other details:**
- Response headers include `x-ratelimit-limit: 25`; the window is undocumented.
- CORS preflight (OPTIONS) returns 405, so use server-side.
- To get a token: sign up, install the `sf` CLI, run `sf tokens create --name dash`, then grant it a role with read access to the orderbook. Docs: https://docs.sfcompute.com/preview/using-the-api.md and https://docs.sfcompute.com/preview/tokens.md.
- Whether a brand-new free account with no credits can read the orderbook is **unverified**.

**Endpoints:**
- Timestamps are unix seconds, aligned to whole minutes.
- The `requirements` filter takes `key:value` pairs joined by `;`, e.g. `accelerator:h100;availability_zone:a`, or `instance_sku:<id>`.

```bash
TOKEN=sk_live_...   # required
NOW=$(( $(date +%s)/60*60 )); END=$((NOW+365*86400))
# All windows (SKU x delivery window) with open orders, with best bid/ask -> the forward curve
curl -sS --max-time 30 -H "Authorization: Bearer $TOKEN" \
  "https://api.sfcompute.com/preview/v2/orderbook/windows?requirements=accelerator:h100&range_start_at=$NOW&range_end_at=$END"
# Top of book for one exact window
curl -sS --max-time 30 -H "Authorization: Bearer $TOKEN" \
  "https://api.sfcompute.com/preview/v2/orderbook/quote?requirements=accelerator:h100&start_at=<s>&end_at=<e>"
# Depth (levels) for one window
.../preview/v2/orderbook/depth?requirements=accelerator:h100&start_at=<s>&end_at=<e>&depth=20
# Executed trades for one window (price history)
.../preview/v2/orderbook/fills?requirements=accelerator:h100&start_at=<s>&end_at=<e>&since_at=<t>
# Capacity blocks for sale (purchasable now, up to 2 months ahead)
.../preview/v2/orderbook/orders?requirements=accelerator:h100&side=sell&status=open&allow_partial=false&available_in_full=true&sort_by=price_per_node_hour
# SKU catalog (to resolve sku -> accelerator, GPUs/node, region, zone)
.../v2/skus     # also 401 without a token
```

**Limits:**
- `/windows`: range up to 365 days.
- `/orders`: range up to 30 days, except capacity-block search, which is bounded by the purchase window of 2 months.
- `/quote` and `/depth`: the window's `end_at` must be in the future.

**Fields:**
- `instance_sku`
- `start_at`, `end_at`: the delivery window, half-open `[start,end)`.
- `duration_hours`
- `best_bid` / `best_ask`, each with:
  - `dollars_per_node_hour`: a **string** decimal, e.g. `"17.420000"`
  - `allocation_schedule_delta[]`: segments `{start_at,end_at,node_count}`; the last one is a terminator with `end_at:null, node_count:0`
- `total_bid_order_count`, `total_ask_order_count`
- fills: `filled_at`

**Normalize:**
- **Price is per node-hour.** A node is 8 GPUs per the SKU docs ("8 x H100 80GB HBM3"), but read the GPU count from the SKU properties rather than hard-coding it. `price_per_gpu_hour_usd = parseFloat(dollars_per_node_hour) / gpus_per_node`.
- `gpu_count = node_count * gpus_per_node`, using the first non-terminator segment.
- `contract_type = "forward"` if `start_at` is more than about 1 hour in the future, else `"term"`.
- `term_start = start_at`, `term_end = end_at`, `term_duration_hours = duration_hours`.
- `region` from the SKU's `region` / zone, e.g. `us-west1-a`.
- Keep the bid and the ask as separate rows (side = bid/ask), or store the mid.
- Bucket by tenor for the dashboard: duration ≈ 1 day, 1 week, 1 month, 3 months.

The fixture `sfcompute.json` holds the live 401 response plus **docs-example** bodies. It contains no live market data.

## Lambda (needs a key)

```bash
curl -sS --max-time 30 https://cloud.lambda.ai/api/v1/instance-types            # 401 global/invalid-api-key
curl -sS --max-time 30 -u "$LAMBDA_API_KEY:" https://cloud.lambda.ai/api/v1/instance-types   # documented usage (unverified here)
```

**What we know:**
- An API key is free with a Lambda Cloud account.
- The response shape below is from Lambda's public docs and was not verified live:
  - `data.<instance_type_name>.instance_type.{name, gpu_description, price_cents_per_hour, specs.gpus}`
  - `regions_with_capacity_available[]`

**Normalize:**
- `price_per_gpu_hour_usd = price_cents_per_hour / 100 / specs.gpus`
- `contract_type = "on_demand"`
- `gpu_model` from `gpu_description`, e.g. `"H100 (80 GB SXM5)"` → H100 SXM
- one row per region with capacity, or `region = null` if there is no capacity

Lambda's reserved / 1-Click Cluster term pricing is not in the API (unverified). The public pricing page (`lambda.ai/pricing` → `lambda.com/pricing`) could not be fetched from this sandbox.

## Prime Intellect (needs a key)

```bash
curl -sS --max-time 30 "https://api.primeintellect.ai/api/v1/availability/gpus?gpu_type=H100_80GB&gpu_count=1"   # 403 Not authenticated
curl -sS --max-time 30 -H "Authorization: Bearer $PI_API_KEY" \
  "https://api.primeintellect.ai/api/v1/availability/gpus?gpu_type=H100_80GB&gpu_count=8&page_size=100"           # documented
curl -sS --max-time 30 -H "Authorization: Bearer $PI_API_KEY" https://api.primeintellect.ai/api/v1/availability/gpu-summary
```

**What we know:**
- The OpenAPI spec at `https://api.primeintellect.ai/openapi.json` is public and lists `/availability/{gpus,gpu-summary,clusters,multi-node,multi-node-summary,disks}`, all with Bearer auth.
- PI is an aggregator. Each item has a `provider` field (runpod, …), so expect overlap with RunPod and others.

**Normalize:**
- `price_per_gpu_hour_usd = prices.onDemand / gpuCount`. Confirm with a real key whether the price is per GPU or per instance; this is unverified.
- `contract_type = "spot"` if `isSpot`, `"term"` if `prepaidTime` is set, else `"on_demand"`.
- `region` = `country` / `region`.
- `gpu_model` from `gpuType` (`H100_80GB`) plus `socket`.

`/gpu-summary` returns `{gpuType:{count:{cheapest:{onDemand,communityPrice,spotPrice}}}}`.

## Silicon Data (no public API; the website HTML is scrapeable)

The official API, Bloomberg feed (ticker `SDH100RT`) and full curves are a paid or institutional license; a web search found no public price. The public marketing pages, however, server-render the current data:

1. **Daily spot index:** `https://www.silicondata.com/products/silicon-index/{h100,h200,b200,b300,a100,mi300x}`.
   - The Next.js RSC payload (`self.__next_f.push([1,"…"])` script chunks) holds objects with these keys: `key`, `title`, `unit`, `rawValue`, `change`, `asOf`, `caption`, `chartSrc`, `points:[{date,price}]`.
   - `points` covers 30 daily points.
   - Keys seen: `h100-neo` (SDH100RT, neo-cloud), `h100-hs` (hyperscaler), `h200-neo`, `b200-neo` (SDB200RT), `a100-neo` (SDA100RT), `a100-hs`.
   - Live values on 2026-12-07: H100 neo **3.18**, H100 hyperscaler 7.02, H200 3.66, B200 7.65, A100 1.75.
   - **Caveat:** the FAQ text on the same H100 page says "$2.53 per GPU-hour". That copy is stale or inconsistent, so use `rawValue` / `points`, not the prose.
2. **Term structure and implied forward curve:** `https://www.silicondata.com/products/forward-curve?gpu={h100,a100,b200}`.
   - A screen-reader `<table>` (caption "H100 monthly term and implied forward rates in USD per GPU-hour") has the rows `Term (months) | Term Rate | Implied Forward Rate` for months **0–6**, neo-cloud only, updated daily.
   - H100 on 2026-12-07:
     - 1M term 3.08 / fwd 3.16
     - 3M term 3.23 / fwd 3.23
     - 6M term 3.18 / fwd 2.99
   - The full 36-month curve is behind the license.

```bash
curl -sS --max-time 30 'https://www.silicondata.com/products/forward-curve?gpu=h100' -o fc.html
python3 - fc.html <<'EOF'
import re,html as H,sys
s=open(sys.argv[1]).read(); t=re.search(r'<table.*?</table>',s,re.S).group(0)
for tr in re.findall(r'<tr.*?</tr>',t,re.S):
    print([H.unescape(re.sub('<[^>]+>','',c)).strip() for c in re.findall(r'<t[hd][^>]*>(.*?)</t[hd]>',tr,re.S)])
EOF
# spot index: decode the self.__next_f chunks, then json raw_decode from each '{"key"' that precedes '"points":['
```

**Normalize:**
- `provider = "silicondata"`, `gpu_count = 1`, `region = "global"`.
- **Spot rows:** `contract_type = "index"`, `segment` = neo-cloud or hyperscaler, one row per `points[]` date.
- **Forward rows:**
  - Term rate: `contract_type = "term"`, `term_duration_hours = months*730`, `term_start = asOf`.
  - Implied forward rate: `contract_type = "forward"`, `term_start = asOf + months`, 1-month delivery.

**Risks:**
- Scraping marketing HTML breaks when the site is redesigned.
- `cache-control: private, no-store` and the lack of ACAO mean it must run server-side.
- Check silicondata.com's terms before redistributing the numbers, since this is licensed index data.

## Not done / open items

- Lightning AI (TensorDock's successor), CoreWeave, Nebius, Hyperbolic, Together and other marketplaces were not investigated because their hosts are not reachable from this sandbox.
- SF Compute: check whether a free account token can read `/preview/v2/orderbook/*` and `/v2/skus`.
- RunPod: check whether authenticated `threeMonthPrice` / `sixMonthPrice` / `oneYearPrice` differ from `securePrice`.
- Vast.ai: the meaning of `type:"reserved"` and `discount_rate` (prepaid discounts) needs authenticated or docs confirmation. docs.vast.ai was not consulted in depth.
