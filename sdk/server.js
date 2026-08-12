/**
 * BursaPay Invoicing Demo — SDK Variant (Node.js/Express)
 * ========================================================
 * Uses the official `bursapay-sdk` npm package.
 *
 * Usage:
 *   cp ../.env.example .env   # fill in your keys
 *   npm install
 *   npm start                 # or: node server.js
 *
 * On startup the server automatically runs the full invoicing workflow:
 *   1. Create customer
 *   2. Create invoice with 2 line items
 *   3. PATCH invoice to `sent` status
 *   4. Log payment_link_url to stdout
 *
 * Routes:
 *   POST /run                 — Re-run the invoicing workflow on demand
 *   POST /webhooks/bursapay/  — Receive invoice.paid / invoice.overdue events
 */

'use strict';

const dotenv = require('dotenv');

// Load .env before anything else so env vars are available for the startup guard
dotenv.config();

// ── Startup guard ────────────────────────────────────────────────────────────
const _missing = [];
if (!process.env.BURSAPAY_SECRET_KEY) _missing.push('BURSAPAY_SECRET_KEY');
if (!process.env.BURSAPAY_BASE_URL)   _missing.push('BURSAPAY_BASE_URL');

if (_missing.length > 0) {
  for (const v of _missing) {
    console.error(`[BursaPay] ERROR: Required environment variable '${v}' is not set.`);
  }
  process.exit(1);
}

// ── SDK init ─────────────────────────────────────────────────────────────────
const { BursaPay } = require('bursapay-sdk');

const bp = new BursaPay(process.env.BURSAPAY_SECRET_KEY, {
  baseUrl: process.env.BURSAPAY_BASE_URL,
});

// ── Express setup ────────────────────────────────────────────────────────────
const express = require('express');
const app = express();
app.use(express.json());

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Returns a due date string 30 days from now in YYYY-MM-DD format.
 */
function getDueDate() {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return d.toISOString().slice(0, 10);
}

// ── Invoice workflow ──────────────────────────────────────────────────────────

/**
 * Runs the full invoicing workflow:
 *   1. Create customer
 *   2. Create invoice with 2 line items
 *   3. PATCH invoice to `sent` status
 *   4. Log payment_link_url to stdout
 *
 * @returns {Promise<{ customer, invoice, sentInvoice }>}
 */
async function runInvoiceWorkflow() {
  // Step 1 — Create customer
  console.log('[BursaPay] Creating customer…');
  const customerRes = await bp.customers.create({
    email: 'demo-client@example.com',
    name: 'Demo Client',
  });
  // BursaPay wraps the payload: { "success": true, "data": {...} }
  const customer = customerRes.data ?? customerRes;
  // The customers endpoint returns `customer_reference`; fall back to `reference` for safety
  const customerRef = customer.customer_reference || customer.reference;
  console.log(`[BursaPay] Customer created: ${customerRef} (${customer.email})`);

  // Step 2 — Create invoice with 2+ line items
  console.log('[BursaPay] Creating invoice…');
  const invoiceRes = await bp.invoices.create({
    customer_reference: customerRef,
    line_items: [
      { description: 'Consulting services', quantity: 2, unit_price: 25000 },
      { description: 'Software license',    quantity: 1, unit_price: 15000 },
    ],
    due_date: getDueDate(),
    currency: 'NGN',
    notes: 'Thank you for your business. Payment is due within 30 days.',
  });
  const invoice = invoiceRes.data ?? invoiceRes;
  console.log(`[BursaPay] Invoice created: ${invoice.reference}`);

  // Step 3 — Send invoice (PATCH status to 'sent')
  console.log('[BursaPay] Sending invoice…');
  const sentRes = await bp.invoices.update(invoice.reference, { status: 'sent' });
  const sentInvoice = sentRes.data ?? sentRes;
  console.log(`[BursaPay] Invoice sent: ${sentInvoice.reference} | Status: ${sentInvoice.status}`);

  // Step 4 — Log payment_link_url to stdout
  const paymentLinkUrl = sentInvoice.payment_link_url;
  if (paymentLinkUrl) {
    console.log(`[BursaPay] payment_link_url: ${paymentLinkUrl}`);
  } else {
    console.warn('[BursaPay] WARNING: payment_link_url was not returned in the response.');
  }

  return { customer, customerRef, invoice, sentInvoice };
}

