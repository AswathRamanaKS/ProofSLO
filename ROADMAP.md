# ProofSLO: what is left to do, and what comes next

*Pay for what your AI actually delivered.*

Legend: **Built** works today and was tested. **Next** is designed and not built. **Idea** is worth exploring.

---

## 1. Before the demo (the to-do list)

| # | Task | Why it matters |
|---|---|---|
| 1 | **Approve the open invoice in Stripe.** Billing → *Approve payment in Stripe*, Indian test card `4000 0035 6000 0008`, complete 3DS. | The one path not yet seen working: the `invoice.paid` webhook should turn the invoice to *paid* and the buyer back to *active*. |
| 2 | **Reset demo, then Subscribe.** Settings → *Reset demo*, then *Subscribe*. | The locked contract predates the new "bad answer" clause. Re-locking is the only way to switch the correctness check on. Needs a fresh Checkout with the Indian test card. |
| 3 | **Run the whole script once, with a stopwatch.** | Stripe takes 30 to 40 seconds to count usage after *Bill usage*. Know where the pauses are. |
| 4 | **Test *Late correction → credit note*.** | Never run against Stripe yet. Needs a paid invoice first (task 1). |
| 5 | **Test a failed or cancelled payment on purpose.** | The Stripe guide asks for it. The `payment_failed` webhook has fired for real, but there is no button to trigger it. |
| 6 | **Check the phone layout below the fold.** | Only the top of the page was checked at 390px. |
| 7 | **Record a 2 to 3 minute backup video** of the full run. | Insurance against a live Stripe or network problem. |
| 8 | **Rotate the keys after the hackathon** (OpenRouter and Stripe test keys). | They were pasted into a chat. |

**Rescue moves during the pitch:** *Load sample data* on the Overview fills every chart in one click. *Reset demo* is in Settings (the gear icon).

---

## 2. New improvements (what we added since the first version)

### 2.1 The idea got bigger than speed
- **Built:** the product is now framed as *proof of delivery for AI services*. Speed (first-token time) is the first promise; **correctness** is the second.
- **Built: the correctness check.** The contract has a new clause: an empty or cut-off answer is not billed.
  - Both the buyer's own check **and** the provider's log must say the answer failed. One side alone is a dispute, billed normally. This is the same trust rule used for speed.
  - New *Broken answers* traffic scenario, and a *Cut the answer off* switch on the live request.
  - New "Bad answer, not billed" outcome on the Overview, and in the AI explanations.
  - What it deliberately does **not** do: judge whether an answer is *good*. That is subjective, so AI may only flag it for review. Code decides the money.

### 2.2 Money: from USD to INR, and a payment path that works for India
- **Built:** the sample contract and prices are in **INR**. A Stripe account registered in India cannot take USD from non-Indian customers, even in test mode.
- **Built:** Indian cards need the cardholder to approve recurring charges. If Stripe asks, the invoice stays open and the Billing page shows **Approve payment in Stripe**. The `invoice.paid` webhook then updates the app.
- **Built:** an already-open invoice is adopted instead of billing usage twice.
- **Built:** *Finalize* now **waits until Stripe's preview matches our ledger**. Stripe counts meter events asynchronously, and closing early would under-bill.
- **Built:** fixes for a newer Stripe SDK (invoice objects are no longer dicts) and for the billing-cycle reset, pinned to API version `2025-03-31.basil` for that one call.
- **Built:** `fastapi` pinned below 0.165, which crashes at startup.

### 2.3 A much simpler flow (fewer clicks)
| Page | Before | Now |
|---|---|---|
| **Setup** | Extract, Confirm, then a separate Subscribe page | One *Read & lock contract* click, then *Subscribe*. *Subscribe* locks the contract itself if needed. |
| **Traffic** | Count box, two dropdowns, Send, Explain | Pick a situation, click *Send*. The AI summary loads by itself. The live request sits on the same page. |
| **Billing** | Settle, Refresh, Finalize, Late correction | *Bill usage*, then *Charge invoice*. The Stripe comparison updates by itself. |
| **Overview** | none | A **Next step** card says the one thing to do next. *Load sample data* fills every chart. |

### 2.4 The Overview: the money in one bold box, and charts anyone can read
- **Built:** a bold box with **how much the buyer saved** (for example, ₹216 of ₹772 = 28%).
- **Built:** plain-English chart titles with a one-sentence takeaway ("61% were on time. 38 were slow because of the provider...").
- **Built:** donut charts for outcomes and lane mix, with the key figure in the middle; percentage first, count in brackets ("56% (202)").
- **Built:** every chart has a Chart/Table switch, hover tooltips and a legend.
- **Built:** charts stay visible (empty) after a reset.
- **Built:** a validated chart palette (blue, orange, teal, gold, rose, grey), checked with the dataviz palette validator for colour-blind separation in light and dark. The lighter hues fall under 3:1 contrast on white; labels, legends and table views cover that.
- **Built:** expert views (timing scatter, buyer-side delay, removed records, latest decisions) are tucked under *More detail*.

### 2.5 New design
- **Built:** glassmorphic panels over a soft static backdrop; light and dark themes.
- **Built:** one navbar (brand, tabs, gear icon) with a **Settings** dropdown for environment status, theme and Reset demo.
- **Built:** Apple-style continuous corners (`corner-shape: squircle` where the browser supports it); no pill shapes.
- **Built:** a readable typeface (Atkinson Hyperlegible) and a clear blue accent.
- Tried and dropped: an animated Aurora background (React Bits) and indigo and teal accents.

