"""Everything that talks to Stripe.

Stripe pieces used:
- Products and one metered Price per speed lane, each Price tied to its own Billing Meter
- Checkout in subscription mode, so the buyer subscribes and saves a card
- Meter events: only verified usage, one event per lane per settlement (with an idempotent identifier)
- Invoice preview: the running bill by lane
- Finalize and pay the invoice (test card charged)
- Credit notes: only for corrections found after an invoice is final
- Webhooks: checkout.session.completed, invoice.*, credit_note.created

With no STRIPE_SECRET_KEY, a small in-memory fake (MockStripe) stands in so the
whole flow can be run and tested offline. The demo uses the real sandbox.
"""
import time
import uuid

import stripe

from . import config, db

stripe.api_key = config.STRIPE_SECRET_KEY or None


def cents_per_request(lane):
    return lane["price_per_1k"] * 100 / 1000


def catalog():
    """{lane_name: {"meter_id", "event_name", "price_id", "cents"}} for the locked terms."""
    return db.get_setting("stripe_catalog", {})


# ---------------------------------------------------------------- real Stripe


class SandboxStripe:
    mode = "sandbox"

    def ensure_catalog(self, rules, terms_hash):
        existing = db.get_setting("stripe_catalog", {})
        if existing and db.get_setting("stripe_catalog_hash") == terms_hash:
            return existing

        product = stripe.Product.create(
            name=f"{rules['provider']} inference (speed lanes)",
            metadata={"terms_hash": terms_hash},
        )
        meters = {m.event_name: m for m in stripe.billing.Meter.list(status="active", limit=100).auto_paging_iter()}
        result = {}
        for lane in rules["lanes"]:
            event_name = f"proofslo_{lane['name']}"
            meter = meters.get(event_name) or stripe.billing.Meter.create(
                display_name=f"ProofSLO {lane['name']} lane requests",
                event_name=event_name,
                default_aggregation={"formula": "sum"},
                customer_mapping={"type": "by_id", "event_payload_key": "stripe_customer_id"},
                value_settings={"event_payload_key": "value"},
            )
            price = stripe.Price.create(
                product=product.id,
                currency=rules.get("currency", "inr"),
                unit_amount_decimal=f"{cents_per_request(lane):.4f}",
                recurring={"interval": "month", "usage_type": "metered", "meter": meter.id},
                nickname=f"{lane['name']} lane",
                metadata={"lane": lane["name"], "terms_hash": terms_hash},
            )
            result[lane["name"]] = {"meter_id": meter.id, "event_name": event_name,
                                    "price_id": price.id, "cents": cents_per_request(lane)}
        db.set_setting("stripe_catalog", result)
        db.set_setting("stripe_catalog_hash", terms_hash)
        return result

    def create_checkout(self, buyer_id, email):
        session = stripe.checkout.Session.create(
            mode="subscription",
            line_items=[{"price": item["price_id"]} for item in catalog().values()],
            customer_email=email or None,
            client_reference_id=str(buyer_id),
            billing_address_collection="required",
            success_url=f"{config.FRONTEND_URL}/?checkout=success&session_id={{CHECKOUT_SESSION_ID}}",
            cancel_url=f"{config.FRONTEND_URL}/?checkout=cancelled",
            metadata={"buyer_id": str(buyer_id)},
            subscription_data={"metadata": {"buyer_id": str(buyer_id)}},
        )
        return session.url

    def subscribe_direct(self, buyer_id, email):
        """Fallback without Checkout. INR prices: an Indian buyer with no saved card (Indian cards can't be
        attached without 3DS), who pays the invoice on Stripe's hosted page at Charge time. Other
        currencies: a US buyer with Stripe's test Visa attached."""
        items = list(catalog().values())
        domestic = stripe.Price.retrieve(items[0]["price_id"]).currency == "inr"
        address = ({"line1": "1 MG Road", "city": "Bengaluru", "state": "KA", "postal_code": "560001", "country": "IN"}
                   if domestic else
                   {"line1": "1 Market St", "city": "San Francisco", "state": "CA", "postal_code": "94105", "country": "US"})
        customer = stripe.Customer.create(
            email=email or None, name="Atlas Health Analytics (demo buyer)", address=address,
            metadata={"buyer_id": str(buyer_id)},
        )
        if not domestic:
            pm = stripe.PaymentMethod.attach("pm_card_visa", customer=customer.id)
            stripe.Customer.modify(customer.id, invoice_settings={"default_payment_method": pm.id})
        # No card on file for the Indian buyer, so Stripe sends the invoice to be paid on its hosted page
        # (charge_automatically would refuse to close the period without a card).
        collect = {"collection_method": "send_invoice", "days_until_due": 7} if domestic else {}
        sub = stripe.Subscription.create(customer=customer.id, metadata={"buyer_id": str(buyer_id)},
                                         items=[{"price": item["price_id"]} for item in items], **collect)
        return customer.id, sub.id

    def record_usage(self, settlement_id, lane_counts, customer_id):
        for lane, count in lane_counts.items():
            if count <= 0:
                continue
            stripe.billing.MeterEvent.create(
                event_name=catalog()[lane]["event_name"],
                payload={"stripe_customer_id": customer_id, "value": str(count)},
                identifier=f"{settlement_id}_{lane}",
                timestamp=int(time.time()),
            )

    def invoice_preview(self, subscription_id):
        inv = stripe.Invoice.create_preview(subscription=subscription_id)
        return _summarise_invoice(inv)

    def open_invoice(self, subscription_id):
        """An invoice already finalized and waiting for the cardholder, if there is one."""
        waiting = stripe.Invoice.list(subscription=subscription_id, status="open", limit=1).data
        return _with_action(waiting[0]) if waiting else None

    def finalize_and_charge(self, subscription_id):
        """Close the current period now, finalize its invoice and charge the saved card.

        Indian cards need the cardholder to approve recurring charges (RBI e-mandate rules). When Stripe
        says so, the invoice stays open and the customer approves it on Stripe's hosted invoice page;
        the invoice.paid webhook then marks it paid here."""
        # A previous attempt may already have produced an open invoice that is waiting for approval.
        waiting = stripe.Invoice.list(subscription=subscription_id, status="open", limit=1).data
        if waiting:
            return _with_action(waiting[0])

        # No card saved (no-Checkout Indian buyer): Stripe cannot charge automatically, so send the invoice instead.
        sub = stripe.Subscription.retrieve(subscription_id, expand=["customer"])
        has_card = sub.default_payment_method or sub.customer.invoice_settings.default_payment_method
        if sub.collection_method == "charge_automatically" and not has_card:
            stripe.Subscription.modify(subscription_id, collection_method="send_invoice", days_until_due=7)

        # Pinned: with the newest API version this anchor reset is rejected ("Invalid object").
        sub = stripe.Subscription.modify(subscription_id, billing_cycle_anchor="now", proration_behavior="none",
                                         stripe_version="2025-03-31.basil")
        invoice_id = sub.latest_invoice
        if not invoice_id:  # the anchor reset can leave latest_invoice empty for a moment
            found = stripe.Invoice.list(subscription=subscription_id, limit=1).data
            if not found:
                raise ValueError("Stripe did not create an invoice for this period yet; try again.")
            invoice_id = found[0].id
        if not isinstance(invoice_id, str):
            invoice_id = invoice_id.id
        invoice = stripe.Invoice.retrieve(invoice_id)
        if invoice.status == "draft":
            invoice = stripe.Invoice.finalize_invoice(invoice.id)
        if invoice.status == "open" and invoice.amount_due > 0 and invoice.collection_method == "charge_automatically":
            try:
                invoice = stripe.Invoice.pay(invoice.id)
            except stripe.StripeError as exc:
                # Card needs the cardholder's approval, or no card saved yet (no-Checkout path):
                # the invoice stays open and the buyer pays it on Stripe's hosted page.
                message = str(exc).lower()
                no_card = getattr(exc, "code", None) == "missing" or "no attached payment source" in message \
                    or "default_payment_method" in message
                if "additional action" not in message and not no_card:
                    raise
                invoice = stripe.Invoice.retrieve(invoice.id)
        return _with_action(invoice)

    def credit_note(self, invoice_id, amount_cents, description):
        invoice = stripe.Invoice.retrieve(_id(invoice_id))
        params = {
            "invoice": invoice_id,
            "lines": [{"type": "custom_line_item", "description": description,
                       "quantity": 1, "unit_amount": int(round(amount_cents))}],
            "memo": "ProofSLO speed settlement (verified after the invoice was finalized)",
        }
        if invoice.status == "paid":
            # Paid invoice: settle as credit on the customer's balance, used on the next invoice.
            params["credit_amount"] = int(round(amount_cents))
        note = stripe.CreditNote.create(**params)
        return {"id": note.id, "amount": note.amount, "status": note.status}

    def parse_webhook(self, payload: bytes, signature: str):
        return stripe.Webhook.construct_event(payload, signature, config.STRIPE_WEBHOOK_SECRET)

    def try_declined_card(self, customer_id):
        try:
            stripe.PaymentMethod.attach("pm_card_chargeDeclined", customer=customer_id)
        except stripe.CardError as exc:
            return f"Stripe declined the card ({exc.code}): {str(exc.user_message or exc).rstrip('.')}"
        return "Stripe accepted the card (unexpected for the declined test card)."


