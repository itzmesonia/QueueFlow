import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

function createMockFetch(capture) {
  return async (url, init) => {
    capture.push({
      url,
      method: init.method,
      headers: init.headers,
      body: JSON.parse(init.body)
    });
    return new Response(JSON.stringify({ ok: true, deliveredBy: 'n8n-mock' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

test('generates tokens, respects priority ordering, and triggers n8n turn_approaching and status_changed', async () => {
  const webhookCalls = [];
  const app = createApp({ dbPath: ':memory:', fetchImpl: createMockFetch(webhookCalls) });

  try {
    // Seeded clinic srv-gp already has waiting tokens #1 (MED-013) and #2 (MED-014)
    const t1 = await app.queue.generateToken({
      venueId: 'venue-clinic',
      serviceId: 'srv-gp',
      customerName: 'Alice Standard',
      customerEmail: 'alice@example.com',
      priority: 'standard'
    });
    assert.equal(t1.token_code, 'MED-015');
    assert.equal(t1.queue.position, 3);
    assert.ok(t1.queue.estimatedWaitMinutes >= 1);

    // Threshold is 2, so position #3 should NOT have triggered turn_approaching yet
    const aliceApproachingBefore = webhookCalls.filter(
      (c) => c.body.event === 'token.turn_approaching' && c.body.token.code === 'MED-015'
    );
    assert.equal(aliceApproachingBefore.length, 0);

    // Priority token jumps ahead of waiting standard tokens
    const tPriority = await app.queue.generateToken({
      venueId: 'venue-clinic',
      serviceId: 'srv-gp',
      customerName: 'Bob Priority',
      customerEmail: 'bob@example.com',
      priority: 'priority'
    });
    assert.equal(tPriority.token_code, 'MED-016');
    assert.equal(tPriority.queue.position, 1);

    // Priority token at position #1 gets both token.created and token.turn_approaching
    const bobEvents = webhookCalls
      .filter((c) => c.body.token.code === 'MED-016')
      .map((c) => c.body.event);
    assert.deepEqual(bobEvents, ['token.created', 'token.turn_approaching']);

    // Call next -> should call MED-016 (priority), then call MED-013, then MED-014 -> bringing MED-015 to position #1!
    const called1 = await app.queue.callNextToken({ venueId: 'venue-clinic', serviceId: 'srv-gp', counterLabel: 'Counter 1' });
    assert.equal(called1.token_code, 'MED-016');
    assert.equal(called1.status, 'called');

    await app.queue.callNextToken({ venueId: 'venue-clinic', serviceId: 'srv-gp', counterLabel: 'Counter 2' }); // MED-013
    await app.queue.callNextToken({ venueId: 'venue-clinic', serviceId: 'srv-gp', counterLabel: 'Counter 1' }); // MED-014

    // Now Alice (MED-015) should be #1 and should have received exactly ONE turn_approaching webhook
    const aliceRefreshed = app.queue.getTokenByCodeOrLookup('MED-015');
    assert.equal(aliceRefreshed.queue.position, 1);

    const aliceApproachingAfter = webhookCalls.filter(
      (c) => c.body.event === 'token.turn_approaching' && c.body.token.code === 'MED-015'
    );
    assert.equal(aliceApproachingAfter.length, 1);
    assert.equal(aliceApproachingAfter[0].body.email.to, 'alice@example.com');

    // Status change webhook checks
    await app.queue.updateTokenStatus('MED-016', 'serving', { counterLabel: 'Counter 1' });
    await app.queue.updateTokenStatus('MED-016', 'completed');

    const bobStatusEvents = webhookCalls
      .filter((c) => c.body.token.code === 'MED-016' && c.body.event === 'token.status_changed')
      .map((c) => c.body.token.status);
    assert.deepEqual(bobStatusEvents, ['called', 'serving', 'completed']);
  } finally {
    await app.close();
  }
});

test('HTTP API end-to-end flow and fallback logging when n8n is unreachable', async () => {
  // Simulate unreachable n8n endpoint -> should gracefully log as 'simulated' instead of failing API
  const failingFetch = async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:5678');
  };

  const app = createApp({ dbPath: ':memory:', fetchImpl: failingFetch });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const venuesRes = await fetch(`${baseUrl}/api/venues`).then((r) => r.json());
    assert.ok(venuesRes.venues.length >= 3);

    const createRes = await fetch(`${baseUrl}/api/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId: 'venue-civic',
        serviceId: 'srv-id',
        customerName: 'Test Citizen',
        customerEmail: 'citizen@example.com'
      })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.token.token_code, 'DOC-019');
    assert.equal(created.token.queue.position, 2);

    const statusRes = await fetch(`${baseUrl}/api/tokens/DOC-019/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled' })
    });
    assert.equal(statusRes.status, 200);
    const cancelled = await statusRes.json();
    assert.equal(cancelled.token.status, 'cancelled');

    const logsRes = await fetch(`${baseUrl}/api/notifications`).then((r) => r.json());
    assert.ok(logsRes.logs.some((l) => l.token_code === 'DOC-019' && l.delivery_status === 'simulated'));

    const wfRes = await fetch(`${baseUrl}/api/n8n/workflow`);
    assert.equal(wfRes.status, 200);
    const wfJson = await wfRes.json();
    assert.equal(wfJson.name, 'QueueFlow - Virtual Queue Email Notifications');
  } finally {
    await app.close();
  }
});
