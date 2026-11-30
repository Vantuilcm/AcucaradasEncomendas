/**
 * M277 — Administrative modality reapproval helpers (local, mocked).
 * Does not call remote Firebase. Function authz classified separately (M270/M275).
 */

import {
  approvalBlockedByMissingRequiredDocs,
  buildDecideCallablePayload,
  createDecisionId,
  documentPresenceForKey,
  isReviewableRequestStatus,
  shouldInvalidateReviewSession,
} from '../../services/AdminModalityReapprovalService';
import { requiredDocumentKeysForModality } from '../../services/ModalityChangeRequestService';
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';

describe('M277 admin modality reapproval helpers', () => {
  it('AUI10/AUI13 reviewable statuses and decision identity versioning', () => {
    expect(isReviewableRequestStatus('submitted')).toBe(true);
    expect(isReviewableRequestStatus('in_review')).toBe(true);
    expect(isReviewableRequestStatus('draft')).toBe(false);
    expect(isReviewableRequestStatus('approved')).toBe(false);
    expect(createDecisionId('req1', 3)).toBe('m277_req1_v3');
  });

  it('AUI14/AUI15 M249 policy: insurance optional does not block approval alone', () => {
    const policy = getCourierDocumentPolicy('motorcycle');
    expect(policy).not.toBeNull();
    expect(policy!.insurance).toBe(false);
    expect(requiredDocumentKeysForModality('motorcycle')).toEqual(['cnhImage', 'vehicleDocument']);
    const ok = approvalBlockedByMissingRequiredDocs('motorcycle', {
      cnhImage: { storagePath: 'p/cnhImage', contentGeneration: '1' },
      vehicleDocument: { storagePath: 'p/vehicleDocument', contentGeneration: '2' },
    });
    expect(ok.blocked).toBe(false);
    expect(documentPresenceForKey('motorcycle', {}, 'insurance')).toBe('optional_absent');
  });

  it('AUI16 missing required document blocks approval (reject still allowed by Function)', () => {
    const blocked = approvalBlockedByMissingRequiredDocs('car', {
      cnhImage: { storagePath: 'p/cnhImage', contentGeneration: '1' },
    });
    expect(blocked.blocked).toBe(true);
    expect(documentPresenceForKey('car', {}, 'vehicleDocument')).toBe('required_absent');
  });

  it('AUI18/AUI32/AUI33/AUI34 decide payload matches Function contract', () => {
    const approve = buildDecideCallablePayload({
      decision: 'approve',
      requestId: 'reqA',
      analyzedVersion: 2,
      decisionId: 'm277_reqA_v2',
    });
    expect(approve).toEqual({
      decision: 'approve',
      requestId: 'reqA',
      analyzedVersion: 2,
      decisionId: 'm277_reqA_v2',
    });
    const reject = buildDecideCallablePayload({
      decision: 'reject',
      requestId: 'reqA',
      analyzedVersion: 2,
      decisionId: 'm277_reqA_v2',
      rejectionReason: ' Documentação ilegível ',
    });
    expect(reject.rejectionReason).toBe('Documentação ilegível');
    expect(reject.decision).toBe('reject');
  });

  it('AUI28 stale review invalidation when request or version changes', () => {
    const session = {
      requestId: 'r1',
      analyzedVersion: 1,
      driverId: 'd1',
      userId: 'u1',
    };
    expect(shouldInvalidateReviewSession(session, { requestId: 'r1', analyzedVersion: 1 })).toBe(false);
    expect(shouldInvalidateReviewSession(session, { requestId: 'r1', analyzedVersion: 2 })).toBe(true);
    expect(shouldInvalidateReviewSession(session, { requestId: 'r2', analyzedVersion: 1 })).toBe(true);
    expect(shouldInvalidateReviewSession(session, { requestId: null, analyzedVersion: 1 })).toBe(true);
  });

  it('AUI17/AUI21/AUI22/AUI35/AUI52 source contracts: secure read + decide only; no direct type write', () => {
    const fs = require('fs');
    const path = require('path');
    const service = fs.readFileSync(
      path.join(__dirname, '../../services/AdminModalityReapprovalService.ts'),
      'utf8'
    );
    const panel = fs.readFileSync(
      path.join(__dirname, '../../components/admin/AdminModalityReapprovalPanel.tsx'),
      'utf8'
    );
    const dashboard = fs.readFileSync(path.join(__dirname, '../AdminDashboardScreen.tsx'), 'utf8');
    expect(service).toMatch(/secureModalityDocumentRead/);
    expect(service).toMatch(/decideModalityChangeRequest/);
    expect(service).toMatch(/electric_bicycle/);
    expect(service).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(panel).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(service).not.toMatch(/updateDoc\(\s*[^)]*delivery_drivers|updateDriver\(/);
    expect(panel).not.toMatch(/updateDoc\(.*delivery_drivers|updateDriver\(/);
    expect(service).not.toMatch(/['"]vehicle\.type['"]/);
    expect(panel).toMatch(/admin-approve-proposal-classification/);
    expect(dashboard).toMatch(/AdminModalityReapprovalPanel/);
    expect(dashboard).toMatch(/isAdmin/);
  });

  it('AUI48 M276 courier UI bytes preserved (DriverVehicleScreen unchanged; request service typed for M297)', () => {
    const { execSync } = require('child_process');
    const screenBlob = execSync('git hash-object src/screens/DriverVehicleScreen.tsx', {
      encoding: 'utf8',
    }).trim();
    const serviceBlob = execSync('git hash-object src/services/ModalityChangeRequestService.ts', {
      encoding: 'utf8',
    }).trim();
    expect(screenBlob).toBe('5865d21406cdc810a3cf2416a4fbcf4dcb6eee2d');
    // M297: RequestModalityType + proposal classification fields; ENABLED still excludes electric.
    expect(serviceBlob).toBe('7b447678165da0223d7c42e5e528e8ecff772bcf');
  });

  it('AUI51 electric_bicycle not an enabled approval modality for admin helpers', () => {
    const blocked = approvalBlockedByMissingRequiredDocs('electric_bicycle' as any, {});
    expect(blocked.blocked).toBe(true);
  });

  it('AUI19 generation presence distinguishes unavailable vs present', () => {
    expect(
      documentPresenceForKey('bicycle', {
        cnhImage: { storagePath: 'p', contentGeneration: '9007199254740993' },
      }, 'cnhImage')
    ).toBe('unavailable');
    expect(
      documentPresenceForKey('bicycle', {
        cnhImage: { storagePath: 'p', contentGeneration: '12' },
      }, 'cnhImage')
    ).toBe('required_present');
  });
});
