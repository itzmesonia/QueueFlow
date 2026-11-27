import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from './db.js';
import { QueueService, QueueError } from './queueService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const WORKFLOW_PATH = path.join(ROOT_DIR, 'n8n', 'queueflow-email-workflow.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

export function createApp({ dbPath = process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'queueflow.db'), fetchImpl = fetch } = {}) {
  const db = initDatabase(dbPath);
  const sseClients = new Set();

  const broadcast = (event) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const queue = new QueueService(db, { fetchImpl, onUpdate: broadcast });

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    // Basic CORS headers for local tools/n8n/testing
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // Server-Sent Events for live queue updates
      if (req.method === 'GET' && pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, reqUrl, queue);
        return;
      }

      serveStatic(pathname, res);
    } catch (err) {
      const status = err instanceof QueueError ? err.statusCode : 500;
      const message = err instanceof QueueError ? err.message : 'Internal server error';
      if (status >= 500) {
        console.error('[QueueFlow Server Error]', err);
      }
      sendJson(res, status, { error: message });
    }
  });

  // Periodic SSE keepalive ping
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25_000);
  heartbeat.unref?.();

  const close = () => {
    clearInterval(heartbeat);
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    return new Promise((resolve) => {
      server.close(() => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      });
    });
  };

  return { server, db, queue, close };
}

async function handleApi(req, res, reqUrl, queue) {
  const pathname = reqUrl.pathname;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'QueueFlow', timestamp: new Date().toISOString() });
  }

  if (method === 'GET' && pathname === '/api/venues') {
    return sendJson(res, 200, { venues: queue.listVenuesWithStats() });
  }

  if (method === 'POST' && pathname === '/api/venues') {
    const body = await readJsonBody(req);
    const venue = queue.createVenue(body);
    return sendJson(res, 201, { venue });
  }

  const venueCounterMatch = pathname.match(/^\/api\/venues\/([^/]+)\/counters$/);
  if (method === 'PATCH' && venueCounterMatch) {
    const body = await readJsonBody(req);
    const venue = queue.updateVenueCounters(decodeURIComponent(venueCounterMatch[1]), body.activeCounters);
    return sendJson(res, 200, { venue });
  }

  if (method === 'GET' && pathname === '/api/tokens') {
    const venueId = reqUrl.searchParams.get('venueId') || undefined;
    const status = reqUrl.searchParams.get('status') || undefined;
    const email = reqUrl.searchParams.get('email') || undefined;
    return sendJson(res, 200, { tokens: queue.listTokens({ venueId, status, email }) });
  }

  if (method === 'POST' && pathname === '/api/tokens') {
    const body = await readJsonBody(req);
    const token = await queue.generateToken(body);
    return sendJson(res, 201, { token });
  }

  const tokenStatusMatch = pathname.match(/^\/api\/tokens\/([^/]+)\/status$/);
  if (method === 'PATCH' && tokenStatusMatch) {
    const body = await readJsonBody(req);
    const token = await queue.updateTokenStatus(decodeURIComponent(tokenStatusMatch[1]), body.status, {
      counterLabel: body.counterLabel
    });
    return sendJson(res, 200, { token });
  }

  const tokenGetMatch = pathname.match(/^\/api\/tokens\/([^/]+)$/);
  if (method === 'GET' && tokenGetMatch) {
    const token = queue.getTokenByCodeOrLookup(decodeURIComponent(tokenGetMatch[1]));
    return sendJson(res, 200, { token });
  }

  if (method === 'POST' && pathname === '/api/staff/call-next') {
    const body = await readJsonBody(req);
    const token = await queue.callNextToken(body);
    return sendJson(res, 200, { token });
  }

  if (method === 'GET' && pathname === '/api/settings') {
    return sendJson(res, 200, { settings: queue.getSettings() });
  }

  if (method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { settings: queue.updateSettings(body) });
  }

  if (method === 'GET' && pathname === '/api/notifications') {
    const limit = reqUrl.searchParams.get('limit') || 40;
    return sendJson(res, 200, { logs: queue.listNotificationLogs(limit) });
  }

  if (method === 'POST' && pathname === '/api/notifications/test') {
    const body = await readJsonBody(req);
    const log = await queue.sendTestNotification(body.email);
    return sendJson(res, 200, { log });
  }

  if (method === 'GET' && pathname === '/api/n8n/workflow') {
    if (!fs.existsSync(WORKFLOW_PATH)) {
      throw new QueueError('Workflow template not found.', 404);
    }
    const content = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="queueflow-email-workflow.json"'
    });
    res.end(content);
    return;
  }

  sendJson(res, 404, { error: 'API endpoint not found.' });
}

function serveStatic(pathname, res) {
  let relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.join(PUBLIC_DIR, relPath);

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new QueueError('Request body too large.', 413));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new QueueError('Invalid JSON payload.'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

// Run server directly when invoked via `node src/server.js`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`QueueFlow running at http://localhost:${port}`);
  });
}
