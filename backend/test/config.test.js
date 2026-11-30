import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';

test('configuration has safe local defaults and supports comma-separated CORS origins', () => {
  assert.equal(config.port, 4000);
  assert.ok(Array.isArray(config.corsOrigins));
  assert.ok(config.corsOrigins.includes('http://localhost:5173'));
});
