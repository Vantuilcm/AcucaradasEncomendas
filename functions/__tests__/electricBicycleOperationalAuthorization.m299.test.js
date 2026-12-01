/**
 * M299 — focal unit tests for initial operational authorization core.
 * Runner: node --test (not root Jest — firebase-functions ESM/static-block).
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('assert');
const {
  buildOperationalMarker,
  operationalMarkerValidAgainstDriver,
  isActiveAssignedOrder,
  ALLOWED_INPUT_KEYS,
} = require('../electricBicycleOperationalAuthorization');
const { CRITERIA_VERSION } = require('../electricBicycleClassificationDecision');
const { technicalDeclarationFingerprint } = require('../secureModalityProposalSelfieRead');

const decl = {
  twoWheels: true,
  auxiliaryMotorNominalPowerWattsMax: 250,
  pedalAssist: true,
  electricAssistSpeedLimitKmh: 25,
  noManualPropulsionThrottle: true,
};

const vehicle = {
  type: 'electric_bicycle',
  brand: 'Caloi',
  model: 'E-Vibe',
  year: 2024,
  color: 'preta',
};

describe('M299 electricBicycleOperationalAuthorization', () => {
  it('ALLOWED_INPUT_KEYS rejects unknown fields contract', () => {
    assert.ok(ALLOWED_INPUT_KEYS.has('driverId'));
    assert.ok(ALLOWED_INPUT_KEYS.has('source'));
    assert.ok(!ALLOWED_INPUT_KEYS.has('status'));
    assert.ok(!ALLOWED_INPUT_KEYS.has('availability'));
  });

  it('buildOperationalMarker binds boundTechnicalDeclaration and fingerprint', () => {
    const fp = technicalDeclarationFingerprint(decl);
    const marker = buildOperationalMarker({
      decisionId: 'd1',
      source: 'initial',
      sourceId: 'drv1',
      vehicleIdentity: {
        type: 'electric_bicycle',
        brand: vehicle.brand,
        model: vehicle.model,
        year: vehicle.year,
        color: vehicle.color,
      },
      declarationFingerprint: fp,
      classificationDecisionId: 'c1',
      authorizedBy: 'admin1',
      authorizedAt: '2026-01-01T00:00:00.000Z',
      boundTechnicalDeclaration: decl,
    });
    assert.strictEqual(marker.criteriaVersion, CRITERIA_VERSION);
    assert.strictEqual(marker.source, 'initial');
    assert.deepStrictEqual(marker.boundTechnicalDeclaration, decl);
    assert.strictEqual(marker.declarationFingerprint, fp);
    assert.ok(!('plate' in marker.vehicleIdentity));
  });

  it('operationalMarkerValidAgainstDriver accepts consistent live state', () => {
    const fp = technicalDeclarationFingerprint(decl);
    const marker = buildOperationalMarker({
      decisionId: 'd1',
      source: 'initial',
      sourceId: 'drv1',
      vehicleIdentity: {
        type: 'electric_bicycle',
        brand: vehicle.brand,
        model: vehicle.model,
        year: vehicle.year,
        color: vehicle.color,
      },
      declarationFingerprint: fp,
      classificationDecisionId: 'c1',
      authorizedBy: 'admin1',
      authorizedAt: '2026-01-01T00:00:00.000Z',
      boundTechnicalDeclaration: decl,
    });
    const driver = {
      vehicle,
      electricBicycleTechnicalDeclaration: decl,
      electricBicycleClassification: { decision: 'approved', decisionId: 'c1' },
    };
    assert.strictEqual(operationalMarkerValidAgainstDriver(marker, driver), true);
  });

  it('operationalMarkerValidAgainstDriver rejects declaration drift', () => {
    const fp = technicalDeclarationFingerprint(decl);
    const marker = buildOperationalMarker({
      decisionId: 'd1',
      source: 'initial',
      sourceId: 'drv1',
      vehicleIdentity: {
        type: 'electric_bicycle',
        brand: vehicle.brand,
        model: vehicle.model,
        year: vehicle.year,
        color: vehicle.color,
      },
      declarationFingerprint: fp,
      classificationDecisionId: 'c1',
      authorizedBy: 'admin1',
      authorizedAt: '2026-01-01T00:00:00.000Z',
      boundTechnicalDeclaration: decl,
    });
    const driver = {
      vehicle,
      electricBicycleTechnicalDeclaration: { ...decl, auxiliaryMotorNominalPowerWattsMax: 999 },
      electricBicycleClassification: { decision: 'approved', decisionId: 'c1' },
    };
    assert.strictEqual(operationalMarkerValidAgainstDriver(marker, driver), false);
  });

  it('isActiveAssignedOrder treats ready/delivering as active', () => {
    assert.strictEqual(
      isActiveAssignedOrder(
        { status: 'ready', deliveryDriver: { id: 'drv1' } },
        'drv1',
        'uid1'
      ),
      true
    );
    assert.strictEqual(
      isActiveAssignedOrder(
        { status: 'delivering', deliveryDriverId: 'uid1' },
        'drv1',
        'uid1'
      ),
      true
    );
    assert.strictEqual(
      isActiveAssignedOrder(
        { status: 'delivered', deliveryDriver: { id: 'drv1' } },
        'drv1',
        'uid1'
      ),
      false
    );
  });
});
