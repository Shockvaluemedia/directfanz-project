import { prisma } from '@/lib/prisma';
import { dropContentKey, reserveDropUnit } from '@/lib/drops';

const db = prisma as unknown as { $transaction: jest.Mock };

function tx(price: number | null, media: string[], updated = 1) {
  return {
    $queryRaw: jest.fn().mockResolvedValue(price === null ? [] : [{ price }]),
    drop_content: { findMany: jest.fn().mockResolvedValue(media.map(contentId => ({ contentId }))) },
    $executeRaw: jest.fn().mockResolvedValue(updated),
  };
}

describe('reserveDropUnit with an offer', () => {
  const offer = { priceCents: 1000, contentKey: dropContentKey(['c2', 'c1']) };

  it('reads the media after locking the drop and reserves only for the same offer', async () => {
    const same = tx(1000, ['c1', 'c2']);
    db.$transaction.mockImplementationOnce(async run => run(same));
    expect(await reserveDropUnit('drop_1', false, offer)).toBe(true);
    expect(same.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      same.drop_content.findMany.mock.invocationCallOrder[0]
    );
    expect(same.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['replaced media', tx(1000, ['c3'])],
    ['changed price', tx(1200, ['c1', 'c2'])],
    ['missing drop', tx(null, [])],
  ])('refuses %s without reserving', async (_label, client) => {
    db.$transaction.mockImplementationOnce(async run => run(client));
    expect(await reserveDropUnit('drop_1', false, offer)).toBe(false);
    expect(client.$executeRaw).not.toHaveBeenCalled();
  });

  it('ignores other fans holds: inventory is not part of the offer', () => {
    expect(dropContentKey(['b', 'a', 'a'])).toBe('a,b');
  });
});
