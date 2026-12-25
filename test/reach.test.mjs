// What dibs connect --machine says about how the new machine can get here.
import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs';
import { reach } from '../src/admin.mjs';

test('a coordinator only on Tailscale says the same Wi-Fi isn\'t enough; one on the network says it can be found there', () => {
  for (const urls of [['http://100.101.102.103:7420'], ['http://[fd7a:115c:a1e0::1]:7420'], ['http://100.127.0.1:7420', 'http://100.64.0.1:7420']]) {
    assert.match(reach(urls), /only over Tailscale .*isn't enough/, urls.join());
  }
  for (const urls of [['http://192.168.1.20:7420'], ['http://100.101.102.103:7420', 'http://192.168.1.20:7420'], ['http://100.128.0.1:7420'], ['http://100.63.0.1:7420']]) {
    assert.match(reach(urls), /same network or through Tailscale/, urls.join());
  }
});