// ── Route: POST /run — trigger invoice workflow on demand ─────────────────────
app.post('/run', async (req, res) => {
  try {
    const result = await runInvoiceWorkflow();
    return res.json({
      customer_reference: result.customerRef || result.customer.customer_reference || result.customer.reference,
      invoice_reference: result.sentInvoice.reference,
      status: result.sentInvoice.status,
      payment_link_url: result.sentInvoice.payment_link_url || null,
    });
  } catch (err) {
    const msg = err.message || String(err);
    console.error(`[BursaPay] Workflow error: ${msg}`);
    return res.status(502).json({ error: `Invoice workflow failed: ${msg}` });
  }
});

// ── Route: POST /webhooks/bursapay/ — receive invoice events ─────────────────
app.post(
  '/webhooks/bursapay/',
  express.raw({ type: '*/*' }),
  async (req, res) => {
    const sig    = req.headers['x-bursapay-signature'] || '';
    const secret = process.env.BURSAPAY_WEBHOOK_SECRET || '';
    const rawBody = req.body; // Buffer (thanks to express.raw)

    // Reject immediately if no signature header is present
    if (!sig) {
      console.warn('[BursaPay] Webhook received without X-BursaPay-Signature header — rejecting.');
      return res.sendStatus(401);
    }

    // Verify HMAC-SHA256 signature using the gateway's t=,v1= format
    // The gateway signs: message = "{timestamp}.{compact_json_sorted_keys}"
    // Header format: X-BursaPay-Signature: t={timestamp},v1={hmac_sha256_hex}
    let isValid = false;
    try {
      const crypto = require('crypto');
      const parts = {};
      sig.split(',').forEach((part) => {
        const idx = part.indexOf('=');
        if (idx !== -1) parts[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      });
      const ts = parts['t'];
      const expectedHex = parts['v1'];
      if (ts && expectedHex) {
        const parsed = JSON.parse(rawBody.toString('utf8'));
        const compact = JSON.stringify(parsed, Object.keys(parsed).sort());
        const message = `${ts}.${compact}`;
        const computed = crypto.createHmac('sha256', secret).update(message).digest('hex');
        if (computed.length === expectedHex.length) {
          isValid = crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(expectedHex));
        }
      }
    } catch (err) {
      console.error(`[BursaPay] Signature verification error: ${err.message || err}`);
      return res.sendStatus(401);
    }

    if (!isValid) {
      console.warn('[BursaPay] Webhook signature verification failed — rejecting.');
      return res.sendStatus(401);
    }

    // Parse event payload
    let event;
    try {
      event = JSON.parse(rawBody.toString());
    } catch (err) {
      console.error(`[BursaPay] Failed to parse webhook JSON body: ${err.message || err}`);
      return res.sendStatus(400);
    }

    const eventType = event.event || event.type || 'unknown';
    const data      = event.data || {};

    // Handle supported event types
    switch (eventType) {
      case 'invoice.paid':
        console.log(
          `[BursaPay] Event received: invoice.paid | ` +
          `Invoice: ${data.invoice_reference || data.reference || 'N/A'} | ` +
          `Amount: ${data.amount != null ? data.amount : 'N/A'}`
        );
        break;

      case 'invoice.overdue':
        console.log(
          `[BursaPay] Event received: invoice.overdue | ` +
          `Invoice: ${data.invoice_reference || data.reference || 'N/A'} | ` +
          `Due date: ${data.due_date || 'N/A'}`
        );
        break;

      default:
        console.log(`[BursaPay] Unhandled event type received: ${eventType}`);
        break;
    }

    return res.sendStatus(200);
  }
);

// ── Start server ──────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000', 10);

app.listen(PORT, async () => {
  console.log(`[BursaPay] Server running on http://localhost:${PORT}`);

  // Auto-run the invoicing workflow on startup
  try {
    await runInvoiceWorkflow();
  } catch (err) {
    console.error(`[BursaPay] Startup workflow error: ${err.message || err}`);
  }
});
