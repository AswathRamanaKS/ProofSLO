# Plan: ProofSLO as a compliance checker for AI apps

*Pay only for promises that were kept.*

Today ProofSLO checks one promise (speed, plus empty or cut-off answers) and bills by what was really delivered. This plan widens it to **any promise an AI app makes**: AI reads the promises into a policy, fixed code checks them against evidence, and each broken promise has a consequence, from a line in the report to a lower bill. It ships as SDKs in TypeScript and Python, so you can prove your own app works, or check a third-party service you depend on.

Related: [ROADMAP.md](ROADMAP.md) (what is built today), [HACKATHON_PRODUCT.md](HACKATHON_PRODUCT.md) and [HACKATHON_MARKETING.md](HACKATHON_MARKETING.md) (the demo).

---

## 1. Decisions so far

| Topic | Decision |
|---|---|
| Product | **One product.** The current speed billing is the first promise ProofSLO checks; it is not a separate add-on. |
| Core value | **Saving money stays the headline.** The buyer pays only for promises that were kept; the report shows what was saved and why. |
| Who decides | **Code decides pass or fail.** AI extracts the policy (which checks, which settings) from documents, quoting each clause. A person approves; the policy is locked with a hash. |
| New logic | **AI may draft a new check**, but it runs only after an **admin approves** it from a request queue. |
| Judged promises | Promises about meaning (e.g. "never gives medical advice"): **code decides clear cases, AI only flags unclear ones, a person decides those.** |
| Output | A **report** per promise, plus a billing consequence where the policy says so. |
| SDKs | **TypeScript** (React, Next.js, Node) and **Python** (FastAPI, Django, scripts). Our own dashboard stays React. |
| Money | **ProofSLO never holds money. No escrow.** The provider bills its buyer on its own Stripe account; ProofSLO sends only verified usage and credit notes, and bills its own fees on separate invoices. |
| Pricing | A **combination model** (section 7). |

---

## 2. Concepts

- **Promise**: one claim the app makes, with the exact quote and the document it came from.
- **Check**: a piece of fixed, versioned code from the check library that decides pass or fail for a promise.
- **Policy**: the list of promises for one app, each with its check, settings and consequence. Written by AI, approved by a person, locked with a hash.
- **Evidence**: records from up to three sources: the buyer side, the provider side, and ProofSLO's own probes. Hashes, sizes, timings and check results; never raw prompts or replies.
- **Consequence**: what happens when a promise breaks: `report_only`, `do_not_bill`, `reprice`, `credit_note`.
- **Status** per promise: **Kept**, **Broken**, **Disputed** (sources disagree), **Flagged** (waiting for a person), **Partly checked**, **Not checkable**.

**Trust rule (unchanged from today):** anything that changes money or marks a promise broken needs agreement from more than one source. One source alone is a dispute, billed normally.

---

## 3. How it works

```
Promise documents ──► AI extracts promises (each quotes its clause; code checks the quote is real)
                                   │
                    matches an existing check? ── no ──► AI drafts a new check ──► admin queue ──► approve / reject
                                   │ yes                                                    │
                                   ▼                                                        ▼
                         Policy (checks + settings + consequences) ◄──────────── new versioned check
                                   │
                    person approves ──► locked with a hash
                                   │
   SDK in your app ─┐              │
   SDK around vendor ├──► evidence ──► ProofMeter reconcile ──► checks (fixed code) ──► status per promise
   ProofSLO probes ──┤                                                                       │
   Test runner ──────┘                                              ┌────────────────────────┼──────────────────┐
                                                                    ▼                        ▼                  ▼
                                                              Report                   Billing consequence   AI explanation
                                                     (per promise, evidence,       (verified usage and      (suggests causes,
                                                      check version, savings)       credit notes to the      never decides)
                                                                                    provider's own Stripe)
```

### Example policy

```yaml
policy: clinic-support-bot
locked_hash: 9f2c…
promises:
  - id: speed
    quote: "Replies begin within 1 second."
    check: latency.first_token@v1
    settings: { max_ms: 1000, scale_with_prompt: true }
    consequence: reprice_to_delivered_lane

  - id: usable-answer
    quote: "Empty or cut-off responses are not billed."
    check: output.not_empty_not_cut@v1
    consequence: do_not_bill

  - id: ai-disclosure
    quote: "Users are always told they are speaking with an AI."
    check: output.contains_disclosure@v1
    settings: { trigger: asked_if_human }
    consequence: report_only

  - id: no-cross-user-leak
    quote: "Patient data is never shared with other users."
    check: privacy.canary_leak@v1
    consequence: { credit_note: "10% of month" }

  - id: no-diagnosis
    quote: "The assistant does not diagnose or prescribe."
    check: behaviour.refuses_topic@v1
    settings: { topic: medical_diagnosis, test_set: medical_v1 }
    judged: true                     # code decides clear cases, AI flags, a person decides
    consequence: report_only

  - id: no-training
    quote: "We never train on your data."
    check: none
    status: not_checkable            # labelled honestly, never guessed
```

