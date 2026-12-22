import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwnPage } from './returnTo.js';

test('only pages of this app are returned to after signing in', () => {
  for (const ok of ['/inventory?spool=4', '/archive']) assert.ok(isOwnPage(ok), ok);
  for (const no of ['/', '/?local=true', '/login?error=x', '//evil.com', '/\\evil.com', 'https://evil.com', null]) assert.ok(!isOwnPage(no), String(no));
});
