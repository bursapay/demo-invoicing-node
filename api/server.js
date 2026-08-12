/**
 * BursaPay Invoicing Demo — API Variant (Node.js/Express)
 * ========================================================
 * Uses native `fetch` (Node.js 18+) with Authorization: Bearer headers.
 * No `bursapay-sdk` dependency — raw HTTP only.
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

// ── Config (read once after guard passes) ────────────────────────────────────
const SECRET_KEY = process.env.BURSAPAY_SECRET_KEY;
const BASE_URL   = process.env.BURSAPAY_BASE_URL.replace(/\/$/, ''); // strip trailing slash

// ── Express setup ────────────────────────────────────────────────────────────
const express = require('express');
const app = express();
app.use(express.json());

// ── HTTP helper ───────────────────────────────────────────────────────────────

/**
 * Make an authenticated request to the BursaPay API using native fetch.
 *
 * @param {string} method   - HTTP method (GET, POST, PATCH, etc.)
 * @param {string} path     - Path relative to BASE_URL, e.g. '/customers/'
 * @param {object|null} body - Request body (serialised to JSON) or null
 * @returns {Promise<object>} Parsed JSON response body
 * @throws {Error} If the response is non-2xx; the error message includes the
 *                 HTTP status and the API's error message.
 */
async function apiRequest(method, path, body = null) {
  const url = `${BASE_URL}${path}`;
  const options = {
    method,
    headers: {
      'Authorization': `Bearer ${SECRET_KEY}`,
      'Content-Type':  'application/json',
    },
  };
  if (body !== null) {
    options.body = JSON.stringify(body);
  }

  let httpRes;
  try {
    httpRes = await fetch(url, options);
  } catch (err) {
    // Network-level failure (DNS, connection refused, timeout, etc.)
    throw new Error(`Network error calling ${method} ${path}: ${err.message || err}`);
  }

  let responseBody;
  try {
    responseBody = await httpRes.json();
  } catch (_) {
    responseBody = {};
  }

  if (!httpRes.ok) {
    // Log the error response body and surface a clear error message
    console.error(
      `[BursaPay] API error: ${method} ${path} → HTTP ${httpRes.status} | ` +
      JSON.stringify(responseBody)
    );
    const apiMsg =
      (responseBody && (responseBody.message || responseBody.detail || responseBody.error))
      || `HTTP ${httpRes.status}`;
    throw new Error(`${method} ${path} failed: ${apiMsg}`);
  }

  console.log(`[BursaPay] ${method} ${path} → HTTP ${httpRes.status} OK`);
  return responseBody;
}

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
  const customerRes = await apiRequest('POST', '/customers/', {
    email: 'demo-client@example.com',
    name:  'Demo Client',
  });
  const customer = customerRes.data || customerRes;
  // The BursaPay customers endpoint returns `customer_reference`, not `reference`
  const customerReference = customer.customer_reference || customer.reference;
  console.log(`[BursaPay] Customer created: ${customerReference} (${customer.email})`);

  // Step 2 — Create invoice with 2+ line items
  console.log('[BursaPay] Creating invoice…');
  const invoiceRes = await apiRequest('POST', '/invoices/', {
    customer_reference: customerReference,
    line_items: [
      { description: 'Consulting services', quantity: 2, unit_price: 25000 },
      { description: 'Software license',    quantity: 1, unit_price: 15000 },
    ],
    due_date: getDueDate(),
    currency: 'NGN',
    notes:    'Thank you for your business. Payment is due within 30 days.',
  });
  const invoice = invoiceRes.data || invoiceRes;
  console.log(`[BursaPay] Invoice created: ${invoice.reference}`);

  // Step 3 — Send invoice (PATCH status to 'sent')
  console.log('[BursaPay] Sending invoice…');
  const sentRes = await apiRequest('PATCH', `/invoices/${invoice.reference}/`, {
    status: 'sent',
  });
  const sentInvoice = sentRes.data || sentRes;
  console.log(
    `[BursaPay] Invoice sent: ${sentInvoice.reference} | Status: ${sentInvoice.status}`
  );

  // Step 4 — Log payment_link_url to stdout
  const paymentLinkUrl = sentInvoice.payment_link_url;
  if (paymentLinkUrl) {
    console.log(`[BursaPay] payment_link_url: ${paymentLinkUrl}`);
  } else {
    console.warn('[BursaPay] WARNING: payment_link_url was not returned in the response.');
  }

  return { customerReference, invoice, sentInvoice };
}

// ── Route: POST /run — trigger invoice workflow on demand ─────────────────────
app.post('/run', async (req, res) => {
  try {
    const result = await runInvoiceWorkflow();
    return res.json({
      customer_reference: result.customerReference,
      invoice_reference:  result.sentInvoice.reference,
      status:             result.sentInvoice.status,
      payment_link_url:   result.sentInvoice.payment_link_url || null,
    });
  } catch (err) {
    const msg = err.message || String(err);
    console.error(`[BursaPay] Workflow error: ${msg}`);
    return res.status(502).json({ error: `Invoice workflow failed: ${msg}` });
  }
});

// ── Route: POST /webhooks/bursapay/ — receive invoice events ─────────────────
//
// Manual HMAC-SHA512 signature verification without SDK.
// The X-BursaPay-Signature header contains the hex digest of
// HMAC-SHA512(rawBody, webhookSecret).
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

    // Verify HMAC-SHA512 using Node.js built-in crypto (no SDK needed)
    const crypto = require('crypto');
    let isValid = false;
    try {
      const expected = crypto
        .createHmac('sha512', secret)
        .update(rawBody)
        .digest('hex');
      isValid = crypto.timingSafeEqual(
        Buffer.from(expected, 'hex'),
        Buffer.from(sig.padEnd(expected.length, '\0').slice(0, expected.length), 'hex')
      );
      // timingSafeEqual requires same length — use a safer comparison:
      isValid = sig.length === expected.length && crypto.timingSafeEqual(
        Buffer.from(expected),
        Buffer.from(sig)
      );
    } catch (_) {
      isValid = false;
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
