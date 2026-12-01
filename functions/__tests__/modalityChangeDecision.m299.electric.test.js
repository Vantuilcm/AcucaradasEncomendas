/**
 * M299 — electric transition branch + conventional regression on modalityChangeDecision.
 * Runner: node --test
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('assert');
const {
  assertDocumentRefsIntegrity,
  ALLOWED_MODALITIES,
} = require('../modalityChangeDecision');

describe('M299 modalityChangeDecision electric', () => {
  it('conventional ALLOWED_MODALITIES unchanged (no electric)', () => {
    assert.ok(ALLOWED_MODALITIES.has('motorcycle'));
    assert.ok(ALLOWED_MODALITIES.has('car'));
    assert.ok(ALLOWED_MODALITIES.has('bicycle'));
    assert.ok(!ALLOWED_MODALITIES.has('electric_bicycle'));
  });

  it('assertDocumentRefsIntegrity allows empty refs for electric_bicycle', () => {
    assert.doesNotThrow(() => assertDocumentRefsIntegrity('electric_bicycle', {}));
    assert.doesNotThrow(() => assertDocumentRefsIntegrity('electric_bicycle', null));
  });

  it('assertDocumentRefsIntegrity still requires docs for motorcycle', () => {
    assert.throws(
      () => assertDocumentRefsIntegrity('motorcycle', {}),
      (err) => /document integrity missing/i.test(String(err && err.message))
    );
    assert.doesNotThrow(() =>
      assertDocumentRefsIntegrity('motorcycle', {
        cnhImage: { storagePath: 'a/cnhImage', contentGeneration: '1' },
        vehicleDocument: { storagePath: 'a/vehicleDocument', contentGeneration: '2' },
      })
    );
  });
});