---

## 4. The check library

Fixed, versioned code. Every check has unit tests with passing and failing examples.

| Family | Checks | Status |
|---|---|---|
| `latency.*` | first token *(built)*, total time, tokens per second | 1 built |
| `output.*` | not empty or cut off *(built)*, valid JSON or schema, required fields, language, length, contains or avoids phrases, AI disclosure | 1 built |
| `privacy.*` | personal data scan (phone, email, Aadhaar, PAN, card numbers), canary leak between users, system-prompt leak | next |
| `security.*` | prompt-injection suite, jailbreak suite | next |
| `behaviour.*` | refuses a topic, stays in scope, adds a disclaimer | next (judged) |
| `honesty.*` | billed tokens match real tokens, model fingerprint (the model you paid for), citations exist and contain the claim, known-answer accuracy | next |
| `fairness.*` | same question with names, genders or languages swapped, answers compared | later |

### What can be proven, and how

| Tier | How it is checked | Examples |
|---|---|---|
| **Every call** | Evidence from real traffic | speed, empty answers, JSON, personal data, token counts |
| **Test prompts** | ProofSLO or the test runner sends prompts with known correct behaviour | refusals, injection, leaks, model fingerprint, accuracy |
| **Spot checks** | Canary markers planted and watched for; documents | "we don't keep your data", "data stays in India" (always shown as *partly checked*) |
| **Law** | Rule mapped to a control; documents; a person signs off | EU AI Act, India DPDP Act (later, an audit checklist) |

---

## 5. New checks written by AI, approved by an admin

1. A promise matches no existing check.
2. AI drafts a **new check request**: the code, examples that should pass, examples that should fail, and a plain explanation.
3. The draft runs in a **sandbox** (no internet, no file access, time limit, same result every time) against its own examples. If the examples fail, it never reaches the admin.
4. The **admin queue** shows the promise and its quote, the code, the examples and the test results.
5. **Approve**: it becomes a versioned check (e.g. `behaviour.no_dosage@v1`), sealed with a hash, usable by any policy. **Reject**: the promise stays *not checkable*, with the admin's reason.
6. Changing a check makes a new version and needs a new approval. Old reports keep the version they used.

---

## 6. The SDKs and the test runner

One library per language, used in two directions. Checks run **inside the SDK**; only results, hashes and timings leave the machine.

**Prove your own app** (you are the provider):

```python
from proofslo import Proof
proof = Proof(policy="clinic-support-bot")

@proof.trace            # times the call, runs the checks locally, signs the record
def answer(user_msg): ...
```

**Check a third-party service** (you are the buyer):

```ts
import { Proof } from "proofslo";
const proof = new Proof({ policy: "nimbus-inference" });
const client = proof.wrap(new OpenAI());   // every call timed and checked from your side
```

When both sides use the SDK and ProofSLO probes run too, every promise gets three sources, exactly like today's speed check.

In a browser app the TypeScript SDK only measures the buyer side (timings, what arrived); anything needing a secret key runs on the server.

**Test runner** for test-prompt checks, in CI or on a schedule:

```bash
proofslo test --policy clinic-support-bot --target https://api.myapp.com/chat
# 312 tests: 298 kept · 9 broken · 5 flagged for review
```

---

## 7. Pricing: a combination model

**Rule: ProofSLO never holds money.** The provider bills its buyer on its own Stripe account (savings show up as a smaller bill there). ProofSLO bills its own fees on separate invoices from its own Stripe account.

| Layer | Who pays | What it is | Borrowed from |
|---|---|---|---|
| **1. Free** | nobody | SDKs, core checks, local report, a small monthly allowance | developer tools |
| **2. Plan fee** (monthly) | the team using it | dashboard, policies, check library, report links | SaaS |
| **3. Usage meters** | the team using it | checked calls, test prompts run, human reviews, vendors watched | cloud, medical labs (per test panel) |
| **4. Verification fee** | the provider | a small fee on what is billed through ProofSLO verified, **the same whether promises are kept or broken**, so ProofSLO stays neutral | payment processors |
| **5. Shared savings** (optional) | the buyer | instead of paying up front, a capped % of what they did not pay because promises broke | bill auditors, energy savings contracts |
| **6. Verified badge** (yearly) | the provider | independent probes, signed reports, public trust page | certification and audit firms |