def _get(obj, *path):
    for key in path:
        if obj is None:
            return None
        obj = obj.get(key) if isinstance(obj, dict) else getattr(obj, key, None)
    return obj


def _with_action(invoice):
    summary = _summarise_invoice(invoice)
    summary["requires_action"] = summary["status"] == "open" and (summary["amount_due_cents"] or 0) > 0
    return summary


def _id(value):
    """An id string, whether Stripe returned the id or the whole object."""
    if value is None or isinstance(value, str):
        return value
    return getattr(value, "id", None) or (value.get("id") if isinstance(value, dict) else None)


def _plain(obj):
    """Newer stripe-python objects are not dicts; convert them once so .get() works."""
    return obj.to_dict() if hasattr(obj, "to_dict") else obj


def _summarise_invoice(inv):
    inv = _plain(inv)
    price_to_lane = {v["price_id"]: k for k, v in catalog().items()}
    lines = []
    for line in inv["lines"]["data"]:
        price_id = (_get(line, "pricing", "price_details", "price")
                    or _get(line, "price", "id") or _get(line, "price"))
        lane = price_to_lane.get(price_id if isinstance(price_id, str) else None)
        lines.append({"lane": lane or line.get("description"), "quantity": line.get("quantity"),
                      "amount_cents": line.get("amount"), "description": line.get("description")})
    return {"id": inv.get("id"), "status": inv.get("status"), "currency": inv.get("currency"),
            "total_cents": inv.get("total"), "amount_due_cents": inv.get("amount_due"),
            "amount_paid_cents": inv.get("amount_paid"), "hosted_invoice_url": inv.get("hosted_invoice_url"),
            "lines": lines}


