# Hackathon plan: the marketing and story side

How to tell the ProofSLO story so judges understand it fast, remember it, and believe it. The product work is in [HACKATHON_PRODUCT.md](HACKATHON_PRODUCT.md). What is left overall is in [ROADMAP.md](ROADMAP.md).

---

## 1. Positioning

**Category:** proof of delivery for AI services.

**One line:** *Pay for what your AI actually delivered.*

**Longer line:** ProofSLO traces every AI call from three independent places, checks it against what was promised (how fast, and whether the answer was usable), and has Stripe bill what was actually delivered.

**What we are not:** a monitoring dashboard (they measure), a refund tool (we reprice by lane and use credit notes only for late corrections), or an AI that decides money (it never does).

**The insight in one sentence:** usage-based billing trusts the meter, and for AI the meter is run by the seller, while what is being sold is quality, not just volume.

---

## 2. The problem story

### The honest, strong version
> "An AI API can take eight seconds to start answering, or send back nothing usable, and still count as a success. Contracts promise *uptime*. Nobody can prove *speed* or *usefulness*, and nobody agrees whose clock is right. So buyers overpay for slow, broken answers, and providers can't win enterprise deals with a guarantee they can't prove."

### Facts we can stand behind
- Google's Vertex Gemini SLA commits 99.5% monthly uptime. Its only latency commitment is on the premium Provisioned Throughput tier, measured as **output tokens per second** (not first-word wait), and a customer must **submit their own logs** of breach periods to claim a credit. ([Google SLA](https://cloud.google.com/vertex-ai/generative-ai/sla))
- Azure announced a 99% latency SLA for token generation on its **provisioned** offering. ([Azure announcement](https://azure.microsoft.com/en-us/blog/accelerate-scale-with-azure-openai-service-provisioned-offering/))
- So the strongest latency promises exist for premium tiers only, and the customer carries the burden of proof.

### What we could not verify (do not claim it)
- What OpenAI, Anthropic and others write in their enterprise terms.
- Any market-size, revenue-loss or "X% of users abandon" figure. Do not quote one unless you have the source on screen.

### How to make it feel scary without exaggerating
Use **stakes and mechanics**, not invented statistics:
1. **Silence is a failure the bill doesn't see.** "To a voice agent, eight seconds of silence is a dead call. The invoice says success."
2. **The meter has a conflict of interest.** "The party selling the service is the one counting what was delivered."
3. **Nobody can settle a dispute.** "The provider says its servers were fast. The buyer says the answer came late. Both might be right. Today that is a spreadsheet argument."
4. **It gets worse as AI gets embedded.** "When AI is inside your product, their latency is your latency."

---

## 3. Who it is for

| Who | Role | What they get |
|---|---|---|
| **AI inference providers and AI API resellers** selling to businesses | **Pays** | A proof they can attach to a guarantee, so they close enterprise deals instead of losing them. Fewer manual disputes. |
| **Enterprise buyers** of AI APIs (voice agents, support bots, copilots) | Benefits | They pay for what they received, with evidence they can check. |
| **Platform and finance teams** | Secondary | Invoices that tie to verified usage, with an explanation for each line. |

**First wedge:** inference providers selling latency-sensitive services (chat and voice) to enterprises. It is a narrow, painful, easy-to-demo slice.

**Say honestly:** "Who pays?" is a hypothesis. We have not yet tested it with a real provider.

---

## 4. The pitch

### 30 seconds
> "AI APIs can answer 'success' and still be useless: eight seconds of silence, or an empty answer. Contracts only promise uptime, so you pay in full. ProofSLO traces every call from the buyer, the provider and an independent probe, checks it against what was promised, and Stripe bills what was actually delivered. AI reads the contract; fixed rules decide the money."

### 90 seconds (the structure)
1. **Hook (10 s):** the eight-seconds-of-silence picture.
2. **Problem (20 s):** uptime-only contracts; even the big clouds only promise latency on premium tiers, in tokens per second, and make the customer submit logs ([Google SLA](https://cloud.google.com/vertex-ai/generative-ai/sla)).
3. **Insight (10 s):** "The meter is run by the seller."
4. **Solution (25 s):** AI reads the contract with checked quotes; three clocks; fixed rules; Stripe meters.
5. **Proof (15 s):** the bold savings box. *Label it simulated.*
6. **Close (10 s):** "Speed and correctness today. Any promise you can measure, tomorrow."

### 3 minutes
Use the timed demo in [HACKATHON_PRODUCT.md](HACKATHON_PRODUCT.md) section 3, with the 90-second structure as the opening and closing.

### Closing lines (pick one)
- "Stop paying for AI you never received."
- "Usage-based billing only works if the usage is true. We make it true."
- "Today it's first-word speed. The engine proves any promise you can measure."

### Slide outline (6 slides, big text, one idea each)
1. **Title:** ProofSLO, *Pay for what your AI actually delivered.*
2. **The problem:** "200 OK" with eight seconds of silence. One picture.
3. **Why nobody can fix it today:** uptime-only SLAs; the Google and Azure facts; "the meter has a conflict of interest."
4. **How it works:** contract, three clocks, fixed rules, Stripe. One diagram.
5. **Live demo** (the slide is just "demo").
6. **What's next + ask:** any promise you can measure; looking for a first design-partner provider.

---

## 5. Messaging: say this, not that

| Say | Don't say |
|---|---|
| "Pay for what was delivered." | "We refund slow requests." (We reprice by lane.) |
| "Three sources must agree before a price changes." | "Our AI decides what you owe." (It never does.) |
| "AI reads and explains; code decides the money." | "AI-powered billing." (Too vague, and it sounds risky.) |
| "Speed and correctness today; any measurable promise next." | "Works for any AI service." (Roadmap, not built.) |
| "In our simulated demo traffic the buyer pays 28% less." | "Customers save 28%." (No real customers yet.) |
| "The big clouds promise latency only on premium tiers." | "No AI provider guarantees speed." (Not verified for all.) |
| "Hypothesis: providers pay to close enterprise deals." | "Providers will pay for this." |

---

## 6. Competitive positioning

| Alternative | What it does | Why it isn't this |
|---|---|---|
| **Observability** (Datadog, Langfuse, LLM monitoring) | Measures speed and quality for the team that runs the service. | Doesn't decide what is billed, and the buyer can't trust a number only the seller sees. |
| **Usage billing** (Stripe Billing meters, Metronome) | Turns reported usage into invoices. | Trusts whoever reports the usage. ProofSLO makes the usage verified. |
| **Gateways and proxies** (LiteLLM, Helicone) | Routes and logs calls. | Single-sided logs; no independent probe; no contract rules. |
| **Cloud SLAs** (Google, Azure) | Credit claims for downtime, and for latency on premium tiers. | Customer must prove the breach with their own logs, and the unit is tokens per second. |
| **Spreadsheets and email** | How disputes are settled today. | Slow, manual, and nobody trusts anyone's numbers. |

**Our one-sentence difference:** *we are the independent third clock that turns a service promise into an invoice.*

---

## 7. Business model (hypotheses, not facts)

Label all of these as untested.
- **Charge the provider** a small fee per verified request, or a share of the guarantees they sell.
- **Free for buyers** (they bring the SDK and the evidence).
- **Land with one provider and its first enterprise buyer**, then expand to more buyers per provider.
- **Stripe-native:** billing runs on the provider's own Stripe account.

---

## 8. Go-to-market (what we say we'd do next)

1. **Find three design partners**: small inference providers or voice-agent platforms that sell latency-sensitive services to businesses.
2. **Ship the open wedge:** an open-source OpenTelemetry exporter and a drop-in proxy, so tracing is easy to adopt and does not need raw prompts.
3. **Publish a "speed in your contract" template**: a ready-to-sign clause pack (it is what the AI reads).
4. **Content:** a short post showing the same prompt billed three ways; a public "what AI providers actually promise" comparison, built only from published SLA pages.
5. **Partner with Stripe's ecosystem:** list as a usage-billing add-on.

---

## 9. Hackathon storytelling tactics

- **Open with a picture, not a definition:** eight seconds of silence, the word "success" next to it.
- **Be the product person in the room:** name the user, the pain, the insight and the first wedge. This event is run with a product community, so product thinking is judged as much as code.
- **Show the money first.** The bold savings box is the whole premise in one number. Put it on screen at the end and say what it means.
- **Name the trust moments out loud** (no quote, no rule; only the buyer saw it slow; three sources agree; both sides agree it failed).
- **Be upfront about limits.** Saying "this traffic is simulated" before anyone asks makes everything else more believable.
- **Have a second person drive the demo** while you talk.
- **Leave a one-pager** (the README's top section plus one screenshot).

---

## 10. Assets checklist

- [ ] 6-slide deck (outline above).
- [ ] 2 to 3 minute backup demo video (no keys visible).
- [ ] A screenshots folder: Overview with the savings box (dark and light), the three-way outcome donut, the Stripe invoice and credit note.
- [ ] A one-page leave-behind (problem, how it works, the numbers labelled simulated, next steps).
- [ ] The README (already starts with the one-liner and links the plans).
- [ ] A short post for LinkedIn or X: the problem picture, one screenshot, the repo link.
- [ ] A name check: ProofSLO, with the logo from the navbar.

---

## 11. Business and market questions to prepare for

| Question | Short answer |
|---|---|
| How big is this market? | Don't quote a number you can't source. Say: every business buying AI APIs on usage-based terms, starting with latency-sensitive services. |
| Why now? | AI is moving from experiments to products, so slow or broken answers cost real customers. Usage-based pricing is now the norm for AI. |
| Why would an enterprise trust *you*? | We are not the seller: three independent sources, and rules that are fixed code the buyer can read. The contract terms are sealed by a hash. |
| Will providers resist being measured? | Some will. The ones selling guarantees will welcome proof, because it lets them charge for the guarantee. |
| What stops a big cloud copying it? | Clouds measure their own service; a buyer trusts a neutral third clock more. We stay provider-neutral. |
| What is the moat? | Neutrality, the contract-to-rules layer, and the accumulated trace data and baselines. Early; honest answer is it is a first mover bet. |
| Why India and INR? | Our Stripe sandbox is registered in India, which forced INR. The design is currency-neutral. |
| What do you need? | A first provider to run a pilot, and an introduction to one enterprise buyer. |

---

## 12. Ethics of "scaring" them

The goal is to make the problem feel real, not to mislead. Use true stakes (silence, conflict of interest, no way to settle a dispute) and verified facts only. Label every simulated number. An overclaim costs more with judges than an honest limit.