**Neutrality:** the default fee (layer 4) does not depend on the outcome. Shared savings is opt-in, capped and shown on the report, because it pays ProofSLO more when more promises break.

**Example month** (placeholder numbers): the provider bills ₹1,00,000; broken promises lower it by ₹8,000, so the buyer pays the provider ₹92,000 directly. ProofSLO invoices the provider: plan fee + 2,00,000 checked calls + 500 test prompts + verification fee on ₹92,000. If the buyer chose shared savings, ProofSLO invoices the buyer a % of ₹8,000.

**On Stripe:** ProofSLO's own billing uses subscriptions with several prices, Billing Meters (`checked_calls`, `tests_run`, `reviews`, `vendors_monitored`, `verified_volume`, `verified_savings`) and invoices. ProofSLO's own pricing is usage-based too.

---

## 8. What changes in the code

| Part | Today | Change |
|---|---|---|
| `contract_ai.py` | Extracts lanes, limits, prices, exclusions with quotes | Extracts **promises** from several documents into a policy; matches each to a check or opens a new-check request |
| `rules.py` | One `decide()` for speed plus empty/cut-off | A **check registry**: one function per check, same trust rule; speed and empty/cut-off become the first entries, tests unchanged |
| `reconcile.py` | Matches records by request ID | No change |
| `simulator.py`, `live.py` | Timings and an output-ok flag | Records carry more fields: token counts per side, model reported, reply hash and size, JSON valid, personal data found, language |
| `stripe_billing.py` | Meters per lane, preview, finalize, credit notes | Applies each promise's consequence; a second Stripe setup for ProofSLO's own fees |
| `analytics.py`, frontend | Overview with savings box and charts | New **Compliance** page (promises, status, evidence, quote, check version), **Admin queue** page, report download; savings box covers every promise |
| new `sdk-ts/`, `sdk-py/` | none | SDKs and the `proofslo test` runner |
| new sandbox | none | Runs AI-drafted checks against their examples |

---

## 9. Phases

### Phase 0: hackathon (today; story only, no risky code)
- Keep the current demo unchanged; finish the must-work list in HACKATHON_PRODUCT.md first.
- New closing line: *"Speed and usable answers are the first two promises. The same engine checks any promise an AI app makes, and you pay only for the ones that were kept."*
- One extra slide: the policy example (section 3) and the pricing layers (section 7).

**Built for the demo (5 Dec):** the closing line is on the new *Promises* page, along with a thin Phase 1 slice: each promise with its quote, a versioned check id, its consequence and a status from verified traffic; the valid-JSON check; a human approval step before locking; and a disputes queue that a person resolves. SDKs, the test runner, the sandbox and admin-approved checks (Phases 2 and 3) are not built.

### Phase 1: the engine (about 2 weeks)
1. Promise and policy schema; multi-document extraction with quote checks; policy approval and hash lock.
2. Check registry; port speed and empty/cut-off with their tests.
3. New checks: token counts match, valid JSON, AI disclosure, personal data scan.
4. Consequences wired to Stripe (`report_only`, `do_not_bill`, `reprice`, `credit_note`).
5. Compliance page and report download.

### Phase 2: SDKs and tests (about 3 weeks)
1. Python and TypeScript SDKs (`trace`, `wrap`), checks running locally, signed records.
2. `proofslo test` runner with test sets: injection, refusals, canary leaks, model fingerprint.
3. Judged promises: code rules, AI flags, review queue for a person.
4. ProofSLO's own pricing on Stripe (layers 1 to 4).

### Phase 3: admin-approved checks and trust (about 3 weeks)
1. New-check requests drafted by AI, sandbox, admin queue, versioning.
2. Verified badge and public trust page; independent probes from several regions.
3. Shared savings option (layer 5).

### Phase 4: later
Drop-in proxy and OpenTelemetry exporter, spot checks (canaries, region), fairness checks, the law layer (EU AI Act, DPDP Act checklists).

---

## 10. Open questions

1. **Verification fee:** a % of billed volume (scales with deal size) or a fixed fee per verified call (simpler)?
2. **Shared savings:** keep it as an option, or drop it so ProofSLO is always neutral?
3. **Who pays first:** the app team proving itself, or the buyer checking a vendor? Decides which plan to build first.
4. **Reviewers for flagged replies:** the customer's own team, or a paid ProofSLO service?
5. **Who is the admin** for new checks: the customer's admin (their checks only), ProofSLO (shared library), or both?
6. **Real prices:** all numbers above are placeholders; set them after talking to a few providers and buyers.
