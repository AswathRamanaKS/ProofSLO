# Hackathon plan: the product side

How to make ProofSLO win *Make it Count* (Stripe × The Product Folks, Usage-Based track). This file is about **what we build, fix, show and rehearse**. The story and the pitch are in [HACKATHON_MARKETING.md](HACKATHON_MARKETING.md). What is left overall is in [ROADMAP.md](ROADMAP.md).

> **Check the real rubric.** The four criteria below come from our own `PLAN.md`. Before demo day, ask the organizers for the official scoring sheet and map it again. If it differs, this file's priorities change.

---

## 1. The scoring map

| Criterion (from PLAN.md) | What we can show today | Gap | Action |
|---|---|---|---|
| **AI is core** | AI reads the contract into rules, and every rule quotes its clause (checked by code). A learned baseline sets fair limits per prompt size. AI explains batches and invoices. | A judge may say "the AI is just reading a PDF". | Show the **live edit**: change `1,000` to `800` ms in the contract, click *Read again*, watch the rules change with their quotes. Show the baseline chart (*How "fast" is judged*). Say plainly that AI never decides money. |
| **Stripe does real work** | Billing Meters (one per lane), metered Prices, Checkout (subscription), invoice preview, finalize and pay, credit notes, webhooks. | Judges can't see Stripe from our UI alone. | Keep the **Stripe Dashboard open in a second tab** during the demo: the meter, the customer, the invoice, the credit note. |
| **End to end** | Sign up, send traffic, bill, charge, correct. | The charge step is not yet confirmed working: Indian cards need cardholder approval (see ROADMAP task 1). | Fix and rehearse **first**. Nothing else matters if the payment step stalls on stage. |
| **Trust mechanism** | Quotes verified against the contract. Terms and baseline sealed by a hash. Three sources must agree before a price changes. ProofMeter removes duplicates, retries and one-sided records. Both sides must agree before a bad answer goes unbilled. AI never moves money. | It is invisible unless we point at it. | Make the trust rules a **named moment** in the demo (see section 3). |
| **Product craft** (usually judged on "Product Folks" panels) | One clear flow, a next-step card, a bold savings number, readable charts, light and dark. | Phone layout only checked at the top. | One mobile pass. Keep the demo on a laptop. |

---

## 2. Must-work list (nothing else is worth demoing until all are green)

Run these in order. Tick each only after seeing it work.

- [ ] Backend, frontend and `stripe listen` are all running (`GET /api/state` returns 200; the listener prints `Ready!`).
- [ ] **Reset demo**, then **Subscribe**. This locks the contract and opens Stripe Checkout. Pay with the Indian test card `4000 0035 6000 0008`, any future expiry, any CVC, and complete 3DS. The buyer shows **active**. (Lock first, so the new "bad answer" clause is in the terms.)
- [ ] *Traffic*: each of **Normal**, **Slow buyer network**, **Slow provider** and **Broken answers** produces the expected outcome chips.
- [ ] *Live request*: a normal answer is **on time**. *Slow provider* reprices it. *Cut the answer off* gives "Bad answer, not billed".
- [ ] *Billing → Bill usage*: Stripe's total **matches** our ledger (allow 30 to 40 seconds).
- [ ] *Billing → Charge invoice*: either the charge succeeds, or **Approve payment in Stripe** appears; after approving, the page flips to **paid** by itself.
- [ ] *Late correction → credit note* creates a credit note visible in the Stripe Dashboard. *(Never tested against Stripe yet.)*
- [ ] A **failed payment** case has been shown at least once, as the Stripe guide asks: *Billing → Test a declined card*.
- [ ] **Load sample data** fills every Overview chart from a clean reset.
- [ ] A **backup video** of the whole run exists.

---

## 3. The demo: three minutes, with named moments

Keep each moment to one sentence of speech and one click.

| Time | Click | What to say | The moment |
|---|---|---|---|
| 0:00 | Overview | "AI can answer 200 OK and still be useless. Contracts only promise uptime." | The problem. |
| 0:20 | Setup → *Read & lock contract* | "AI turns the contract into rules, and every rule quotes its clause. If a quote isn't in the contract, the rule is rejected." | **Trust moment 1: no quote, no rule.** |
| 0:45 | Setup → Subscribe (already done in rehearsal; show *Subscribed*) | "Stripe Checkout, one meter per speed lane." | Stripe moment 1 (open the Dashboard tab). |
| 1:00 | Traffic → *Slow buyer network* → Send | "The buyer's network was slow. The provider is **not** charged for it." | **Trust moment 2: only the buyer saw it slow, so no change.** |
| 1:20 | Traffic → *Slow provider* → Send | "Three independent clocks all agree the provider was slow, so those requests are billed in a cheaper lane." | **Trust moment 3: three sources must agree.** |
| 1:40 | Traffic → *Broken answers* → Send | "Empty or cut-off answers are not billed, when the buyer and the provider both agree it failed." | **Correctness moment** (the "any AI service" proof). |
| 2:00 | Billing → *Bill usage* | "Stripe's own total matches ours, to the rupee." | **Stripe moment 2: the match.** |
| 2:20 | Billing → *Charge invoice* | "And Stripe charges it." (Approve if asked.) | End to end. |
| 2:40 | Overview | Point at the bold box: "The buyer pays ₹X less than with no checks." | **The payoff.** |
| 2:55 | (stop) | "Speed and correctness are the first two promises. The engine checks any promise you can measure." | The bigger idea. |

**If time is short:** cut the Setup step (pre-lock it) and the *Slow buyer network* run. Never cut the *Bill usage* match or the Overview payoff.

---

## 4. Gaps to close, in priority order

