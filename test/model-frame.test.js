import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayPoint, displayDirection } from '../shared/model-frame.js';
import * as THREE from '../web/src/model/vendor/three.module.js';

const sideMounted = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const near = (a, b) => a.forEach((value, i) => assert.ok(Math.abs(value - b[i]) < 1e-8));

test('display frames move points and directions consistently, leaving untransformed models intact', () => {
  assert.deepEqual(displayPoint([30, 0, 12], sideMounted), [30, -12, 0]);
  assert.deepEqual(displayDirection([0, 1, 0], sideMounted), [0, 0, 1]);
  const translated = [...sideMounted]; translated[3] = 17; translated[7] = -4; translated[11] = 2;
  assert.deepEqual(displayPoint([30, 0, 12], translated), [47, -16, 2]);
  assert.deepEqual(displayDirection([0, 1, 0], translated), [0, 0, 1]);
  assert.deepEqual(displayPoint([1, 2, 3]), [1, 2, 3]);
});

test('a side-mounted surface pin round-trips from displayed ray hit to CAD coordinates', () => {
  const pin = { partId: 'back', position: [80, 4, 76], normal: [1, 0, 0] };
  const root = new THREE.Group(); root.matrix.set(...sideMounted); root.matrixAutoUpdate = false;
  const mesh = new THREE.Mesh(); root.add(mesh); root.updateMatrixWorld(true);
  const hit = new THREE.Vector3(...pin.position).applyMatrix4(mesh.matrixWorld);
  near(hit.toArray(), displayPoint(pin.position, sideMounted));
  near(hit.clone().applyMatrix4(root.matrixWorld.clone().invert()).toArray(), pin.position);
  const normal = new THREE.Vector3(...pin.normal).transformDirection(mesh.matrixWorld);
  near(normal.toArray(), displayDirection(pin.normal, sideMounted));
});
