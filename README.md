# Invoicing (Node.js/Express)

Express application that creates a customer, builds an invoice with line items, sends it, and
handles the `invoice.paid` webhook. This demo covers the complete invoicing workflow: from
customer creation through invoice dispatch to payment confirmation via webhook.

---

## Prerequisites

- Node.js 18+
- npm

---

## Setup

```bash
# 1. Copy environment variables
cp .env.example .env

# 2. Fill in your secret key
#    Open .env and set BURSAPAY_SECRET_KEY to your test key from the BursaPay dashboard

# 3. Install dependencies (SDK variant)
cd sdk
npm install

# — or — install dependencies (API variant)
cd api
npm install

# 4. Run the server
node server.js
# or
npm start
```

---

## API Endpoints Exercised

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/customers/` | Create a new customer with name and email |
| `POST` | `/api/v1/invoices/` | Create an invoice with 2+ line items |
| `PATCH` | `/api/v1/invoices/<reference>/` | Send the invoice (`{"action": "send"}`) |
| `POST` | `/webhooks/bursapay/` | Receive `invoice.paid` and `invoice.overdue` events |

---

## Demo Routes

| Route | Description |
|-------|-------------|
| `POST /run` | Runs the full invoice workflow (create customer → create invoice → send) |
| `POST /webhooks/bursapay/` | Webhook receiver for invoice lifecycle events |

---

## Language / Framework

`node.js` · `express` · `invoicing` · `webhooks`

---

## Testing Locally

Make sure the BursaPay Django dev server is running on port 8000 before starting the demo.

```bash
# Set environment variables
export BURSAPAY_BASE_URL=https://api.bursapay.com/api/v1
export BURSAPAY_SECRET_KEY=sk_test_your_key_here

# Run the server
node server.js
```

After the server starts, observe stdout for the automated invoice workflow output.
The `payment_link_url` printed to stdout is the URL you would share with your customer.

To trigger the workflow manually:

```bash
curl -X POST http://localhost:3000/run
```

To test webhook delivery:

```bash
curl -X POST http://localhost:3000/webhooks/bursapay/ \
  -H "Content-Type: application/json" \
  -H "X-BursaPay-Signature: t=<timestamp>,v1=<hmac>" \
  -d '{"event": "invoice.paid", "data": {"invoice_reference": "INV-xxx"}}'
```