# ---------------------------------------------------------------- offline fake


class MockStripe:
    """Behaves like the parts of Stripe we use, kept in the settings table."""
    mode = "mock"

    def _state(self):
        return db.get_setting("mock_stripe", {"usage": {}, "invoices": [], "events": []})

    def _save(self, s):
        db.set_setting("mock_stripe", s)

    def ensure_catalog(self, rules, terms_hash):
        result = {lane["name"]: {"meter_id": f"mtr_mock_{lane['name']}", "event_name": f"proofslo_{lane['name']}",
                                 "price_id": f"price_mock_{lane['name']}_{terms_hash[:6]}",
                                 "cents": cents_per_request(lane)} for lane in rules["lanes"]}
        db.set_setting("stripe_catalog", result)
        db.set_setting("stripe_catalog_hash", terms_hash)
        return result

    def create_checkout(self, buyer_id, email):
        session_id = "cs_mock_" + uuid.uuid4().hex[:10]
        s = self._state()
        s.setdefault("sessions", {})[session_id] = {"buyer_id": buyer_id, "email": email}
        self._save(s)
        return f"{config.FRONTEND_URL}/?mock_checkout={session_id}"

    def complete_checkout(self, session_id):
        """What Stripe would send to our webhook after the buyer pays in Checkout."""
        s = self._state()
        sess = s.get("sessions", {}).get(session_id)
        if not sess:
            raise ValueError("unknown mock checkout session")
        return {"id": "evt_mock_" + uuid.uuid4().hex[:10], "type": "checkout.session.completed",
                "data": {"object": {"id": session_id, "client_reference_id": str(sess["buyer_id"]),
                                    "customer": "cus_mock_" + uuid.uuid4().hex[:8],
                                    "subscription": "sub_mock_" + uuid.uuid4().hex[:8]}}}

    def subscribe_direct(self, buyer_id, email):
        return "cus_mock_" + uuid.uuid4().hex[:8], "sub_mock_" + uuid.uuid4().hex[:8]

    def record_usage(self, settlement_id, lane_counts, customer_id):
        s = self._state()
        for lane, count in lane_counts.items():
            key = f"{settlement_id}_{lane}"
            if count > 0 and key not in s["events"]:  # identifier makes it idempotent
                s["events"].append(key)
                s["usage"][lane] = s["usage"].get(lane, 0) + count
        self._save(s)

    def _invoice_from_usage(self, usage, status):
        lines = []
        for lane, item in catalog().items():
            qty = usage.get(lane, 0)
            lines.append({"lane": lane, "quantity": qty, "amount_cents": round(qty * item["cents"]),
                          "description": f"{qty} × {lane} lane"})
        total = sum(l["amount_cents"] for l in lines)
        return {"id": "in_mock_" + uuid.uuid4().hex[:8], "status": status, "currency": "inr",
                "total_cents": total, "amount_due_cents": 0 if status == "paid" else total,
                "amount_paid_cents": total if status == "paid" else 0, "hosted_invoice_url": None, "lines": lines}

    def invoice_preview(self, subscription_id):
        return self._invoice_from_usage(self._state()["usage"], "draft")

    def open_invoice(self, subscription_id):
        return None

    def finalize_and_charge(self, subscription_id):
        s = self._state()
        inv = self._invoice_from_usage(s["usage"], "paid")
        s["usage"] = {}
        s["invoices"].append(inv)
        self._save(s)
        inv["new_subscription_id"] = None
        return inv

    def try_declined_card(self, customer_id):
        return "Stripe declined the card (card_declined): Your card was declined (offline mock)"

    def credit_note(self, invoice_id, amount_cents, description):
        return {"id": "cn_mock_" + uuid.uuid4().hex[:8], "amount": int(round(amount_cents)), "status": "issued"}

    def parse_webhook(self, payload, signature):
        raise RuntimeError("Mock mode does not receive real webhooks")


client = SandboxStripe() if config.STRIPE_MODE == "sandbox" else MockStripe()
