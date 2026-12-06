'use strict';
const express = require('express');
const puppeteer = require('puppeteer');
const { PDFDocument } = require('pdf-lib');
const { createHash, timingSafeEqual } = require('node:crypto');

const app = express();
app.disable('x-powered-by');
const secret = (process.env.PDF_SERVICE_SECRET || '').trim();
const digest = value => createHash('sha256').update(value).digest();
const secretHash = secret.length >= 32 ? digest(secret) : null;
const MAX_REQUESTS_PER_MINUTE = 20;
let recentRequests = [];
let active = false;

app.get('/health', (_req, res) => res.status(secretHash ? 200 : 503).json({ status: secretHash ? 'ok' : 'unconfigured' }));

function authorize(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!secretHash) return res.status(503).json({ error: 'Renderer unavailable' });
  const supplied = req.get('x-pdf-secret') || '';
  if (!supplied || supplied.length > 512 || !timingSafeEqual(digest(supplied), secretHash)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const now = Date.now();
  recentRequests = recentRequests.filter(t => now - t < 60000);
  if (recentRequests.length >= MAX_REQUESTS_PER_MINUTE || active) {
    res.set('Retry-After', '10');
    return res.status(429).json({ error: 'Renderer busy' });
  }
  recentRequests.push(now);
  next();
}

app.post('/generate-pdf', authorize, express.json({ limit: '400kb' }), async (req, res) => {
  const { html, filename } = req.body || {};
  if (typeof html !== 'string' || !html.trim() || Buffer.byteLength(html) > 300000) {
    return res.status(400).json({ error: 'Invalid HTML content' });
  }
  if (active) return res.status(429).json({ error: 'Renderer busy' });
  active = true;
  let browser;
  try {
    // Keep Chromium's sandbox enabled. If the host cannot support it, fail closed.
    browser = await puppeteer.launch({
      headless: true, timeout: 15000, args: ['--disable-dev-shm-usage']
    });
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', request => {
      // Reports must use embedded data assets; deny all network and local-file access.
      const url = request.url();
      void (url.startsWith('data:') || url === 'about:blank' ? request.continue() : request.abort()).catch(() => {});
    });
    await page.setOfflineMode(true);
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 10000 });
    const raw = await page.pdf({ format: 'A4', printBackground: true, timeout: 10000,
      margin: { top: '1.5cm', right: '1.5cm', bottom: '1.5cm', left: '1.5cm' } });
    if (raw.byteLength > 9000000) return res.status(413).json({ error: 'Report too large' });
    const pdf = await PDFDocument.load(raw);
    pdf.setTitle('Zertainity Report');
    pdf.setAuthor('Zertainity');
    pdf.setSubject('Career Assessment');
    const bytes = await pdf.save();
    if (bytes.byteLength > 9000000) return res.status(413).json({ error: 'Report too large' });
    const safe = (typeof filename === 'string' ? filename : 'report').replace(/\.pdf$/i,'')
      .replace(/[^A-Za-z0-9 ._-]/g,'').replace(/^\.+/,'').trim().slice(0,80) || 'report';
    res.set('Content-Type','application/pdf');
    res.set('Content-Disposition','attachment; filename="' + safe + '.pdf"');
    res.set('X-Content-Type-Options','nosniff');
    res.send(Buffer.from(bytes));
  } catch {
    console.error('PDF generation failed');
    res.status(500).json({ error: 'Failed to generate PDF' });
  } finally {
    try { if (browser) await browser.close(); } catch {}
    active = false;
  }
});
app.use((err, _req, res, _next) => {
  res.set('Cache-Control', 'no-store');
  res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: 'Invalid request' });
});
if (require.main === module) app.listen(process.env.PORT || 8001, () => console.log('PDF service running'));
module.exports = app;
