VOICE RESPONSE ADDENDUM
to the Master Services Agreement between Sonora Voice AI Pvt. Ltd. ("Provider") and Kaveri Health Clinics LLP ("Customer")

1. Measurement
1.1 Speed is measured as time to first audio (called "TTFT" in this addendum): the time from the Provider receiving a caller's turn to the Provider sending the first audio chunk of the reply.
1.2 TTFT targets below apply to a reference request of 1,000 prompt tokens of conversation history. For other sizes, the target scales with the Agreed Latency Baseline locked at signature.
1.3 Speed is verified from three sources: the Customer's telephony SDK, the Provider's server logs, and independent probes operated by ProofSLO. A turn is repriced only when all three sources agree.

2. Speed lanes and prices
2.1 Live lane: TTFT of 800 milliseconds or less. Price: INR 6,000.00 per 1,000 requests.
2.2 Delayed lane: TTFT of 2,000 milliseconds or less. Price: INR 3,000.00 per 1,000 requests.
2.3 Fallback lane: best effort, no TTFT target. Price: INR 500.00 per 1,000 requests.
2.4 The Customer purchases the Live lane. Each turn is billed in the lane it actually delivered, as verified under clause 1.3.

3. Exclusions
3.1 Scheduled maintenance every Sunday from 01:00 to 02:00 UTC is excluded. Turns in this window are billed in the purchased lane.
3.2 Turns rejected or throttled because the Customer exceeded its rate limit are excluded.
3.3 Delays caused by the Customer's own network or telephony carrier are excluded and do not change the billed lane.
3.4 Turns that return an empty or cut-off response, confirmed by both the Customer's SDK and the Provider's logs, are not billed.

4. Disputes
4.1 Where the three sources disagree, or a source is missing, the turn is billed in the purchased lane and flagged for review.
4.2 Corrections found after an invoice is finalized are settled by credit note on that invoice.
