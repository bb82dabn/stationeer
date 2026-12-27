import test from 'node:test';
import assert from 'node:assert/strict';
import { adminHeaders, createTestApp, setupStation } from './helpers.mjs';

test('clock CRUD, duplication, validation, and rotation assignment', async (t) => {
  const { app } = await createTestApp(t);
  const session = await setupStation(app);

  const initial = await app.inject({ method: 'GET', url: '/api/admin/clocks', headers: { cookie: session.cookie } });
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().clocks.length, 1);
  assert.equal(initial.json().clocks[0].name, 'Continuous Music');
  assert.equal(initial.json().clocks[0].slots.length, 1);
  assert.equal(initial.json().clocks[0].slots[0].label, 'Any track');

  const blocksResponse = await app.inject({ method: 'GET', url: '/api/admin/rotation', headers: { cookie: session.cookie } });
  const defaultBlock = blocksResponse.json().blocks[0];
  assert.equal(defaultBlock.clockName, 'Continuous Music');
  assert.ok(defaultBlock.clockId > 0);

  const emptyClock = await app.inject({
    method: 'POST',
    url: '/api/admin/clocks',
    headers: adminHeaders(session),
    payload: { name: 'Empty', slots: [] }
  });
  assert.equal(emptyClock.statusCode, 400);

  const badTier = await app.inject({
    method: 'POST',
    url: '/api/admin/clocks',
    headers: adminHeaders(session),
    payload: { name: 'Bad tier', slots: [{ label: 'Power', tiers: ['Ultra'] }] }
  });
  assert.equal(badTier.statusCode, 400);
  assert.match(badTier.json().error, /unknown tier/i);

  const badEnergy = await app.inject({
    method: 'POST',
    url: '/api/admin/clocks',
    headers: adminHeaders(session),
    payload: { name: 'Bad energy', slots: [{ label: 'Energy', minEnergy: 80, maxEnergy: 20 }] }
  });
  assert.equal(badEnergy.statusCode, 400);

  const create = await app.inject({
    method: 'POST',
    url: '/api/admin/clocks',
    headers: adminHeaders(session),
    payload: {
      name: 'Drive Time',
      description: 'Two-slot afternoon format',
      slots: [
        { label: 'Power', genres: ['Electronic'], tiers: ['Power', 'Heavy'], minEnergy: 40, maxEnergy: 90, weight: 2 },
        { label: 'Deep Cut', genres: [], tiers: ['Light'], weight: 0.5 }
      ]
    }
  });
  assert.equal(create.statusCode, 201);
  const clock = create.json().clock;
  assert.equal(clock.name, 'Drive Time');
  assert.equal(clock.slots.length, 2);
  assert.deepEqual(clock.slots.map((slot) => slot.label), ['Power', 'Deep Cut']);
  assert.deepEqual(clock.slots[0].tiers, ['Power', 'Heavy']);
  assert.deepEqual(clock.slots[0].genres, ['Electronic']);
  assert.equal(clock.slots[0].minEnergy, 40);
  assert.equal(clock.slots[1].weight, 0.5);

  const invalidPatch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/clocks/${clock.id}`,
    headers: adminHeaders(session),
    payload: { name: '', slots: [{ label: 'Only' }] }
  });
  assert.equal(invalidPatch.statusCode, 400);

  const patch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/clocks/${clock.id}`,
    headers: adminHeaders(session),
    payload: {
      name: 'Drive Time Updated',
      slots: [
        { label: 'Deep Cut First', tiers: ['Light'] },
        { label: 'Power Second', genres: ['Electronic'], tiers: ['Power'] }
      ]
    }
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(patch.json().clock.name, 'Drive Time Updated');
  assert.deepEqual(patch.json().clock.slots.map((slot) => slot.label), ['Deep Cut First', 'Power Second']);

  const duplicate = await app.inject({
    method: 'POST',
    url: `/api/admin/clocks/${clock.id}/duplicate`,
    headers: adminHeaders(session)
  });
  assert.equal(duplicate.statusCode, 201);
  assert.equal(duplicate.json().clock.name, 'Drive Time Updated copy');
  assert.equal(duplicate.json().clock.slots.length, 2);

  const assign = await app.inject({
    method: 'PATCH',
    url: `/api/admin/rotation/${defaultBlock.id}`,
    headers: adminHeaders(session),
    payload: { clock_id: clock.id }
  });
  assert.equal(assign.statusCode, 200);
  assert.equal(assign.json().block.clockId, clock.id);
  assert.equal(assign.json().block.clockName, 'Drive Time Updated');

  const missingClock = await app.inject({
    method: 'PATCH',
    url: `/api/admin/rotation/${defaultBlock.id}`,
    headers: adminHeaders(session),
    payload: { clock_id: 999999 }
  });
  assert.equal(missingClock.statusCode, 400);

  const remove = await app.inject({
    method: 'DELETE',
    url: `/api/admin/clocks/${clock.id}`,
    headers: adminHeaders(session)
  });
  assert.equal(remove.statusCode, 200);

  const afterDelete = await app.inject({ method: 'GET', url: '/api/admin/rotation', headers: { cookie: session.cookie } });
  assert.equal(afterDelete.json().blocks[0].clockId, null);
  assert.equal(afterDelete.json().blocks[0].clockName, null);

  const clocksAfter = await app.inject({ method: 'GET', url: '/api/admin/clocks', headers: { cookie: session.cookie } });
  assert.equal(clocksAfter.json().clocks.some((item) => item.id === clock.id), false);
  assert.equal(clocksAfter.json().clocks.some((item) => item.name === 'Drive Time Updated copy'), true);
});