### P0: before demo day (hours, not days)
1. **Prove the payment step** (invoice approval, `invoice.paid` webhook, buyer back to *active*).
2. **Credit note test** against Stripe.
3. **Reset and re-subscribe**, so the correctness clause is live in the locked terms.
4. **Rehearse the 3-minute run twice** with a stopwatch, once on the venue network if possible.
5. **Backup video** and a **screenshots folder** (no keys in any frame).

### P1: strong upgrades (all built on 5 Dec)
1. ✅ **Declined-card button**: *Billing → Test a declined card* attaches Stripe's `pm_card_chargeDeclined`; Stripe refuses it for real and the app records `payment_failed` in Activity.
2. ✅ **Contract presets**: *Setup* has Chat API, Voice agent (time to first audio) and Document extraction (JSON output). Each locks with verified quotes.
3. ✅ **Valid-JSON check**: the document contract's clause 3.5 turns it on; *Ask for JSON* on the live request checks the reply on both sides (invalid on both = not billed, one side = dispute).
4. ✅ **Disputes list** on Activity: each disputed request with its three timings and a resolve-by-lane action. A resolution only lowers the price; after the invoice it becomes a credit note.
5. ✅ **Human approval**: *Read contract* then *Approve & lock* (the checkbox "A person approves before locking" is on by default).
6. ✅ **Promises page** (a thin slice of COMPLIANCE_PLAN Phase 1): every promise, its quote, its versioned check (`latency.first_token@v1`, `output.valid_json@v1`…), its consequence and its status.

### P2: roadmap, to be said not shown
Tracing proxy and OpenTelemetry exporter, signed trace records, per-request meter events, USD and other currencies, buyer portal, accuracy probes with known answers. (See ROADMAP section 3.)

---

## 5. Depth to emphasise, by area

### Stripe (they will look closely here)
- **Products and metered Prices**: one per lane, created from the contract.
- **Billing Meters**: one per lane, idempotent identifiers on every meter event.
- **Checkout, subscription mode**: the buyer saves a card; Indian-card approval handled.
- **Invoice preview**: compared live with our ledger. Say "they must match".
- **Finalize and pay**, plus the hosted approval page when the card needs it.
- **Credit notes**: corrections found after an invoice is final.
- **Webhooks**: signature-checked; each event handled once (the `stripe_events` table de-duplicates).
- Tip: name which API version you pinned and why (the billing-cycle reset breaks on the newest default).

### AI (show that it is load-bearing)
- Without AI the contract cannot be configured, and long prompts are judged unfairly.
- The AI's output is **checked by code** (quotes) before it is trusted.
- The AI explains; it never changes a lane or an amount. Say this out loud.
- Known weak spot to admit: the model is only as good as its extraction; the quote check is the safety net.

### Trust (the part judges remember)
- Three sources, fixed rules, one hash, and "both sides must agree" for anything that changes money.
- Mention the **10 unit tests** that pin these rules down, and be ready to run `pytest` on request.

---

## 6. Risks and how to cover them

| Risk | Likelihood | Cover |
|---|---|---|
| Stripe takes 30 to 40 s to count usage | Certain | Talk over it with the trust story; the page shows "Waiting for Stripe…". Start *Bill usage* before the previous talking point. |
| Indian card needs approval at charge time | High | Treat it as a feature: "Indian banks require the cardholder to approve" and show the approve button. |
| Venue Wi-Fi or an LLM outage | Medium | Backup video; *Load sample data* still works because traffic is simulated locally; the contract fallback parser works without an AI key. |
| A key leaks on screen | Low but costly | Settings menu, not `.env`, on screen. Never open the terminal or `.env` while sharing. Rotate keys afterwards. |
| Judge asks "is the traffic real?" | Certain | Honest answer: batches are simulated; one request is real and timed three ways. |
| The demo state is dirty | Medium | Reset, re-subscribe, then do **not** run test scripts against the live app. |

---

## 7. Product questions to prepare for

| Question | Short answer |
|---|---|
| Is first-token time really the right metric? | It is the first one we prove, because chat and voice break on it. The engine checks any measurable promise: we already add "usable answer", and the roadmap has throughput, completion time and accuracy probes. |
| What about long-running tasks and agents? | The learned baseline already stretches limits with prompt size. Next: scale by expected work (output size, tool calls) or use deadlines with heartbeats. Not built yet. |
| Who is the user, and who pays? | The AI provider pays (it closes enterprise deals with a proof, not a promise). The enterprise buyer benefits. *Untested hypothesis.* |
| Why would a provider accept lower bills? | Verified guarantees win deals that unverified ones lose; today they settle disputes by hand. |
| Can the provider fake its logs? | That is why there are three sources. A slow request is only repriced when the buyer's SDK and an independent probe agree. Signed trace records are on the roadmap. |
| Can the buyer fake a slow network? | A request slow only for the buyer is never repriced. |
| Privacy? | Store hashes, sizes and timings, never raw prompts. (Roadmap: the proxy is designed this way.) |
| How is this different from Datadog or Langfuse? | They measure. ProofSLO decides what is billed, from three sources, and writes it to Stripe. |
| How is this different from Stripe usage billing alone? | Stripe meters trust whoever sends the usage. We make that usage verified. |
| How does AI avoid deciding money wrongly? | It doesn't decide money. It reads the contract (code checks the quotes) and explains. Fixed rules decide. |
| Does it scale? | The prototype does not claim to. Reconciliation is by request ID, which shards naturally; real traffic needs the proxy and a proper queue. |

---

## 8. Definition of done for "we are ready to win"

- [ ] Section 2's must-work list is fully ticked.
- [ ] The 3-minute run has been done twice without help.
- [ ] Backup video recorded.
- [ ] Every claim in the pitch is either built, tested, or labelled roadmap.
- [ ] Two people can run the demo (one drives, one talks).
- [ ] Keys rotated after the event.
