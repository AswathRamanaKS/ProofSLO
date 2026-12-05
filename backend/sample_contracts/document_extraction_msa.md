DOCUMENT EXTRACTION ADDENDUM
to the Master Services Agreement between Ledgerly AI Inc. ("Provider") and Meridian Logistics Ltd. ("Customer")

1. Measurement
1.1 Speed is measured as time to first token ("TTFT"): the time from the Provider receiving an extraction request to the Provider sending the first output token.
1.2 TTFT targets below apply to a reference request of 4,000 prompt tokens. For other document sizes, the target scales with the Agreed Latency Baseline locked at signature, so longer documents receive proportionally longer targets.
1.3 Speed is verified from three sources: the Customer's client SDK, the Provider's server logs, and independent probes operated by ProofSLO. A request is repriced only when all three sources agree.

2. Speed lanes and prices
2.1 Priority lane: TTFT of 1,500 milliseconds or less. Price: INR 5,000.00 per 1,000 requests.
2.2 Standard lane: TTFT of 4,000 milliseconds or less. Price: INR 2,500.00 per 1,000 requests.
2.3 Batch lane: best effort, no TTFT target. Price: INR 1,000.00 per 1,000 requests.
2.4 The Customer purchases the Priority lane. Each request is billed in the lane it actually delivered, as verified under clause 1.3.

3. Exclusions
3.1 Scheduled maintenance every Saturday from 20:00 to 22:00 UTC is excluded. Requests in this window are billed in the purchased lane.
3.2 Requests rejected or throttled because the Customer exceeded its rate limit are excluded.
3.3 Delays caused by the Customer's own network are excluded and do not change the billed lane.
3.4 Requests that return an empty or cut-off response, confirmed by both the Customer's SDK and the Provider's logs, are not billed.
3.5 Requests that ask for JSON output and receive a response that is not valid JSON, confirmed by both the Customer's SDK and the Provider's logs, are not billed.

4. Disputes
4.1 Where the three sources disagree, or a source is missing, the request is billed in the purchased lane and flagged for review.
4.2 Corrections found after an invoice is finalized are settled by credit note on that invoice.