### 2.6 Under the hood
- **Built:** `/api/analytics` feeds all the charts.
- **Built:** the live request has retries, a longer probe wait, and its own fast model (`LIVE_MODEL`) so a normal request is genuinely *Fast*.
- **Built:** the database migrates itself (a new `output_ok` column) without losing data.
- **Built:** 10 unit tests (the temp-database tests never touch the live data).

---

## 3. Next improvements (the roadmap, most valuable first)

### 3.1 Make it work for any AI service
The pipeline already traces any call by request ID: three sources, reconciliation, fixed rules, Stripe meters. What is speed-specific is the *measurement*. Make each contract clause carry its own **metric and threshold**.

| Promise type | Metric | Status |
|---|---|---|
| Chat, voice | Time to first token | **Built** |
| Usable answer | Not empty, not cut off | **Built** (v1) |
| Structured output | Valid JSON or schema, required fields present, right language | **Next**. Same pattern as the empty/cut-off check: mechanical, cheap, objective. |
| Throughput | Tokens per second (Google's latency SLA uses this) | **Next** |
| Long jobs and agents | Total completion time, scaled by expected work (output size, tool calls, reasoning) | **Next**: add output size and tool calls to the learned baseline |
| Async jobs | A deadline, plus progress heartbeats | **Idea** |
| Accuracy | Known-answer probes: ProofSLO sends test prompts with known answers and scores the replies | **Next** (independent, so it can be used in billing if the contract agrees) |
| Subjective quality | An AI judge that **flags** for review, never sets a price | **Idea** (keeps the "AI explains, code decides" rule) |

### 3.2 Real tracing instead of a simulator
- A **drop-in proxy** (customer points its base URL at ProofSLO, which forwards and records) and/or an **OpenTelemetry GenAI exporter** on the provider side.
- Record hashes, sizes and timings, **never raw prompts**. Enterprises will not send those to a third party.
- Probes from several regions, not one.
- Replace the simulated traffic with real traffic; keep the simulator as a demo mode.

### 3.3 Stronger trust
- Sign trace records (a hash chain or signatures), so neither side can edit them later. Terms are already sealed with a SHA-256 hash.
- A **disputes queue**: every disputed request, the AI's suggested cause, a person decides, and a credit note follows.
- **Cancel meter events** before finalization (listed as not built in the README).
- Send meter events **per request**, not once per lane per settlement.
- Optional **human approval step** before locking the contract (it currently locks automatically when every quote checks out).

### 3.4 Billing and payments
- **USD and other currencies** for accounts that can accept them (keep INR for India).
- A way to **trigger a failed payment** on purpose, for the failure test the Stripe guide asks for.
- Tests for webhook signature checks and duplicate events (the code handles duplicates; there is no test).
- Mandate options on the subscription, so recurring Indian-card charges need less approval.

### 3.5 Product surface
- A real **buyer portal**: the buyer logs in, sees their own invoices and the evidence behind them, and can raise a dispute. Today one page plays both roles.
- A second contract preset (voice agent or document processing) to prove it is not just chat.
- A downloadable **evidence report** per invoice.
- Alerts when a provider's speed or answer quality degrades.

### 3.6 Engineering
- Split `App.tsx`/`pages.tsx` further and add front-end tests.
- CI (tests, typecheck, build) and a Dockerfile / deploy script.
- Contrast checks for text over the glass panels, and a full mobile pass.
- Move secrets to a proper secret store.

---

## 4. Pitch notes

**The problem:** an AI API can take eight seconds to start answering, or return nothing usable, and still count as a success. Contracts promise uptime, not speed or correctness. Even Google's latency promise covers only its premium provisioned tier, is measured in tokens per second, and the customer has to submit their own logs to claim a credit ([Google SLA](https://cloud.google.com/vertex-ai/generative-ai/sla)). Azure announced a 99% latency SLA for token generation on its provisioned tier ([Azure announcement](https://azure.microsoft.com/en-us/blog/accelerate-scale-with-azure-openai-service-provisioned-offering/)). Nobody agrees whose clock is right.

**The idea:** ProofSLO traces each call from three places (buyer, provider, independent probe), checks it against what was promised, and Stripe bills what was actually delivered. AI reads the contract and explains; fixed code decides the money.

**Be careful with:**
- Only the Google and Azure facts above were verified. Say "the big clouds", not "everyone".
- The savings figures come from simulated demo traffic. Say so.
- "Who pays?" (AI providers selling to enterprises) is an untested hypothesis.
- Long-running tasks, quality scoring and the tracing proxy are roadmap, not built.

---

## 5. Known limits (honest list)
- Batch traffic, delays and probes are **simulated**. One live request is real (with an AI key). The Stripe side is real.
- The correctness check is **mechanical** (empty or cut-off). It does not judge answer quality.
- Only first-token time and the empty/cut-off check are implemented as promises.
- Meter events are sent once per lane per settlement, not per request.
- *Finalize* resets the subscription's billing cycle to invoice usage immediately: a demo shortcut.
- Indian cards may need the cardholder's approval for each charge in this setup.
- Stripe needs 30 to 40 seconds to count usage.
