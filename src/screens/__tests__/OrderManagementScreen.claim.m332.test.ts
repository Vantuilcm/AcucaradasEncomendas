/**
 * M332 — OMS NEW_CLAIM path must use acceptOrderAtomic (not updateOrder assign).
 * Minimal static contract guard on the allowlisted source blob.
 */
import * as fs from 'fs';
import * as path from 'path';

describe('OrderManagementScreen claim path M332', () => {
  const srcPath = path.join(__dirname, '../OrderManagementScreen.tsx');
  const src = fs.readFileSync(srcPath, 'utf8');

  const handleAdvanceIdx = src.indexOf('const handleAdvanceStatus');
  const region =
    handleAdvanceIdx >= 0
      ? src.slice(handleAdvanceIdx, handleAdvanceIdx + 1200)
      : '';

  it('handleAdvanceStatus region exists', () => {
    expect(handleAdvanceIdx).toBeGreaterThanOrEqual(0);
    expect(region.length).toBeGreaterThan(100);
  });

  it('claim uses acceptOrderAtomic with userId', () => {
    expect(region).toMatch(/acceptOrderAtomic\s*\(\s*orderId\s*,/);
    expect(region).toMatch(/userId:\s*driverData\.userId/);
  });

  it('does not assign deliveryDriver via updateOrder in claim region', () => {
    expect(region).not.toMatch(
      /updateOrder\s*\(\s*orderId\s*,\s*\{\s*deliveryDriver\s*:/
    );
  });

  it('documents bypass prohibition comment', () => {
    expect(region).toMatch(/Never use updateOrder to assign/i);
  });
});
