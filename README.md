# QueueFlow — Virtual Queue & n8n Email Automation

A complete, real-time web application built to eliminate long physical queues at **clinics**, **service centers**, and **public offices**.

## Features

- **Digital Token Generation:** Visitors choose a venue and service, receive a sequential token (e.g., `MED-015`), a verification QR badge, and a shareable tracking link (`/?token=MED-015`).
- **Live Queue Position & Dynamic Wait Time:** Tracks exact queue position (supporting `Standard` and `Priority` queues) and computes estimated waiting time from active counter count and rolling service duration. Updates instantaneously across tabs via Server-Sent Events (`/api/stream`).
- **Staff Counter Console:** Operators can call the next token, assign counters, transition tokens (`called` → `serving` → `completed` / `skipped` / `cancelled`), adjust active counters, and add new locations.
- **n8n Email Automation:** Dispatches structured webhook events to n8n (`token.created`, `token.turn_approaching`, `token.status_changed`) with pre-formatted HTML emails. Includes an importable n8n workflow JSON and a built-in **n8n Automation Inspector** to preview rendered emails and payloads even when SMTP/n8n is offline.

## Quick Start

Requires **Node.js 22+** (uses built-in `node:sqlite`, zero external `npm install` needed).

```bash
npm start
```

Then open **http://localhost:3000** in your browser.

Run automated tests:

```bash
npm test
```

## Connecting Live n8n Email Automation

1. Start n8n locally:
   ```bash
   n8n start
   ```
2. Open n8n (`http://localhost:5678`), import **`n8n/queueflow-email-workflow.json`** (or download it from the **n8n Automation** tab inside QueueFlow).
3. Configure your SMTP / Gmail credentials on the three Email nodes and **Activate** the workflow.
4. Ensure the Webhook URL in QueueFlow's **n8n Automation** tab matches your n8n production webhook URL (default: `http://localhost:5678/webhook/queueflow-notify`).

## Project Structure

- `src/server.js` — HTTP + SSE server and REST API
- `src/queueService.js` — Queue ordering, dynamic ETA math, and turn-approaching detection
- `src/n8nService.js` — n8n webhook dispatcher, HTML email builder, and delivery audit logs
- `src/db.js` — SQLite schema (`venues`, `services`, `tokens`, `notification_logs`, `settings`) and demo seed data
- `public/` — Frontend Citizen Portal, Staff Counter Console, and n8n Inspector
- `n8n/queueflow-email-workflow.json` — Ready-to-import n8n workflow
- `tests/queue.test.js` — Automated unit & HTTP API integration tests
