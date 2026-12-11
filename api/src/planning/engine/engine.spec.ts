import { planSku } from './engine';
import { DemandLine, LinePlan, PlanInput, PlanResult } from './engine.types';

const HYD = { id: 1, code: 'HYD' };

/** Small helper so each test only spells out what matters to it. */
function line(
  over: Partial<DemandLine> &
    Pick<DemandLine, 'lineId' | 'orderNumber' | 'qty'>,
): DemandLine {
  return {
    priority: 'MED',
    createdAt: '2026-12-01T10:00:00.000Z',
    lineNo: 1,
    preferredLocationId: null,
    ...over,
  };
}

const BLR = { id: 2, code: 'BLR' };

/** An empty world on 8 Dec with one warehouse (HYD). Tests add only what they need. */
function base(): PlanInput {
  return {
    today: '2026-12-08',
    locations: [HYD],
    balances: [],
    openReceipts: [],
    hardAllocations: [],
    lines: [],
  };
}

/** Find one line's plan in a result. */
function byLine(result: PlanResult, lineId: number): LinePlan {
  const plan = result.lines.find((l) => l.lineId === lineId);
  if (!plan) throw new Error(`no plan for line ${lineId}`);
  return plan;
}

describe('planSku', () => {
  // DESIGN.md §6.3: the worked example.
  it('allocates on-hand first, then the receipt, then backorders the rest', () => {
    const input: PlanInput = {
      today: '2026-12-08',
      locations: [HYD],
      balances: [{ locationId: 1, onHand: 10 }],
      openReceipts: [
        {
          receiptId: 104,
          receiptCode: 'R-104',
          locationId: 1,
          qty: 20,
          eta: '2026-12-15',
        },
      ],
      hardAllocations: [],
      lines: [
        line({ lineId: 3, orderNumber: 'A103', qty: 20, priority: 'LOW' }),
        line({ lineId: 1, orderNumber: 'A101', qty: 8, priority: 'HIGH' }),
        line({ lineId: 2, orderNumber: 'A102', qty: 6, priority: 'MED' }),
      ],
    };

    const result = planSku(input);

    expect(result.lines).toEqual([
      {
        lineId: 1,
        plannedLocationId: 1,
        allocations: [
          {
            locationId: 1,
            receiptId: null,
            qty: 8,
            availableDate: '2026-12-08',
          },
        ],
        allocatedQty: 8,
        backorderedQty: 0,
        promisedDate: '2026-12-08',
        reason: 'In stock at HYD',
      },
      {
        lineId: 2,
        plannedLocationId: 1,
        allocations: [
          {
            locationId: 1,
            receiptId: null,
            qty: 2,
            availableDate: '2026-12-08',
          },
          {
            locationId: 1,
            receiptId: 104,
            qty: 4,
            availableDate: '2026-12-15',
          },
        ],
        allocatedQty: 6,
        backorderedQty: 0,
        promisedDate: '2026-12-15',
        reason: 'Waiting for inbound R-104 arriving 2026-12-15',
      },
      {
        lineId: 3,
        plannedLocationId: 1,
        allocations: [
          {
            locationId: 1,
            receiptId: 104,
            qty: 16,
            availableDate: '2026-12-15',
          },
        ],
        allocatedQty: 16,
        backorderedQty: 4,
        promisedDate: null,
        reason: '4 units short at HYD',
      },
    ]);
    expect(result.atp).toEqual([]); // everything is used up
  });

  it('breaks a priority tie by createdAt, then orderNumber, then lineNo', () => {
    // Only 1 unit on the shelf: whoever is first in the queue gets it.
    const oneUnit = (lines: DemandLine[]) =>
      planSku({ ...base(), balances: [{ locationId: 1, onHand: 1 }], lines })
        .lines[0].lineId;

    // createdAt decides
    expect(
      oneUnit([
        line({
          lineId: 1,
          orderNumber: 'A1',
          qty: 1,
          createdAt: '2026-12-02T00:00:00.000Z',
        }),
        line({
          lineId: 2,
          orderNumber: 'A2',
          qty: 1,
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ]),
    ).toBe(2);
    // same createdAt → orderNumber decides
    expect(
      oneUnit([
        line({ lineId: 1, orderNumber: 'B1', qty: 1 }),
        line({ lineId: 2, orderNumber: 'A1', qty: 1 }),
      ]),
    ).toBe(2);
    // same order → lineNo decides
    expect(
      oneUnit([
        line({ lineId: 1, orderNumber: 'A1', qty: 1, lineNo: 2 }),
        line({ lineId: 2, orderNumber: 'A1', qty: 1, lineNo: 1 }),
      ]),
    ).toBe(2);
  });

  it('gives the last units to the higher-priority line even if it was created later', () => {
    const result = planSku({
      ...base(),
      balances: [{ locationId: 1, onHand: 5 }],
      lines: [
        line({
          lineId: 1,
          orderNumber: 'OLD-LOW',
          qty: 5,
          priority: 'LOW',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
        line({
          lineId: 2,
          orderNumber: 'NEW-HIGH',
          qty: 5,
          priority: 'HIGH',
          createdAt: '2026-12-05T00:00:00.000Z',
        }),
      ],
    });
    expect(byLine(result, 2).allocatedQty).toBe(5);
    expect(byLine(result, 1).backorderedQty).toBe(5); // D1: the LOW line is displaced
  });

  it('subtracts hard allocations before planning anyone', () => {
    const result = planSku({
      ...base(),
      balances: [{ locationId: 1, onHand: 10 }],
      hardAllocations: [{ locationId: 1, receiptId: null, qty: 7 }], // a FULFILLING order holds 7
      lines: [line({ lineId: 1, orderNumber: 'A1', qty: 5, priority: 'HIGH' })],
    });
    expect(byLine(result, 1).allocatedQty).toBe(3);
    expect(byLine(result, 1).backorderedQty).toBe(2);
  });

  it('ships only from the preferred location when one is set (D2)', () => {
    const result = planSku({
      ...base(),
      locations: [HYD, BLR],
      balances: [
        { locationId: 1, onHand: 0 },
        { locationId: 2, onHand: 10 }, // BLR has plenty, but the line insists on HYD
      ],
      lines: [
        line({ lineId: 1, orderNumber: 'A1', qty: 5, preferredLocationId: 1 }),
      ],
    });
    expect(byLine(result, 1)).toMatchObject({
      plannedLocationId: 1,
      allocatedQty: 0,
      backorderedQty: 5,
      promisedDate: null,
      reason: '5 units short at HYD',
    });
  });

  it('without a preferred location, picks the location that covers the full qty earliest (D3)', () => {
    const result = planSku({
      ...base(),
      locations: [HYD, BLR],
      balances: [
        { locationId: 1, onHand: 3 }, // HYD: 3 now, full only on Dec 20
        { locationId: 2, onHand: 0 }, // BLR: 0 now, full on Dec 12
      ],
      openReceipts: [
        {
          receiptId: 1,
          receiptCode: 'R-1',
          locationId: 1,
          qty: 10,
          eta: '2026-12-20',
        },
        {
          receiptId: 2,
          receiptCode: 'R-2',
          locationId: 2,
          qty: 10,
          eta: '2026-12-12',
        },
      ],
      lines: [line({ lineId: 1, orderNumber: 'A1', qty: 5 })],
    });
    expect(byLine(result, 1)).toMatchObject({
      plannedLocationId: 2,
      promisedDate: '2026-12-12',
      reason: 'Waiting for inbound R-2 arriving 2026-12-12',
    });
  });

  it('treats an overdue receipt (eta before today) as available today', () => {
    const result = planSku({
      ...base(),
      openReceipts: [
        {
          receiptId: 9,
          receiptCode: 'R-9',
          locationId: 1,
          qty: 5,
          eta: '2026-12-01',
        },
      ],
      lines: [line({ lineId: 1, orderNumber: 'A1', qty: 5 })],
    });
    expect(byLine(result, 1).promisedDate).toBe('2026-12-08');
  });

  it('says "no supply" when no location has any units', () => {
    const result = planSku({
      ...base(),
      lines: [line({ lineId: 1, orderNumber: 'A1', qty: 7 })],
    });
    expect(byLine(result, 1)).toMatchObject({
      plannedLocationId: null,
      allocations: [],
      backorderedQty: 7,
      reason: '7 units short: no supply',
    });
  });

  it('returns the same result when the input lines are shuffled (determinism)', () => {
    const lines = [
      line({ lineId: 1, orderNumber: 'A101', qty: 8, priority: 'HIGH' }),
      line({ lineId: 2, orderNumber: 'A102', qty: 6, priority: 'MED' }),
      line({ lineId: 3, orderNumber: 'A103', qty: 20, priority: 'LOW' }),
    ];
    const input = {
      ...base(),
      balances: [{ locationId: 1, onHand: 10 }],
      openReceipts: [
        {
          receiptId: 104,
          receiptCode: 'R-104',
          locationId: 1,
          qty: 20,
          eta: '2026-12-15',
        },
      ],
    };
    const a = planSku({ ...input, lines });
    const b = planSku({ ...input, lines: [lines[2], lines[0], lines[1]] });
    expect(b).toEqual(a);
    expect(lines.map((l) => l.lineId)).toEqual([1, 2, 3]); // input was not changed
  });

  it('reports leftover supply as ATP rows', () => {
    const result = planSku({
      ...base(),
      balances: [{ locationId: 1, onHand: 10 }],
      openReceipts: [
        {
          receiptId: 104,
          receiptCode: 'R-104',
          locationId: 1,
          qty: 20,
          eta: '2026-12-15',
        },
      ],
      lines: [line({ lineId: 1, orderNumber: 'A1', qty: 4 })],
    });
    expect(result.atp).toEqual([
      { locationId: 1, receiptId: null, date: '2026-12-08', available: 6 },
      { locationId: 1, receiptId: 104, date: '2026-12-15', available: 20 },
    ]);
  });
});
